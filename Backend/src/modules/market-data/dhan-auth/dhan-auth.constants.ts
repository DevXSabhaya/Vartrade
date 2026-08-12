/**
 * DhanHQ's TOTP-based headless "Generate Access Token" endpoint. Lives on a
 * different host (`auth.dhan.co`) than the regular REST API
 * (`ConfigService.dhanRestUrl`, `api.dhan.co`) — deliberately NOT sourced
 * from that same config value. Not publicly documented with the same
 * rigor as the REST/WebSocket endpoints, so this class is defensive about
 * the response shape (see dhan-auth.service.ts's response parsing).
 */
export const DHAN_AUTH_BASE_URL = 'https://auth.dhan.co';
export const DHAN_GENERATE_ACCESS_TOKEN_PATH = '/app/generateAccessToken';

/** Renew proactively once fewer than this much time remains on the current token — comfortably inside Dhan's ~24h token lifetime. */
export const TOKEN_EXPIRY_SAFETY_MARGIN_MS = 10 * 60 * 1000;

/** Used only when Dhan's response carries no explicit/decodable expiry — a conservative last resort, not the expected path. */
export const FALLBACK_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

/** Base delay for the exponential backoff applied after consecutive token-generation failures. */
export const AUTH_RETRY_BASE_DELAY_MS = 5_000;

/** Hard cap on the backoff delay so a prolonged Dhan auth outage never means "retry once a day." */
export const AUTH_RETRY_MAX_DELAY_MS = 5 * 60 * 1000;

export const DHAN_AUTH_HTTP_TIMEOUT_MS = 10_000;

export const DHAN_AUTH_HTTP_CLIENT = Symbol('DHAN_AUTH_HTTP_CLIENT');
