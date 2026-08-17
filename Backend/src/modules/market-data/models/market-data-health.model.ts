import type { MarketDataConnectionState } from './market-data-connection-state.enum';
import type { MarketDataProviderType } from './market-data-provider-type.enum';

/**
 * Consumed later by the Broker Health Monitor (a later phase) — Market Data
 * only needs to expose this snapshot, never push it anywhere itself.
 */
export interface MarketDataHealth {
  /** Lowercase display form of `providerType` (e.g. "angelone") — a convenience for consumers that want a simple string rather than the enum. */
  readonly provider: string;
  readonly providerType: MarketDataProviderType;
  readonly state: MarketDataConnectionState;
  /** Transport-level: true once the underlying connection is open (CONNECTED or LIVE) — NOT proof of a genuinely live tick. See `authenticated` for that. */
  readonly connected: boolean;
  /**
   * True only once at least one real tick has been successfully parsed on
   * the CURRENT connection (state === LIVE for providers that expose that
   * distinction, e.g. Angel One) — never true merely because the transport
   * opened. This is the single field consumers must check before treating
   * a price as genuinely live rather than stale/cached.
   */
  readonly authenticated: boolean;
  /** Wall-clock time (ms since epoch) this backend process actually received and successfully parsed the most recent tick — null if none has arrived yet. Distinct from the tick's own exchange timestamp (used for `latencyMs`). */
  readonly lastTickAt: number | null;
  readonly latencyMs: number | null;
  readonly heartbeatAgeMs: number | null;
  readonly subscriptionsCount: number;
}
