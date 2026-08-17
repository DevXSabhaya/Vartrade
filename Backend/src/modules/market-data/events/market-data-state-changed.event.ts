import { DomainEvent } from '@core/event-bus/events/domain-event.base';
import type { MarketDataProviderType } from '../models/market-data-provider-type.enum';
import type { MarketDataConnectionState } from '../models/market-data-connection-state.enum';

/**
 * Fires on EVERY connection-state transition (including AUTHENTICATING and
 * the transport-open-but-not-yet-live CONNECTED, which the older
 * MarketDataConnectedEvent/Disconnected/Reconnecting events don't cover on
 * their own) — the source RealtimeGateway uses to give the frontend the
 * full state machine, not just a binary connected/disconnected signal.
 */
export class MarketDataStateChangedEvent extends DomainEvent {
  static readonly EVENT_NAME = 'market-data.state-changed';
  readonly eventName = MarketDataStateChangedEvent.EVENT_NAME;

  constructor(
    public readonly providerType: MarketDataProviderType,
    public readonly state: MarketDataConnectionState,
    /** True only once genuinely delivering live data — see `MarketDataService.isGenuinelyLive()`. */
    public readonly authenticated: boolean,
  ) {
    super();
  }
}
