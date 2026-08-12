import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { CLOCK } from '@shared/clock/clock.constants';
import type { IClock } from '@shared/clock/clock.interface';
import { generateTotp } from '@modules/broker/broker-auth/totp/totp.generator';
import type { IBrokerHttpClient } from '@modules/broker/broker-auth/interfaces/broker-http-client.interface';
import {
  AUTH_RETRY_BASE_DELAY_MS,
  AUTH_RETRY_MAX_DELAY_MS,
  DHAN_AUTH_BASE_URL,
  DHAN_AUTH_HTTP_CLIENT,
  DHAN_AUTH_HTTP_TIMEOUT_MS,
  DHAN_GENERATE_ACCESS_TOKEN_PATH,
  FALLBACK_TOKEN_TTL_MS,
  TOKEN_EXPIRY_SAFETY_MARGIN_MS,
} from './dhan-auth.constants';
import type {
  DhanAuthHealth,
  DhanAuthMode,
  DhanTokenStatus,
} from './dhan-auth-health.model';
import { DhanAuthUnavailableException } from './dhan-auth.exception';

interface ParsedAccessToken {
  readonly accessToken: string;
  readonly expiresAt: Date;
  readonly expirySource: 'response' | 'fallback_24h';
}

/**
 * Owns Dhan's TOTP-based headless "Generate Access Token" flow — the
 * automatic replacement for a human manually pasting a fresh
 * `DHAN_ACCESS_TOKEN` roughly once a day. Two independent auth paths
 * coexist:
 *
 *  - TOTP auth (`DHAN_CLIENT_PIN` + `DHAN_TOTP_SECRET` both configured):
 *    this class generates a fresh 6-digit TOTP code, exchanges it for an
 *    access token via `POST https://auth.dhan.co/app/generateAccessToken`,
 *    and holds the result in memory only — never persisted to disk/DB,
 *    never logged.
 *  - Legacy static token (`DHAN_ACCESS_TOKEN` only): `getValidAccessToken`
 *    simply returns the configured env value verbatim, unchanged from the
 *    pre-existing behavior. No proactive renewal is attempted for this
 *    path — it is a manual-refresh fallback only.
 *
 * TOTP auth wins whenever it's configured, even if a static token is also
 * present (env.validation.ts requires only one path, not both, but the
 * automatic path is always preferred when available).
 */
@Injectable()
export class DhanAuthService {
  private readonly logger = new Logger(DhanAuthService.name);

  /** In-memory only — see class docstring. Never persisted, never logged. */
  private accessToken: string | null = null;
  private expiresAt: Date | null = null;

  /** Single-flight lock: concurrent callers during regeneration share this one promise instead of firing parallel POSTs. */
  private inFlight: Promise<string> | null = null;

  private consecutiveFailures = 0;
  private nextAllowedAttemptAtMs = 0;

  constructor(
    private readonly configService: ConfigService,
    @Inject(DHAN_AUTH_HTTP_CLIENT)
    private readonly httpClient: IBrokerHttpClient,
    @Inject(CLOCK) private readonly clock: IClock,
  ) {}

  isTotpAuthConfigured(): boolean {
    return this.configService.hasDhanTotpAuthCredentials;
  }

  private hasStaticToken(): boolean {
    return this.configService.dhanAccessToken.trim() !== '';
  }

  /** Current 6-digit TOTP code derived from DHAN_TOTP_SECRET, using the existing RFC 6238 generator. */
  generateTOTP(): string {
    return generateTotp(this.configService.dhanTotpSecret, {
      timestamp: this.clock.now().getTime(),
    });
  }

  /** True once fewer than TOKEN_EXPIRY_SAFETY_MARGIN_MS remain — or no token has ever been generated at all. */
  isTokenExpired(): boolean {
    if (this.expiresAt === null) {
      return true;
    }
    return (
      this.expiresAt.getTime() - this.clock.now().getTime() <=
      TOKEN_EXPIRY_SAFETY_MARGIN_MS
    );
  }

  /**
   * Exchanges a fresh TOTP code for a new access token via Dhan's
   * generateAccessToken endpoint. Public mainly so it can be unit-tested
   * directly; `getValidAccessToken`/`renewIfRequired` are the normal entry
   * points. Single-flight protected.
   */
  async generateAccessToken(): Promise<string> {
    return this.regenerate();
  }

  /**
   * Returns a currently-valid access token, generating (or renewing) one
   * as needed. Throws `DhanAuthUnavailableException` if no valid token can
   * be produced — callers must never fall back to mock data or silently
   * keep using a stale token on that failure.
   */
  async getValidAccessToken(): Promise<string> {
    if (!this.isTotpAuthConfigured()) {
      if (!this.hasStaticToken()) {
        throw new DhanAuthUnavailableException(
          'Neither DHAN_ACCESS_TOKEN nor a complete DHAN_CLIENT_PIN/DHAN_TOTP_SECRET pair is configured.',
        );
      }
      // Legacy static-token path: unchanged behavior, no proactive renewal.
      return this.configService.dhanAccessToken;
    }

    if (this.accessToken !== null && !this.isTokenExpired()) {
      return this.accessToken;
    }

    return this.regenerate();
  }

  /**
   * Proactive renewal, intended to be called on a timer well before actual
   * expiry. No-op (returns false) for the static-token path, when TOTP
   * auth isn't configured, or when the current token still has comfortable
   * headroom. Returns true only when the token actually changed, so the
   * caller (DhanMarketDataProvider) knows whether a WS reconnect is
   * warranted.
   */
  async renewIfRequired(): Promise<boolean> {
    if (!this.isTotpAuthConfigured()) {
      return false;
    }
    if (this.accessToken !== null && !this.isTokenExpired()) {
      return false;
    }
    const previous = this.accessToken;
    const next = await this.regenerate();
    return next !== previous;
  }

  /**
   * Called when the WebSocket signals an authentication problem (e.g. a
   * transport that opened but was rejected before ever going live).
   * Forces the next `getValidAccessToken()` call to regenerate rather than
   * reuse a token Dhan has just proven invalid.
   */
  handleAuthenticationFailure(): void {
    this.logger.warn(
      JSON.stringify({
        event: 'dhan.auth.token_expiry_detected',
        hadToken: this.accessToken !== null,
      }),
    );
    this.accessToken = null;
    this.expiresAt = null;
  }

  /** Safe, credential-free snapshot for MarketDataController's health endpoint. */
  getHealth(): DhanAuthHealth {
    const totpConfigured = this.isTotpAuthConfigured();
    const staticConfigured = this.hasStaticToken();
    const configured = totpConfigured || staticConfigured;
    const authMode: DhanAuthMode = totpConfigured
      ? 'TOTP'
      : staticConfigured
        ? 'STATIC'
        : 'NONE';

    let tokenStatus: DhanTokenStatus;
    if (!configured) {
      tokenStatus = 'NOT_CONFIGURED';
    } else if (authMode === 'STATIC') {
      // The static token's actual validity isn't tracked here — this path
      // is the legacy manual-refresh fallback, unchanged from before.
      tokenStatus = 'VALID';
    } else if (this.accessToken === null) {
      tokenStatus = 'INVALID';
    } else if (this.isTokenExpired()) {
      tokenStatus = 'EXPIRING';
    } else {
      tokenStatus = 'VALID';
    }

    return {
      configured,
      authMode,
      tokenStatus,
      expiresAt: this.expiresAt ? this.expiresAt.toISOString() : null,
      consecutiveFailures: this.consecutiveFailures,
    };
  }

  private async regenerate(): Promise<string> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const now = this.clock.now().getTime();
    if (now < this.nextAllowedAttemptAtMs) {
      throw new DhanAuthUnavailableException(
        `Dhan token generation is backing off after repeated failures; next attempt allowed at ${new Date(this.nextAllowedAttemptAtMs).toISOString()}.`,
      );
    }

    this.inFlight = this.doGenerate();
    try {
      return await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  private async doGenerate(): Promise<string> {
    const dhanClientId = this.configService.dhanClientId;
    const pin = this.configService.dhanClientPin;
    const totpSecret = this.configService.dhanTotpSecret;
    const diagnostics = {
      dhanClientIdConfigured: dhanClientId.trim() !== '',
      pinConfigured: pin.trim() !== '',
      totpSecretConfigured: totpSecret.trim() !== '',
      serverTime: new Date(this.clock.now().getTime()).toISOString(),
    };
    this.logger.log(
      JSON.stringify({
        event: 'dhan.auth.token_generation_started',
        ...diagnostics,
      }),
    );
    let httpStatus: number | undefined;
    try {
      const totp = this.generateTOTP();
      this.logger.log(
        JSON.stringify({
          event: 'dhan.auth.totp_generated',
          generatedTotpLength: totp.length,
          generatedTotpValidFormat: /^\d{6}$/.test(totp),
        }),
      );
      // Dhan's generateAccessToken endpoint requires dhanClientId/pin/totp as
      // URL query parameters, not a JSON body — a JSON body is rejected with
      // HTTP 400. See https://dhanhq.co/docs/v2/authentication/.
      const query = new URLSearchParams({
        dhanClientId: dhanClientId.trim(),
        pin: pin.trim(),
        totp,
      });
      const response = await this.httpClient.request<unknown>({
        method: 'POST',
        url: `${DHAN_AUTH_BASE_URL}${DHAN_GENERATE_ACCESS_TOKEN_PATH}?${query.toString()}`,
        headers: {
          Accept: 'application/json',
        },
        timeoutMs: DHAN_AUTH_HTTP_TIMEOUT_MS,
      });
      httpStatus = response.status;
      const topLevelKeys = this.safeTopLevelKeys(response.body);
      this.logger.log(
        JSON.stringify({
          event: 'dhan.auth.token_response_received',
          tokenGenerationHTTPStatus: httpStatus,
          responseTopLevelKeys: topLevelKeys,
        }),
      );

      const parsed = this.parseResponse(
        response.status,
        response.body,
        topLevelKeys,
      );
      this.accessToken = parsed.accessToken;
      this.expiresAt = parsed.expiresAt;
      this.consecutiveFailures = 0;
      this.nextAllowedAttemptAtMs = 0;
      this.logger.log(
        JSON.stringify({
          event: 'dhan.auth.token_generation_success',
          tokenGenerationHTTPStatus: httpStatus,
          accessTokenFound: true,
          expiresAt: parsed.expiresAt.toISOString(),
          expirySource: parsed.expirySource,
        }),
      );
      return parsed.accessToken;
    } catch (error) {
      this.consecutiveFailures += 1;
      const delay = Math.min(
        AUTH_RETRY_BASE_DELAY_MS * 2 ** (this.consecutiveFailures - 1),
        AUTH_RETRY_MAX_DELAY_MS,
      );
      this.nextAllowedAttemptAtMs = this.clock.now().getTime() + delay;
      this.logger.error(
        JSON.stringify({
          event: 'dhan.auth.token_generation_failed',
          ...diagnostics,
          tokenGenerationHTTPStatus: httpStatus ?? null,
          consecutiveFailures: this.consecutiveFailures,
          nextRetryDelayMs: delay,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          sanitizedErrorMessage: this.sanitizeErrorMessage(
            error instanceof Error ? error.message : 'unknown error',
          ),
        }),
      );
      throw error instanceof DhanAuthUnavailableException
        ? error
        : new DhanAuthUnavailableException(
            `Dhan TOTP-based access-token generation failed: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
    }
  }

  /** Strips anything resembling a token/secret from an error message before it's logged. */
  private sanitizeErrorMessage(message: string): string {
    return message.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted-jwt]');
  }

  /** Top-level key NAMES only (never values) — safe to log, and the minimum needed to diagnose an unexpected Dhan response shape without risking a credential leak. */
  private safeTopLevelKeys(body: unknown): string[] {
    if (typeof body !== 'object' || body === null) {
      return [];
    }
    return Object.keys(body as Record<string, unknown>);
  }

  private parseResponse(
    status: number,
    body: unknown,
    topLevelKeys: string[],
  ): ParsedAccessToken {
    if (status < 200 || status >= 300) {
      throw new DhanAuthUnavailableException(
        `Dhan generateAccessToken rejected the request (HTTP ${status}).`,
      );
    }
    if (typeof body !== 'object' || body === null) {
      throw new DhanAuthUnavailableException(
        'Dhan generateAccessToken returned an unexpected response body.',
      );
    }

    const record = body as Record<string, unknown>;
    const data =
      typeof record.data === 'object' && record.data !== null
        ? (record.data as Record<string, unknown>)
        : record;
    const nestedDataKeys =
      data === record ? [] : Object.keys(data as Record<string, unknown>);

    // Dhan's documented shape is a flat { accessToken, expiryTime, ... }
    // object, but some accounts/error paths return { data: {...} } or use
    // access_token/authToken instead — cover the field-name variants we can
    // reasonably anticipate without ever guessing at an undocumented value.
    const accessToken = this.firstString(
      data.accessToken,
      data.token,
      data.access_token,
      data.authToken,
      record.accessToken,
      record.token,
      record.access_token,
      record.authToken,
    );
    if (!accessToken) {
      throw new DhanAuthUnavailableException(
        `Dhan generateAccessToken response did not contain an access token (top-level keys: [${topLevelKeys.join(', ')}]${nestedDataKeys.length > 0 ? `, data keys: [${nestedDataKeys.join(', ')}]` : ''}).`,
      );
    }

    const expiryRaw = this.firstDefined(
      data.expiryTime,
      data.expiresAt,
      data.expiry,
      record.expiryTime,
      record.expiresAt,
      record.expiry,
    );
    const decoded = this.decodeExpiry(expiryRaw);
    if (decoded) {
      return { accessToken, expiresAt: decoded, expirySource: 'response' };
    }

    // Defensive last resort — see class docstring: Dhan's exact response
    // shape for this endpoint isn't verifiable in this environment.
    return {
      accessToken,
      expiresAt: new Date(this.clock.now().getTime() + FALLBACK_TOKEN_TTL_MS),
      expirySource: 'fallback_24h',
    };
  }

  private decodeExpiry(value: unknown): Date | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      // Dhan JWT `exp` claims and most REST expiry fields are seconds since
      // epoch; treat anything below a year-2100-in-ms threshold as seconds.
      const ms = value < 10_000_000_000 ? value * 1000 : value;
      const date = new Date(ms);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    if (typeof value === 'string' && value.trim() !== '') {
      const numeric = Number(value);
      if (!Number.isNaN(numeric) && /^\d+$/.test(value.trim())) {
        return this.decodeExpiry(numeric);
      }
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date;
    }
    return null;
  }

  private firstString(...values: unknown[]): string | null {
    for (const value of values) {
      if (typeof value === 'string' && value.trim() !== '') {
        return value;
      }
    }
    return null;
  }

  private firstDefined(...values: unknown[]): unknown {
    for (const value of values) {
      if (value !== undefined && value !== null) {
        return value;
      }
    }
    return undefined;
  }
}
