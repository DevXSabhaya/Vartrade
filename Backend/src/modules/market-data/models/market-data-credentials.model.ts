export interface MarketDataCredentials {
  readonly clientId: string;
  readonly accessToken: string;
}

/**
 * Safe-to-log diagnostic summary of the configured market-data credentials —
 * never the credentials themselves. Exists purely so production logs can
 * answer "is a token even configured, and does it look like the one I think
 * I set" (length/prefix/suffix) without ever exposing enough to reconstruct
 * or replay the real value.
 */
export interface MarketDataCredentialsDiagnostics {
  readonly clientIdConfigured: boolean;
  readonly tokenConfigured: boolean;
  readonly tokenLength: number;
  readonly tokenPrefix: string | null;
  readonly tokenSuffix: string | null;
}
