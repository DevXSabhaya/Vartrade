export type AngelOneSessionStatus =
  'VALID' | 'EXPIRING' | 'INVALID' | 'NOT_CONFIGURED';

/**
 * A safe, credential-free snapshot of AngelOneAuthService's internal state
 * — never the JWT/feed token themselves, never password/TOTP secret.
 * Surfaced by MarketDataController's health endpoint so an operator (or the
 * frontend) can see "is Angel One auth actually working right now" without
 * any access to server logs or secrets.
 */
export interface AngelOneAuthHealth {
  readonly configured: boolean;
  readonly sessionStatus: AngelOneSessionStatus;
  readonly expiresAt: string | null;
  readonly feedReceived: boolean;
  readonly consecutiveFailures: number;
}
