import { InfrastructureException } from '@common/exceptions/infrastructure.exception';

/**
 * Thrown when AngelOneAuthService cannot produce a valid session at all —
 * missing configuration or a failed TOTP login. Callers
 * (AngelOneMarketDataProvider) must NOT fall back to mock data or keep
 * using a stale session on this — it should surface as a clear "Angel One
 * authentication unavailable" state via MarketDataService's existing
 * DISCONNECTED reporting.
 */
export class AngelOneAuthUnavailableException extends InfrastructureException {
  constructor(
    message = 'Angel One authentication unavailable: no valid session could be produced.',
  ) {
    super(message);
  }
}
