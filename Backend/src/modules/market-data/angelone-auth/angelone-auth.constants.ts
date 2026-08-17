/**
 * Angel One SmartAPI's authentication REST base URL — verified against
 * Angel One's own official `smartapi-python` reference client and public
 * SmartAPI documentation search results (loginByPassword path). Not sourced
 * from ConfigService — hardcoded, since there is no legitimate reason to
 * point this at anything else.
 */
export const ANGELONE_AUTH_BASE_URL = 'https://apiconnect.angelone.in';
export const ANGELONE_LOGIN_PATH =
  '/rest/auth/angelbroking/user/v1/loginByPassword';
export const ANGELONE_LOGOUT_PATH = '/rest/secure/angelbroking/user/v1/logout';

/** Renew proactively once fewer than this much time remains on the current JWT. */
export const TOKEN_EXPIRY_SAFETY_MARGIN_MS = 5 * 60 * 1000;

/** Used only when the JWT carries no decodable `exp` claim — a conservative last resort. */
export const FALLBACK_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

/** Base delay for the exponential backoff applied after consecutive login failures. */
export const AUTH_RETRY_BASE_DELAY_MS = 5_000;

/** Hard cap on the backoff delay so a prolonged Angel One auth outage never means "retry once a day." */
export const AUTH_RETRY_MAX_DELAY_MS = 5 * 60 * 1000;

export const ANGELONE_AUTH_HTTP_TIMEOUT_MS = 10_000;

export const ANGELONE_AUTH_HTTP_CLIENT = Symbol('ANGELONE_AUTH_HTTP_CLIENT');
