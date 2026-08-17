import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { EVENT_BUS } from '@core/event-bus/event-bus.constants';
import type { IEventBus } from '@core/event-bus/event-bus.interface';
import { CLOCK } from '@shared/clock/clock.constants';
import type { IClock } from '@shared/clock/clock.interface';
import { TIMER_SCHEDULER } from '@shared/scheduler/timer-scheduler.constants';
import type { ITimerScheduler } from '@shared/scheduler/timer-scheduler.interface';
import { MarketPriceUpdatedEvent } from '@shared/events/market-price-updated.event';
import type { IMarketDataProvider } from './interfaces/market-data-provider.interface';
import type { Tick } from './models/tick.model';
import type { MarketDataInstrument } from './models/market-data-instrument.model';
import { MarketDataConnectionState } from './models/market-data-connection-state.enum';
import { MarketDataProviderType } from './models/market-data-provider-type.enum';
import type { MarketDataHealth } from './models/market-data-health.model';
import type { ReconnectOptions } from './models/reconnect-options.model';
import {
  PRIMARY_MARKET_DATA_PROVIDER,
  MARKET_DATA_PROVIDER_TYPE,
  MARKET_DATA_RECONNECT_OPTIONS,
} from './market-data-provider.constants';
import { SubscriptionManager } from './subscription/subscription-manager';
import { UnknownInstrumentSubscriptionException } from './exceptions/unknown-instrument-subscription.exception';
import {
  MarketDataConnectedEvent,
  MarketDataDisconnectedEvent,
  MarketDataReconnectingEvent,
  MarketDataStateChangedEvent,
  SubscriptionAddedEvent,
  SubscriptionRemovedEvent,
  HeartbeatReceivedEvent,
} from './events';

/**
 * The single owner of market data. Depends only on `IMarketDataProvider`
 * (bound once, at module-wiring time, to whichever concrete provider
 * `ConfigService.marketDataProvider` selects) — there is no runtime
 * switching, no TradingMode dependency, and no BrokerSession dependency
 * (Core Architecture Principles #1-#3). Paper and Live trading both read
 * from this same service, so they always observe identical prices
 * (Principle #5): every consumer — charts, watchlist, search, bots, paper
 * trading, live trading, option chain, scanners — calls this one service.
 */
@Injectable()
export class MarketDataService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketDataService.name);
  private connectionState = MarketDataConnectionState.DISCONNECTED;
  private lastHeartbeatAt: Date | null = null;
  private lastTickReceivedAt: Date | null = null;
  private lastTickTimestamp: Date | null = null;
  private reconnectEventCount = 0;
  private watchdogHandle: unknown = null;
  private started = false;
  // Keyed by instrumentToken — lets a client that subscribes after ticks have
  // already started flowing receive an immediate snapshot instead of waiting
  // indefinitely for the next one (RealtimeGateway.handleSubscribeInstrument
  // is this getter's only external caller).
  private readonly lastTickByInstrument = new Map<string, Tick>();

  constructor(
    @Inject(PRIMARY_MARKET_DATA_PROVIDER)
    private readonly provider: IMarketDataProvider,
    @Inject(MARKET_DATA_PROVIDER_TYPE)
    private readonly providerType: MarketDataProviderType,
    private readonly subscriptionManager: SubscriptionManager,
    @Inject(EVENT_BUS) private readonly eventBus: IEventBus,
    @Inject(CLOCK) private readonly clock: IClock,
    @Inject(TIMER_SCHEDULER) private readonly scheduler: ITimerScheduler,
    @Inject(MARKET_DATA_RECONNECT_OPTIONS)
    private readonly reconnectOptions: ReconnectOptions,
  ) {}

  onModuleInit(): void {
    this.provider.onTick((tick) => this.handleTick(tick));
    this.provider.onHeartbeat(() => this.handleHeartbeat());
    this.provider.onConnectionStateChange((state) =>
      this.handleConnectionStateChange(state),
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.clearWatchdog();
    if (this.started) {
      await this.provider.disconnect();
    }
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }
    this.started = true;
    await this.provider.connect();
    this.startHeartbeatWatchdog();
  }

  async stop(): Promise<void> {
    this.clearWatchdog();
    await this.provider.disconnect();
    this.started = false;
  }

  async subscribeInstrument(
    instrument: MarketDataInstrument,
    subscriberId: string,
  ): Promise<void> {
    // Startup recovery (`RecoveryBootstrapService`) and the morning-startup
    // job are the *automatic* ways this provider connects, but both are
    // gated behind feature flags that default to disabled — without this,
    // an operator who hasn't flipped either flag would have a socket that
    // connects and subscribes cleanly while the provider itself never
    // started, so no tick could ever arrive. Subscribing is the one signal
    // that ticks are actually wanted right now, so it lazily starts the
    // provider itself; `start()` is idempotent (`this.started` guard) so
    // this never double-connects once real startup recovery has already
    // run.
    if (!this.started) {
      await this.start();
    }

    const { isNewInstrument } = this.subscriptionManager.addSubscriber(
      instrument,
      subscriberId,
    );
    if (isNewInstrument) {
      await this.provider.subscribe([instrument]);
      this.logger.log(
        JSON.stringify({
          event: 'market_data.provider_subscribed',
          instrumentToken: instrument.instrumentToken,
          exchange: instrument.exchange,
          tradingSymbol: instrument.tradingSymbol,
          timestamp: new Date().toISOString(),
        }),
      );
    }
    this.eventBus.publish(
      new SubscriptionAddedEvent(instrument.instrumentToken, subscriberId),
    );
  }

  async unsubscribeInstrument(
    instrumentToken: string,
    subscriberId: string,
  ): Promise<void> {
    const { isFullyUnsubscribed } = this.subscriptionManager.removeSubscriber(
      instrumentToken,
      subscriberId,
    );
    if (isFullyUnsubscribed) {
      await this.provider.unsubscribe([instrumentToken]);
    }
    this.eventBus.publish(
      new SubscriptionRemovedEvent(instrumentToken, subscriberId),
    );
  }

  /** Last tick observed for this instrument, or null if none has arrived since this process started (or ever, for an instrument nobody has subscribed to yet). */
  getLastTick(instrumentToken: string): Tick | null {
    return this.lastTickByInstrument.get(instrumentToken) ?? null;
  }

  /** Every instrument currently subscribed by at least one subscriber — used by `/market-data/health` to report exactly what this process is listening to right now. */
  getSubscribedInstruments(): readonly MarketDataInstrument[] {
    return this.subscriptionManager.getSubscribedInstruments();
  }

  getSubscriberCount(instrumentToken: string): number {
    if (!this.subscriptionManager.isSubscribed(instrumentToken)) {
      throw new UnknownInstrumentSubscriptionException(
        `No active subscription for instrument ${instrumentToken}`,
      );
    }
    return this.subscriptionManager.getSubscriberCount(instrumentToken);
  }

  getHealth(): MarketDataHealth {
    const now = this.clock.now();
    return {
      provider: this.providerType.toLowerCase(),
      providerType: this.providerType,
      state: this.connectionState,
      connected: this.provider.isConnected(),
      authenticated: this.isGenuinelyLive(),
      lastTickAt: this.lastTickReceivedAt
        ? this.lastTickReceivedAt.getTime()
        : null,
      latencyMs:
        this.lastTickReceivedAt && this.lastTickTimestamp
          ? this.lastTickReceivedAt.getTime() - this.lastTickTimestamp.getTime()
          : null,
      heartbeatAgeMs: this.lastHeartbeatAt
        ? now.getTime() - this.lastHeartbeatAt.getTime()
        : null,
      subscriptionsCount: this.subscriptionManager.count(),
    };
  }

  /**
   * Whether the connection is genuinely delivering live data right now —
   * NOT merely "transport open". Angel One exposes the finer-grained `LIVE`
   * state (see `MarketDataConnectionState`) and requires it explicitly,
   * since its own `CONNECTED` means "transport open, no tick parsed yet"
   * and must never be reported as authenticated. Mock only ever reaches
   * `CONNECTED`, but already does so exclusively once genuinely delivering
   * data — see its own state-machine docstring — so `CONNECTED` alone is
   * sufficient proof for it.
   */
  private isGenuinelyLive(): boolean {
    return this.connectionState === this.genuinelyLiveState();
  }

  /** The single `MarketDataConnectionState` value that means "genuinely delivering live data" for the currently-active provider. */
  private genuinelyLiveState(): MarketDataConnectionState {
    return this.providerType === MarketDataProviderType.ANGELONE
      ? MarketDataConnectionState.LIVE
      : MarketDataConnectionState.CONNECTED;
  }

  private handleTick(tick: Tick): void {
    const isFirstTickForInstrument = !this.lastTickByInstrument.has(
      tick.instrumentToken,
    );
    this.lastTickReceivedAt = this.clock.now();
    this.lastTickTimestamp = tick.timestamp;
    this.lastTickByInstrument.set(tick.instrumentToken, tick);
    if (isFirstTickForInstrument) {
      this.logger.log(
        JSON.stringify({
          event: 'market_data.first_tick',
          instrumentToken: tick.instrumentToken,
          exchange: tick.exchange,
          timestamp: tick.timestamp.toISOString(),
        }),
      );
    }
    this.eventBus.publish(
      new MarketPriceUpdatedEvent(tick.instrumentToken, tick.lastPrice),
    );
  }

  private handleHeartbeat(): void {
    this.lastHeartbeatAt = this.clock.now();
    this.eventBus.publish(new HeartbeatReceivedEvent(this.providerType));
  }

  private handleConnectionStateChange(state: MarketDataConnectionState): void {
    this.connectionState = state;

    // Fires on every transition (including AUTHENTICATING and a
    // transport-open-but-not-live CONNECTED) so RealtimeGateway can give
    // the frontend the full state machine — never just a binary
    // connected/disconnected signal that could be confused with Socket.IO's
    // own connection status.
    this.eventBus.publish(
      new MarketDataStateChangedEvent(
        this.providerType,
        state,
        state === this.genuinelyLiveState(),
      ),
    );

    // Only the state that represents "genuinely live" for this provider
    // (see isGenuinelyLive()) resets the reconnect backoff and publishes
    // MarketDataConnectedEvent — a bare transport-level CONNECTED for a
    // provider that also exposes LIVE (currently only Angel One) is NOT
    // that signal.
    if (state === this.genuinelyLiveState()) {
      this.reconnectEventCount = 0;
      this.lastHeartbeatAt = this.clock.now();
      this.eventBus.publish(new MarketDataConnectedEvent(this.providerType));
    } else if (state === MarketDataConnectionState.DISCONNECTED) {
      this.eventBus.publish(new MarketDataDisconnectedEvent(this.providerType));
    } else if (state === MarketDataConnectionState.RECONNECTING) {
      this.reconnectEventCount += 1;
      this.eventBus.publish(
        new MarketDataReconnectingEvent(
          this.providerType,
          this.reconnectEventCount,
        ),
      );
    }
  }

  private startHeartbeatWatchdog(): void {
    this.lastHeartbeatAt = this.clock.now();
    this.watchdogHandle = this.scheduler.setInterval(
      () => this.checkHeartbeatStaleness(),
      this.reconnectOptions.heartbeatCheckIntervalMs,
    );
  }

  private checkHeartbeatStaleness(): void {
    if (!this.provider.isConnected() || this.lastHeartbeatAt === null) {
      return;
    }
    const age = this.clock.now().getTime() - this.lastHeartbeatAt.getTime();
    if (age > this.reconnectOptions.heartbeatTimeoutMs) {
      this.provider.reconnect().catch(() => undefined);
    }
  }

  private clearWatchdog(): void {
    if (this.watchdogHandle !== null) {
      this.scheduler.clearInterval(this.watchdogHandle);
      this.watchdogHandle = null;
    }
  }
}
