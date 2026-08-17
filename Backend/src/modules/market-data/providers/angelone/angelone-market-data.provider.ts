import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { AngelOneAuthService } from '../../angelone-auth/angelone-auth.service';
import { CLOCK } from '@shared/clock/clock.constants';
import type { IClock } from '@shared/clock/clock.interface';
import { TIMER_SCHEDULER } from '@shared/scheduler/timer-scheduler.constants';
import type { ITimerScheduler } from '@shared/scheduler/timer-scheduler.interface';
import type { IMarketDataProvider } from '../../interfaces/market-data-provider.interface';
import type { Tick } from '../../models/tick.model';
import type { MarketDataInstrument } from '../../models/market-data-instrument.model';
import { MarketDataConnectionState } from '../../models/market-data-connection-state.enum';
import type { ReconnectOptions } from '../../models/reconnect-options.model';
import { MARKET_DATA_RECONNECT_OPTIONS } from '../../market-data-provider.constants';
import { ReconnectBackoff } from '../../reconnect/reconnect-backoff.util';
import { ANGELONE_MARKET_DATA_WEBSOCKET_CLIENT } from './angelone-market-data.constants';
import type {
  IWebSocketClient,
  WebSocketCloseInfo,
} from '../websocket-client.interface';
import {
  ANGELONE_MAX_TOKENS_PER_SUBSCRIBE_MESSAGE,
  ANGELONE_WS_ACTION_SUBSCRIBE,
  ANGELONE_WS_ACTION_UNSUBSCRIBE,
  ANGELONE_WS_MODE_LTP,
  ANGELONE_WS_PING_INTERVAL_MS,
  ANGELONE_WS_PING_MESSAGE,
  ANGELONE_WS_URL,
  exchangeTypeForSegment,
} from './angelone-market-data.constants';
import { parseAngelOneBinaryTick } from './angelone-tick-binary.parser';
import { normalizeAngelOneTick } from './angelone-tick.normalizer';

/** How often `angelone.market_data.tick_received` may log for the same instrument — a diagnostic proof-of-life, never a per-tick production log. */
const TICK_LOG_THROTTLE_MS = 5_000;

/**
 * Production-shaped Angel One SmartAPI WebSocket 2.0 live market-data
 * adapter. The actual transport is fully isolated behind IWebSocketClient
 * — this class never touches a real socket directly, so it is
 * unit-testable against a fake client and swappable for a different
 * transport without any change here. Not exercised against the real Angel
 * One feed in this environment until a real account is available — verify
 * against a real/sandbox account before relying on it for production LIVE
 * market data.
 *
 * State machine (never skipped, never fabricated):
 *  - CONNECTING: about to obtain a session / open the socket.
 *  - AUTHENTICATING: obtaining/renewing the Angel One TOTP session, before
 *    the WebSocket transport is opened.
 *  - CONNECTED: WebSocket transport is open, but no valid tick has been
 *    parsed on this connection yet — never treated as live by any
 *    consumer.
 *  - LIVE: at least one valid tick has been successfully parsed on the
 *    CURRENT connection. The only state a bare transport-level open can
 *    never produce by itself, so the frontend never displays a
 *    fabricated/optimistic price. Every reconnect resets to
 *    CONNECTING/CONNECTED and requires a fresh tick to return to LIVE.
 */
@Injectable()
export class AngelOneMarketDataProvider implements IMarketDataProvider {
  private readonly logger = new Logger(AngelOneMarketDataProvider.name);
  private state = MarketDataConnectionState.DISCONNECTED;
  /** True once the WebSocket transport handshake itself succeeded — distinct from `state === LIVE`, which means "at least one real tick received on this connection." See class docstring. */
  private transportOpen = false;
  private readonly instruments = new Map<string, MarketDataInstrument>();
  /** Throttles the (otherwise per-tick, potentially very high-volume) `angelone.market_data.tick_received` diagnostic log to at most once per instrument per `TICK_LOG_THROTTLE_MS`. */
  private readonly lastTickLoggedAt = new Map<string, number>();
  /** Tracks which instruments have already logged their one-time `angelone.market_data.first_tick_received` proof-of-life event for this connection. */
  private readonly firstTickLogged = new Set<string>();
  private sequence = 0;
  private reconnectAttempts = 0;
  private disconnectRequested = false;
  private reconnectTimerHandle: unknown = null;
  private pingIntervalHandle: unknown = null;

  private tickHandler: ((tick: Tick) => void) | null = null;
  private heartbeatHandler: (() => void) | null = null;
  private connectionStateHandler:
    ((state: MarketDataConnectionState) => void) | null = null;

  constructor(
    private readonly angelOneAuthService: AngelOneAuthService,
    private readonly configService: ConfigService,
    @Inject(ANGELONE_MARKET_DATA_WEBSOCKET_CLIENT)
    private readonly wsClient: IWebSocketClient,
    @Inject(MARKET_DATA_RECONNECT_OPTIONS)
    private readonly reconnectOptions: ReconnectOptions,
    @Inject(TIMER_SCHEDULER) private readonly scheduler: ITimerScheduler,
    @Inject(CLOCK) private readonly clock: IClock,
  ) {}

  async connect(): Promise<void> {
    this.disconnectRequested = false;
    this.setState(MarketDataConnectionState.CONNECTING);
    this.logger.log(
      JSON.stringify({ event: 'angelone.market_data.connect_started' }),
    );

    this.setState(MarketDataConnectionState.AUTHENTICATING);
    // Throws AngelOneAuthUnavailableException if no valid session can be
    // produced — deliberately propagates rather than falling back to mock
    // data or a stale session.
    const session = await this.angelOneAuthService.getSession();

    this.wsClient.onMessage((data) => this.handleRawMessage(data));
    this.wsClient.onClose((info) => this.handleUnexpectedDisconnect(info));
    this.wsClient.onError((error) =>
      this.handleUnexpectedDisconnect(undefined, error),
    );

    // SmartWebSocketV2's official handshake sends the raw JWT in
    // Authorization — NOT "Bearer <jwt>". Verified against Angel One's own
    // official `smartapi-python` SmartWebSocketV2 implementation. REST
    // calls (loginByPassword etc.) are a separate matter — do not conflate
    // the two.
    await this.wsClient.connect(ANGELONE_WS_URL, {
      Authorization: session.jwtToken,
      'x-api-key': this.configService.angelOneApiKey,
      'x-client-code': this.configService.angelOneClientCode,
      'x-feed-token': session.feedToken,
    });

    // See class docstring: the transport handshake succeeding is NOT proof
    // Angel One accepted the session — `transportOpen` (used to decide
    // whether to reconnect) flips true here, and `state` moves to CONNECTED
    // (transport open, no tick yet), but never straight to LIVE. Only a
    // real parsed tick (markConnectionLive()) can do that.
    this.transportOpen = true;
    this.setState(MarketDataConnectionState.CONNECTED);
    this.logger.log(
      JSON.stringify({ event: 'angelone.market_data.connected' }),
    );
    this.startPing();
    this.resubscribeAll();
  }

  async disconnect(): Promise<void> {
    this.disconnectRequested = true;
    this.transportOpen = false;
    this.clearReconnectTimer();
    this.clearPing();
    await this.wsClient.disconnect();
    this.setState(MarketDataConnectionState.DISCONNECTED);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- interface parity with IMarketDataProvider
  async subscribe(instruments: readonly MarketDataInstrument[]): Promise<void> {
    for (const instrument of instruments) {
      this.instruments.set(instrument.instrumentToken, instrument);
    }
    if (this.wsClient.isOpen()) {
      this.sendSubscribeFrames(instruments);
    }
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- see subscribe()
  async unsubscribe(instrumentTokens: readonly string[]): Promise<void> {
    const toUnsubscribe: MarketDataInstrument[] = [];
    for (const token of instrumentTokens) {
      const instrument = this.instruments.get(token);
      if (instrument) {
        toUnsubscribe.push(instrument);
      }
      this.instruments.delete(token);
    }
    if (this.wsClient.isOpen() && toUnsubscribe.length > 0) {
      this.sendUnsubscribeFrames(toUnsubscribe);
    }
  }

  async reconnect(): Promise<void> {
    this.clearReconnectTimer();
    this.clearPing();
    this.setState(MarketDataConnectionState.RECONNECTING);
    await this.connect();
  }

  /** True once the WebSocket transport is open (CONNECTED or LIVE) — NOT the same as "genuinely live"; see `state`/`MarketDataHealth.authenticated` for that. */
  isConnected(): boolean {
    return (
      this.state === MarketDataConnectionState.CONNECTED ||
      this.state === MarketDataConnectionState.LIVE
    );
  }

  onTick(handler: (tick: Tick) => void): void {
    this.tickHandler = handler;
  }

  onHeartbeat(handler: () => void): void {
    this.heartbeatHandler = handler;
  }

  onConnectionStateChange(
    handler: (state: MarketDataConnectionState) => void,
  ): void {
    this.connectionStateHandler = handler;
  }

  /** Angel One requires a periodic text "ping" frame to keep the connection alive — distinct from MarketDataService's own heartbeat-staleness watchdog. */
  private startPing(): void {
    this.pingIntervalHandle = this.scheduler.setInterval(() => {
      if (this.wsClient.isOpen()) {
        this.wsClient.send(ANGELONE_WS_PING_MESSAGE);
      }
    }, ANGELONE_WS_PING_INTERVAL_MS);
  }

  private clearPing(): void {
    if (this.pingIntervalHandle !== null) {
      this.scheduler.clearInterval(this.pingIntervalHandle);
      this.pingIntervalHandle = null;
    }
  }

  private resubscribeAll(): void {
    if (this.instruments.size === 0) {
      return;
    }
    this.logger.log(
      JSON.stringify({
        event: 'angelone.market_data.resubscription_started',
        instrumentCount: this.instruments.size,
      }),
    );
    this.sendSubscribeFrames(Array.from(this.instruments.values()));
  }

  private sendSubscribeFrames(
    instruments: readonly MarketDataInstrument[],
  ): void {
    this.logger.log(
      JSON.stringify({
        event: 'angelone.market_data.subscription_requested',
        instrumentCount: instruments.length,
      }),
    );
    this.sendFrames(instruments, ANGELONE_WS_ACTION_SUBSCRIBE);
    instruments.forEach((instrument) => {
      this.logger.log(
        JSON.stringify({
          event: 'angelone.market_data.subscription_sent',
          exchange: instrument.exchange,
          instrumentToken: instrument.instrumentToken,
          tradingSymbol: instrument.tradingSymbol,
          mode: 'LTP',
        }),
      );
    });
  }

  private sendUnsubscribeFrames(
    instruments: readonly MarketDataInstrument[],
  ): void {
    this.sendFrames(instruments, ANGELONE_WS_ACTION_UNSUBSCRIBE);
  }

  /** Groups instruments by Angel One's numeric exchangeType and chunks each group to the documented 1000-token subscribe limit. Instruments whose exchange has no known exchangeType mapping are skipped, logged, and never silently dropped. */
  private sendFrames(
    instruments: readonly MarketDataInstrument[],
    action: number,
  ): void {
    const byExchangeType = new Map<number, string[]>();
    for (const instrument of instruments) {
      const exchangeType = exchangeTypeForSegment(instrument.exchange);
      if (exchangeType === null) {
        this.logger.warn(
          JSON.stringify({
            event: 'angelone.market_data.unknown_exchange_segment',
            exchange: instrument.exchange,
            instrumentToken: instrument.instrumentToken,
          }),
        );
        continue;
      }
      const tokens = byExchangeType.get(exchangeType) ?? [];
      tokens.push(instrument.instrumentToken);
      byExchangeType.set(exchangeType, tokens);
    }

    for (const [exchangeType, tokens] of byExchangeType) {
      for (const batch of this.chunk(tokens)) {
        this.wsClient.send(
          JSON.stringify({
            correlationID: `mkt-${this.clock.now().getTime()}`,
            action,
            params: {
              mode: ANGELONE_WS_MODE_LTP,
              tokenList: [{ exchangeType, tokens: batch }],
            },
          }),
        );
      }
    }
  }

  private chunk(tokens: readonly string[]): string[][] {
    const batches: string[][] = [];
    for (
      let i = 0;
      i < tokens.length;
      i += ANGELONE_MAX_TOKENS_PER_SUBSCRIBE_MESSAGE
    ) {
      batches.push(
        tokens.slice(i, i + ANGELONE_MAX_TOKENS_PER_SUBSCRIBE_MESSAGE),
      );
    }
    return batches;
  }

  private handleRawMessage(data: string | ArrayBuffer): void {
    if (!(data instanceof ArrayBuffer)) {
      // Angel One's feed sends tick data as binary frames only; text frames
      // (e.g. "pong") carry no tick data and are safely ignored.
      return;
    }

    let parsed;
    try {
      parsed = parseAngelOneBinaryTick(data);
    } catch (error) {
      // Defensive: a malformed/truncated frame must never crash the
      // provider — log and drop.
      this.logger.warn(
        JSON.stringify({
          event: 'angelone.market_data.malformed_frame',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
      return;
    }
    if (parsed.isFailure) {
      this.logger.warn(
        JSON.stringify({
          event: 'angelone.market_data.malformed_frame',
          reason: parsed.error,
        }),
      );
      return;
    }

    // Every successfully parsed packet proves the connection is alive and
    // delivering real data — this is what actually marks the connection
    // live and resets the reconnect backoff (see markConnectionLive()).
    this.markConnectionLive();
    this.heartbeatHandler?.();

    const instrument = this.instruments.get(parsed.value.token);
    if (!instrument) {
      return;
    }

    this.sequence += 1;
    const now = this.clock.now();
    const result = normalizeAngelOneTick(
      parsed.value,
      instrument,
      now,
      this.sequence,
    );
    if (result.isSuccess) {
      this.logFirstTickIfNeeded(instrument, result.value.lastPrice, now);
      this.logTickReceivedThrottled(instrument, result.value.lastPrice, now);
      this.tickHandler?.(result.value);
    }
  }

  /** One-time proof-of-life per instrument: the first genuinely decoded real Angel One tick. Logs ONLY the fields the user requires — never any credential/token. */
  private logFirstTickIfNeeded(
    instrument: MarketDataInstrument,
    lastPrice: number,
    now: Date,
  ): void {
    if (this.firstTickLogged.has(instrument.instrumentToken)) {
      return;
    }
    this.firstTickLogged.add(instrument.instrumentToken);
    this.logger.log(
      JSON.stringify({
        event: 'angelone.market_data.first_tick_received',
        instrumentToken: instrument.instrumentToken,
        exchange: instrument.exchange,
        tradingSymbol: instrument.tradingSymbol,
        lastPrice,
        timestamp: now.toISOString(),
      }),
    );
  }

  /** Proof-of-life diagnostic — throttled per instrument so a fast-ticking instrument never floods production logs. */
  private logTickReceivedThrottled(
    instrument: MarketDataInstrument,
    lastPrice: number,
    now: Date,
  ): void {
    const lastLoggedAt = this.lastTickLoggedAt.get(instrument.instrumentToken);
    if (
      lastLoggedAt !== undefined &&
      now.getTime() - lastLoggedAt < TICK_LOG_THROTTLE_MS
    ) {
      return;
    }
    this.lastTickLoggedAt.set(instrument.instrumentToken, now.getTime());
    this.logger.debug(
      JSON.stringify({
        event: 'angelone.market_data.tick_received',
        instrumentToken: instrument.instrumentToken,
        lastPrice,
        timestamp: now.toISOString(),
      }),
    );
  }

  /** The strongest available proof this connection is genuinely live: Angel One only ever sends real market-data frames over an accepted connection. Only this method may transition `state` to LIVE. */
  private markConnectionLive(): void {
    if (this.state !== MarketDataConnectionState.LIVE) {
      this.setState(MarketDataConnectionState.LIVE);
    }
    if (this.reconnectAttempts !== 0) {
      this.logger.log(
        JSON.stringify({
          event: 'angelone.market_data.reconnect_success',
          previousReconnectAttempts: this.reconnectAttempts,
        }),
      );
      this.reconnectAttempts = 0;
    }
  }

  /** Only auto-reconnects a connection whose transport genuinely opened and then dropped — keyed off `transportOpen`, not `state` (which may still be CONNECTING if Angel One rejects the session before any real tick arrives). */
  private handleUnexpectedDisconnect(
    closeInfo?: WebSocketCloseInfo,
    error?: Error,
  ): void {
    if (this.disconnectRequested) {
      return;
    }
    if (!this.transportOpen) {
      return;
    }
    this.transportOpen = false;
    const wasLive = this.state === MarketDataConnectionState.LIVE;
    this.logger.warn(
      JSON.stringify({
        event: 'angelone.market_data.disconnected',
        wasLive,
        closeCode: closeInfo?.code ?? null,
        closeReason: closeInfo?.reason ?? null,
        errorName: error?.name ?? null,
        errorMessage: error?.message ?? null,
      }),
    );
    this.clearPing();
    this.firstTickLogged.clear();

    // A transport that dropped without ever proving itself live is the
    // strongest available proof Angel One rejected the session — force
    // AngelOneAuthService to re-login rather than have the next connect()
    // attempt reuse the same rejected session.
    if (!wasLive) {
      this.angelOneAuthService.handleAuthenticationFailure();
    }

    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    this.reconnectAttempts += 1;
    if (
      ReconnectBackoff.hasExceededMaxRetries(
        this.reconnectAttempts,
        this.reconnectOptions,
      )
    ) {
      this.logger.error(
        JSON.stringify({
          event: 'angelone.market_data.reconnect_exhausted',
          reconnectAttempts: this.reconnectAttempts,
          maxRetries: this.reconnectOptions.maxRetries,
        }),
      );
      this.setState(MarketDataConnectionState.DISCONNECTED);
      return;
    }

    this.setState(MarketDataConnectionState.RECONNECTING);
    const delay = ReconnectBackoff.computeDelayMs(
      this.reconnectAttempts,
      this.reconnectOptions,
    );
    this.logger.warn(
      JSON.stringify({
        event: 'angelone.market_data.reconnect_scheduled',
        reconnectAttempts: this.reconnectAttempts,
        delayMs: delay,
      }),
    );
    this.reconnectTimerHandle = this.scheduler.setTimeout(() => {
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimerHandle !== null) {
      this.scheduler.clearTimeout(this.reconnectTimerHandle);
      this.reconnectTimerHandle = null;
    }
  }

  private setState(state: MarketDataConnectionState): void {
    this.state = state;
    this.connectionStateHandler?.(state);
  }
}
