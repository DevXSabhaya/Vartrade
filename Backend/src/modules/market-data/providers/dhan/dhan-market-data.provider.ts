import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { MarketDataCredentialProvider } from '../../market-data-credential.provider';
import { DhanAuthService } from '../../dhan-auth/dhan-auth.service';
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
import { MARKET_DATA_WEBSOCKET_CLIENT } from '../websocket-client.constants';
import type {
  IWebSocketClient,
  WebSocketCloseInfo,
} from '../websocket-client.interface';
import {
  DHAN_FEED_RESPONSE_CODE_OI,
  DHAN_MAX_INSTRUMENTS_PER_REQUEST,
  DHAN_REQUEST_CODE_SUBSCRIBE_FULL,
  DHAN_REQUEST_CODE_UNSUBSCRIBE_FULL,
} from './dhan-market-data.constants';
import { parseDhanBinaryTick } from './dhan-tick-binary.parser';
import { normalizeDhanTick } from './dhan-tick.normalizer';

/** How often `market_data.dhan.tick_received` may log for the same instrument — a diagnostic proof-of-life, never a per-tick production log. */
const TICK_LOG_THROTTLE_MS = 5_000;

/** How often the proactive Dhan-auth-token renewal check runs — comfortably more frequent than TOKEN_EXPIRY_SAFETY_MARGIN_MS so a token never actually expires in production before this catches it. No-ops (via DhanAuthService.renewIfRequired) whenever TOTP auth isn't configured or the token still has headroom. */
const AUTH_RENEWAL_CHECK_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Production-shaped DhanHQ v2 Live Market Feed adapter. The actual transport
 * is fully isolated behind IWebSocketClient — this class never touches a
 * real socket directly, so it is unit-testable against a fake client and
 * swappable for a different transport without any change here. Not
 * exercised against the real Dhan feed in this environment (no live
 * credentials); verify against a real/sandbox account before enabling Live
 * market data, same caveat as every other Dhan adapter in this codebase.
 *
 * Dhan's protocol has no application-level ping/pong text frames (unlike
 * Angel One's `"ping"`/`"pong"`) — per its docs, the server pings the
 * transport every 10s and expects the underlying WebSocket implementation
 * to auto-pong within 40s, entirely invisible to application code (Node's
 * native WebSocket, like a browser's, never surfaces ping/pong as
 * 'message' events). There is nothing for this class to send on an
 * interval.
 *
 * Liveness is instead reported two ways: every successfully parsed tick
 * counts as a heartbeat (real evidence the connection is delivering data),
 * AND a scheduler-driven interval fires a heartbeat as long as the socket
 * still reports itself open. The second signal matters because relying on
 * ticks alone is a false-positive-reconnect risk for a low-volume
 * instrument (e.g. a deep-OTM option with no trades for 15+ seconds) —
 * `MarketDataService`'s generic heartbeat-staleness watchdog would
 * otherwise conclude a perfectly healthy connection is stale and force an
 * unnecessary reconnect.
 */
@Injectable()
export class DhanMarketDataProvider implements IMarketDataProvider {
  private readonly logger = new Logger(DhanMarketDataProvider.name);
  private state = MarketDataConnectionState.DISCONNECTED;
  /**
   * True once the WebSocket transport handshake itself succeeded (an
   * 'open' event was received) — distinct from `state === CONNECTED`,
   * which now means "genuinely authenticated," see `markConnectionLive()`.
   * `handleUnexpectedDisconnect` keys off this, not `state`, so a
   * connection that opens and then gets immediately rejected by Dhan
   * (before ever proving itself live) still correctly triggers a
   * reconnect instead of being silently ignored.
   */
  private transportOpen = false;
  private readonly instruments = new Map<string, MarketDataInstrument>();
  /** Throttles the (otherwise per-tick, potentially very high-volume) `market_data.dhan.tick_received` diagnostic log to at most once per instrument per `TICK_LOG_THROTTLE_MS` — proof ticks are flowing without flooding production logs. */
  private readonly lastTickLoggedAt = new Map<string, number>();
  /** Tracks which instruments have already logged their one-time `dhan.market_data.first_tick_received` proof-of-life event. */
  private readonly firstTickLogged = new Set<string>();
  private sequence = 0;
  private reconnectAttempts = 0;
  private disconnectRequested = false;
  private reconnectTimerHandle: unknown = null;
  private heartbeatIntervalHandle: unknown = null;
  private authRenewalIntervalHandle: unknown = null;
  /**
   * Set whenever `handleUnexpectedDisconnect` concludes the transport
   * dropped before ever proving itself authenticated (see that method's
   * docstring) — i.e. a likely bad/expired token — and cleared once the
   * subsequent reconnect genuinely goes live. Only used to know whether to
   * emit `dhan.auth.reconnect_success`, purely a logging concern.
   */
  private authFailureRecoveryPending = false;

  private tickHandler: ((tick: Tick) => void) | null = null;
  private heartbeatHandler: (() => void) | null = null;
  private connectionStateHandler:
    ((state: MarketDataConnectionState) => void) | null = null;

  constructor(
    private readonly credentialProvider: MarketDataCredentialProvider,
    private readonly configService: ConfigService,
    private readonly dhanAuthService: DhanAuthService,
    @Inject(MARKET_DATA_WEBSOCKET_CLIENT)
    private readonly wsClient: IWebSocketClient,
    @Inject(MARKET_DATA_RECONNECT_OPTIONS)
    private readonly reconnectOptions: ReconnectOptions,
    @Inject(TIMER_SCHEDULER) private readonly scheduler: ITimerScheduler,
    @Inject(CLOCK) private readonly clock: IClock,
  ) {}

  async connect(): Promise<void> {
    this.disconnectRequested = false;
    this.setState(MarketDataConnectionState.CONNECTING);
    // Safe diagnostics only — never the token itself. Logged on every
    // attempt so a misconfigured/stale/whitespace-padded env value in
    // production is visible immediately without anyone needing the real
    // secret to debug it.
    this.logger.log(
      JSON.stringify({
        event: 'market_data.dhan.connect_attempt',
        ...this.credentialProvider.getDiagnostics(),
      }),
    );

    // The access token now comes from DhanAuthService — either a freshly
    // (or previously) TOTP-generated token, or the legacy static
    // DHAN_ACCESS_TOKEN, entirely transparently to this method. Throws
    // DhanAuthUnavailableException if neither path can produce one; this
    // deliberately propagates rather than falling back to mock data or a
    // stale token (see DhanAuthService's class docstring).
    const accessToken = await this.dhanAuthService.getValidAccessToken();
    const url = this.buildConnectionUrl(
      this.configService.dhanClientId,
      accessToken,
    );
    this.logger.log(
      JSON.stringify({ event: 'dhan.market_data.ws_auth_started' }),
    );

    this.wsClient.onMessage((data) => this.handleRawMessage(data));
    this.wsClient.onClose((info) => this.handleUnexpectedDisconnect(info));
    this.wsClient.onError((error) =>
      this.handleUnexpectedDisconnect(undefined, error),
    );

    await this.wsClient.connect(url);

    // The transport (TCP/TLS/WS-upgrade) handshake succeeded — but this is
    // NOT the same as Dhan having accepted the clientId/token query-param
    // auth. Dhan gives no synchronous ack either way: an invalid/expired
    // token still lets the socket open, then gets silently closed moments
    // later once Dhan validates it server-side (see class docstring). So:
    //  - `transportOpen` (used by handleUnexpectedDisconnect to decide
    //    whether to reconnect) flips true here.
    //  - `state` stays CONNECTING, and "market_data.dhan.authenticated" is
    //    NOT logged yet — both only happen in `markConnectionLive()`, once a
    //    real Dhan data frame actually arrives. Emitting CONNECTED here (as
    //    this used to do) is exactly what made the previous production logs
    //    misleading: "market-data.connected" immediately followed by
    //    "market_data.dhan.disconnected" for a connection that was never
    //    actually authenticated.
    this.transportOpen = true;
    this.logger.log(
      JSON.stringify({ event: 'market_data.dhan.transport_open' }),
    );
    this.startHeartbeatSignal();
    this.startAuthRenewalTimer();
    this.resubscribeAll();
  }

  async disconnect(): Promise<void> {
    this.disconnectRequested = true;
    this.transportOpen = false;
    this.clearReconnectTimer();
    this.clearHeartbeatSignal();
    this.clearAuthRenewalTimer();
    await this.wsClient.disconnect();
    this.setState(MarketDataConnectionState.DISCONNECTED);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- interface parity with IMarketDataProvider; nothing here needs to await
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
    this.clearHeartbeatSignal();
    this.setState(MarketDataConnectionState.RECONNECTING);
    await this.connect();
  }

  isConnected(): boolean {
    return this.state === MarketDataConnectionState.CONNECTED;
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

  /**
   * See class docstring: Dhan has no application-level ping/pong for this
   * class to hook, so "still open" is the closest honest liveness signal
   * available — fired on the same cadence `MarketDataService` checks
   * staleness at, so it never falls behind that check's own window.
   */
  private startHeartbeatSignal(): void {
    this.heartbeatIntervalHandle = this.scheduler.setInterval(() => {
      if (this.wsClient.isOpen()) {
        this.heartbeatHandler?.();
      }
    }, this.reconnectOptions.heartbeatCheckIntervalMs);
  }

  private clearHeartbeatSignal(): void {
    if (this.heartbeatIntervalHandle !== null) {
      this.scheduler.clearInterval(this.heartbeatIntervalHandle);
      this.heartbeatIntervalHandle = null;
    }
  }

  /**
   * Proactively renews the Dhan auth token well before it actually expires
   * (DhanAuthService.renewIfRequired handles the "is it actually needed"
   * check and the safety margin) and, only when the token genuinely
   * changed, tears down and re-establishes the WebSocket with the new
   * token — the exact flow: old token -> close old WS safely -> create WS
   * with new token -> authenticate -> subscribe existing instruments ->
   * resume real market data. No-ops entirely (no timer even started) when
   * TOTP auth isn't configured, so the legacy static-token deployment path
   * behaves exactly as before.
   */
  private startAuthRenewalTimer(): void {
    if (!this.dhanAuthService.isTotpAuthConfigured()) {
      return;
    }
    if (this.authRenewalIntervalHandle !== null) {
      return;
    }
    this.authRenewalIntervalHandle = this.scheduler.setInterval(() => {
      void this.checkAndRenewToken();
    }, AUTH_RENEWAL_CHECK_INTERVAL_MS);
  }

  private clearAuthRenewalTimer(): void {
    if (this.authRenewalIntervalHandle !== null) {
      this.scheduler.clearInterval(this.authRenewalIntervalHandle);
      this.authRenewalIntervalHandle = null;
    }
  }

  private async checkAndRenewToken(): Promise<void> {
    try {
      const renewed = await this.dhanAuthService.renewIfRequired();
      if (!renewed) {
        return;
      }
      this.logger.log(
        JSON.stringify({
          event: 'dhan.auth.reconnect_started',
          reason: 'proactive_token_renewal',
        }),
      );
      await this.reconnectWithFreshToken();
      this.logger.log(
        JSON.stringify({
          event: 'dhan.auth.reconnect_success',
          reason: 'proactive_token_renewal',
        }),
      );
    } catch (error) {
      // A failed proactive renewal is not fatal by itself — the current
      // token (if still within its safety margin) keeps working, and the
      // next scheduled check tries again. If the token has actually
      // expired by then, the WS will disconnect on its own and
      // handleUnexpectedDisconnect's auth-failure path takes over.
      this.logger.error(
        JSON.stringify({
          event: 'dhan.auth.token_generation_failed',
          context: 'proactive_renewal',
          errorName: error instanceof Error ? error.name : 'UnknownError',
        }),
      );
    }
  }

  /** OLD TOKEN -> close old WS safely -> create WS with NEW TOKEN -> authenticate -> subscribe existing instruments -> resume real market data. Reuses connect()'s own resubscribeAll() call, since `this.instruments` is untouched by a disconnect/reconnect cycle. */
  private async reconnectWithFreshToken(): Promise<void> {
    this.clearReconnectTimer();
    this.clearHeartbeatSignal();
    this.clearAuthRenewalTimer();
    const wasDisconnectRequested = this.disconnectRequested;
    this.disconnectRequested = true;
    this.transportOpen = false;
    await this.wsClient.disconnect();
    this.disconnectRequested = wasDisconnectRequested;
    this.setState(MarketDataConnectionState.RECONNECTING);
    await this.connect();
  }

  private resubscribeAll(): void {
    if (this.instruments.size === 0) {
      return;
    }
    this.logger.log(
      JSON.stringify({
        event: 'dhan.market_data.resubscription_started',
        instrumentCount: this.instruments.size,
      }),
    );
    this.sendSubscribeFrames(Array.from(this.instruments.values()));
    this.logger.log(
      JSON.stringify({
        event: 'dhan.market_data.resubscription_completed',
        instrumentCount: this.instruments.size,
      }),
    );
  }

  private sendSubscribeFrames(
    instruments: readonly MarketDataInstrument[],
  ): void {
    this.chunk(instruments).forEach((batch) => {
      this.wsClient.send(
        JSON.stringify({
          RequestCode: DHAN_REQUEST_CODE_SUBSCRIBE_FULL,
          InstrumentCount: batch.length,
          InstrumentList: batch.map((instrument) => ({
            ExchangeSegment: instrument.exchange,
            SecurityId: instrument.instrumentToken,
          })),
        }),
      );
      // Logged per-instrument (not just a batch summary) so each
      // subscription is individually traceable by its exact securityId —
      // this app always subscribes at Full mode (richest packet type),
      // never Ticker/Quote/20-depth.
      batch.forEach((instrument) => {
        this.logger.log(
          JSON.stringify({
            event: 'market_data.dhan.subscription_sent',
            exchangeSegment: instrument.exchange,
            securityId: instrument.instrumentToken,
            tradingSymbol: instrument.tradingSymbol,
            subscriptionMode: 'FULL',
          }),
        );
      });
    });
  }

  private sendUnsubscribeFrames(
    instruments: readonly MarketDataInstrument[],
  ): void {
    this.chunk(instruments).forEach((batch) => {
      this.wsClient.send(
        JSON.stringify({
          RequestCode: DHAN_REQUEST_CODE_UNSUBSCRIBE_FULL,
          InstrumentCount: batch.length,
          InstrumentList: batch.map((instrument) => ({
            ExchangeSegment: instrument.exchange,
            SecurityId: instrument.instrumentToken,
          })),
        }),
      );
    });
  }

  /** Dhan allows at most DHAN_MAX_INSTRUMENTS_PER_REQUEST instruments per subscribe/unsubscribe message. */
  private chunk(
    instruments: readonly MarketDataInstrument[],
  ): MarketDataInstrument[][] {
    const batches: MarketDataInstrument[][] = [];
    for (
      let i = 0;
      i < instruments.length;
      i += DHAN_MAX_INSTRUMENTS_PER_REQUEST
    ) {
      batches.push(instruments.slice(i, i + DHAN_MAX_INSTRUMENTS_PER_REQUEST));
    }
    return batches;
  }

  private handleRawMessage(data: string | ArrayBuffer): void {
    if (!(data instanceof ArrayBuffer)) {
      // Dhan's feed is binary-only for tick data; any text frame is not a
      // tick and is ignored rather than guessed at.
      return;
    }

    const parsed = parseDhanBinaryTick(data);
    if (parsed.isFailure) {
      return;
    }

    // Every successfully parsed packet proves the connection is alive and
    // delivering data — see class docstring for why this is one of two
    // signals this class treats as a heartbeat. It's also the strongest
    // available proof of genuine authentication (see connect()'s
    // docstring), so it's what actually resets the reconnect backoff.
    this.markConnectionLive();
    this.heartbeatHandler?.();

    // An OI (code 5) packet carries no real last-traded price — parsed as
    // lastPrice: 0 defensively, but never forwarded as a Tick, which would
    // otherwise look exactly like a genuine trade at price 0 to every
    // downstream consumer (price-crossing logic, P&L). This app always
    // subscribes at Full mode (which already embeds OI directly), so this
    // path exists purely as defensive handling, not the expected flow.
    if (parsed.value.feedResponseCode === DHAN_FEED_RESPONSE_CODE_OI) {
      return;
    }

    const instrument = this.instruments.get(parsed.value.securityId);
    if (!instrument) {
      return;
    }

    this.sequence += 1;
    const now = this.clock.now();
    const result = normalizeDhanTick(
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

  /** One-time proof-of-life per instrument: the first genuinely decoded real Dhan tick, distinct from the throttled recurring tick log. */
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
        event: 'dhan.market_data.first_tick_received',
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
    ltp: number,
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
        event: 'market_data.dhan.tick_received',
        exchangeSegment: instrument.exchange,
        securityId: instrument.instrumentToken,
        ltp,
        timestamp: now.toISOString(),
      }),
    );
  }

  /**
   * The strongest available proof this connection is genuinely
   * authenticated: Dhan only ever sends real market-data frames over an
   * accepted connection. This is therefore the only place `state`
   * transitions to CONNECTED (and "market_data.dhan.authenticated" logs)
   * and the only place the reconnect backoff counter resets — see
   * `connect()`'s and `scheduleReconnect()`'s docstrings for why a bare
   * transport-level open was not a safe signal for either.
   */
  private markConnectionLive(): void {
    if (this.state !== MarketDataConnectionState.CONNECTED) {
      this.setState(MarketDataConnectionState.CONNECTED);
      this.logger.log(
        JSON.stringify({ event: 'market_data.dhan.authenticated' }),
      );
      this.logger.log(
        JSON.stringify({ event: 'dhan.market_data.ws_auth_succeeded' }),
      );
    }
    if (this.reconnectAttempts !== 0) {
      this.logger.log(
        JSON.stringify({
          event: 'market_data.dhan.connection_confirmed_live',
          previousReconnectAttempts: this.reconnectAttempts,
        }),
      );
      this.reconnectAttempts = 0;
    }
    if (this.authFailureRecoveryPending) {
      this.authFailureRecoveryPending = false;
      this.logger.log(
        JSON.stringify({
          event: 'dhan.auth.reconnect_success',
          reason: 'authentication_failure_recovery',
        }),
      );
    }
  }

  /** Only auto-reconnects a connection whose transport genuinely opened and
   * then dropped — an error/close during the initial connect() attempt's
   * own handshake (before `transportOpen` is ever set) is left for that
   * call's own caller to handle. Keyed off `transportOpen`, not `state`:
   * `state` may still be CONNECTING (not yet CONNECTED) at the moment Dhan
   * rejects an invalid/expired token, since that only happens once real
   * data proves the connection live — but the transport genuinely did open
   * and must still trigger a reconnect. */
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
    const wasAuthenticated = this.state === MarketDataConnectionState.CONNECTED;
    this.logger.warn(
      JSON.stringify({
        event: 'market_data.dhan.disconnected',
        wasAuthenticated,
        closeCode: closeInfo?.code ?? null,
        closeReason: closeInfo?.reason ?? null,
        errorName: error?.name ?? null,
        errorMessage: error?.message ?? null,
      }),
    );
    this.clearHeartbeatSignal();
    this.clearAuthRenewalTimer();

    // A transport that dropped without ever proving itself authenticated
    // (see this method's own docstring for why `state` rather than a
    // dedicated flag is the right signal) is the strongest available proof
    // Dhan rejected the token — force DhanAuthService to regenerate rather
    // than have the next connect() attempt reuse the same rejected token.
    if (!wasAuthenticated) {
      this.logger.warn(
        JSON.stringify({ event: 'dhan.market_data.ws_auth_failed' }),
      );
      this.dhanAuthService.handleAuthenticationFailure();
      this.authFailureRecoveryPending = true;
      this.logger.warn(
        JSON.stringify({
          event: 'dhan.auth.reconnect_started',
          reason: 'authentication_failure_detected',
        }),
      );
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
          event: 'market_data.dhan.reconnect_exhausted',
          reconnectAttempts: this.reconnectAttempts,
          maxRetries: this.reconnectOptions.maxRetries,
          reason:
            'Repeated connect/disconnect cycles without ever receiving a real Dhan data frame — check DHAN_CLIENT_ID/DHAN_ACCESS_TOKEN validity.',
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
        event: 'market_data.dhan.reconnect_scheduled',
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

  private buildConnectionUrl(clientId: string, accessToken: string): string {
    const params = new URLSearchParams({
      version: '2',
      token: accessToken,
      clientId,
      authType: '2',
    });
    // `ConfigService.dhanWsUrl` (env `DHAN_WS_URL`, validated in
    // env.validation.ts) — not a separate hardcoded constant, which
    // previously ignored any operator override entirely despite the env
    // var being documented and validated as if it mattered.
    return `${this.configService.dhanWsUrl}?${params.toString()}`;
  }
}
