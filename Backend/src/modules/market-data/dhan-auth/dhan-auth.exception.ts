import { InfrastructureException } from '@common/exceptions/infrastructure.exception';

/**
 * Thrown when DhanAuthService cannot produce a valid access token at all —
 * neither a configured static DHAN_ACCESS_TOKEN nor a successful TOTP
 * generation. Callers (DhanMarketDataProvider) must NOT fall back to mock
 * data or keep using an expired token on this — it should surface as a
 * clear "Dhan authentication unavailable" state via MarketDataService's
 * existing DISCONNECTED reporting.
 */
export class DhanAuthUnavailableException extends InfrastructureException {
  constructor(
    message = 'Dhan authentication unavailable: no valid access token could be produced.',
  ) {
    super(message);
  }
}
