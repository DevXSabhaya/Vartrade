/**
 * Broker-independent account/funds summary — every field is `null` (never
 * fabricated) when the broker's API didn't return a usable number for it.
 * Produced by whichever broker's own account service (currently
 * `AngelOneAccountService`) is wired in.
 */
export interface BrokerAccountSummary {
  readonly availableBalance: number | null;
  readonly usedMargin: number | null;
  readonly availableMargin: number | null;
  readonly todaysRealizedPnl: number | null;
  readonly unrealizedPnl: number | null;
}
