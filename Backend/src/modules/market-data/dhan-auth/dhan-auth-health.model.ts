export type DhanTokenStatus =
  'VALID' | 'EXPIRING' | 'INVALID' | 'NOT_CONFIGURED';

export type DhanAuthMode = 'TOTP' | 'STATIC' | 'NONE';

/**
 * A safe, credential-free snapshot of DhanAuthService's internal state —
 * never the token itself, never PIN/TOTP secret. Surfaced by
 * MarketDataController's health endpoint so an operator (or the frontend)
 * can see "is Dhan auth actually working right now" without any access to
 * server logs or secrets.
 */
export interface DhanAuthHealth {
  readonly configured: boolean;
  readonly authMode: DhanAuthMode;
  readonly tokenStatus: DhanTokenStatus;
  readonly expiresAt: string | null;
  readonly consecutiveFailures: number;
}
