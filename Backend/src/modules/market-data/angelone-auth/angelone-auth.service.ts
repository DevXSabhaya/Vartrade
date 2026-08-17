import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { CLOCK } from '@shared/clock/clock.constants';
import type { IClock } from '@shared/clock/clock.interface';
import { generateTotp } from '@modules/broker/broker-auth/totp/totp.generator';
import type { IBrokerHttpClient } from '@modules/broker/broker-auth/interfaces/broker-http-client.interface';
import {
  ANGELONE_AUTH_BASE_URL,
  ANGELONE_AUTH_HTTP_CLIENT,
  ANGELONE_AUTH_HTTP_TIMEOUT_MS,
  ANGELONE_LOGIN_PATH,
  AUTH_RETRY_BASE_DELAY_MS,
  AUTH_RETRY_MAX_DELAY_MS,
  FALLBACK_TOKEN_TTL_MS,
  TOKEN_EXPIRY_SAFETY_MARGIN_MS,
} from './angelone-auth.constants';
import type {
  AngelOneAuthHealth,
  AngelOneSessionStatus,
} from './angelone-auth-health.model';
import { AngelOneAuthUnavailableException } from './angelone-auth.exception';
import {
  getClientLocalIp,
  getClientMacAddress,
  getClientPublicIp,
} from './angelone-client-network-info.util';

export interface AngelOneSession {
  readonly jwtToken: string;
  readonly feedToken: string;
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

interface ParsedLoginResponse {
  readonly jwtToken: string;
  readonly feedToken: string;
  readonly refreshToken: string;
  readonly expiresAt: Date;
  readonly expirySource: 'jwt_exp_claim' | 'fallback';
}

/**
 * Owns Angel One SmartAPI's TOTP-based login flow (the platform's own
 * shared market-data credential — never a per-user broker session, mirrors
 * the deliberate independence documented for the analogous account-auth service for the same
 * reason). Generates a fresh TOTP from ANGELONE_TOTP_SECRET on every login,
 * exchanges it for a JWT + feed token via SmartAPI's loginByPassword
 * endpoint, and holds the result in memory only — never persisted,
 * never logged.
 */
@Injectable()
export class AngelOneAuthService {
  private readonly logger = new Logger(AngelOneAuthService.name);

  /** In-memory only — see class docstring. Never persisted, never logged. */
  private session: AngelOneSession | null = null;

  /** Single-flight lock: concurrent callers during login share this one promise instead of firing parallel POSTs. */
  private inFlight: Promise<AngelOneSession> | null = null;

  private consecutiveFailures = 0;
  private nextAllowedAttemptAtMs = 0;

  constructor(
    private readonly configService: ConfigService,
    @Inject(ANGELONE_AUTH_HTTP_CLIENT)
    private readonly httpClient: IBrokerHttpClient,
    @Inject(CLOCK) private readonly clock: IClock,
  ) {}

  isConfigured(): boolean {
    return this.configService.hasAngelOneCredentials;
  }

  /** Current 6-digit TOTP code derived from ANGELONE_TOTP_SECRET, using the existing RFC 6238 generator. */
  generateTOTP(): string {
    return generateTotp(this.configService.angelOneTotpSecret, {
      timestamp: this.clock.now().getTime(),
    });
  }

  /** True once fewer than TOKEN_EXPIRY_SAFETY_MARGIN_MS remain — or no session has ever been established at all. */
  isSessionExpired(): boolean {
    if (this.session === null) {
      return true;
    }
    return (
      this.session.expiresAt.getTime() - this.clock.now().getTime() <=
      TOKEN_EXPIRY_SAFETY_MARGIN_MS
    );
  }

  /**
   * Returns a currently-valid session, logging in (or re-logging in) as
   * needed. Throws `AngelOneAuthUnavailableException` if no valid session
   * can be produced — callers must never fall back to mock data or silently
   * keep using an expired session on that failure.
   */
  async getSession(): Promise<AngelOneSession> {
    if (this.session !== null && !this.isSessionExpired()) {
      return this.session;
    }
    return this.login();
  }

  /**
   * Called when the WebSocket signals an authentication problem (e.g. a
   * transport that opened but was rejected before ever going live). Forces
   * the next `getSession()` call to re-login rather than reuse a session
   * Angel One has just proven invalid.
   */
  handleAuthenticationFailure(): void {
    this.logger.warn(
      JSON.stringify({
        event: 'angelone.auth.session_expiry_detected',
        hadSession: this.session !== null,
      }),
    );
    this.session = null;
  }

  /** Safe, credential-free snapshot for MarketDataController's health endpoint. */
  getHealth(): AngelOneAuthHealth {
    const configured = this.isConfigured();

    let sessionStatus: AngelOneSessionStatus;
    if (!configured) {
      sessionStatus = 'NOT_CONFIGURED';
    } else if (this.session === null) {
      sessionStatus = 'INVALID';
    } else if (this.isSessionExpired()) {
      sessionStatus = 'EXPIRING';
    } else {
      sessionStatus = 'VALID';
    }

    return {
      configured,
      sessionStatus,
      expiresAt: this.session ? this.session.expiresAt.toISOString() : null,
      feedReceived: this.session !== null && this.session.feedToken !== '',
      consecutiveFailures: this.consecutiveFailures,
    };
  }

  private async login(): Promise<AngelOneSession> {
    if (this.inFlight !== null) {
      return this.inFlight;
    }

    const now = this.clock.now().getTime();
    if (now < this.nextAllowedAttemptAtMs) {
      throw new AngelOneAuthUnavailableException(
        `Angel One login is backing off after repeated failures; next attempt allowed at ${new Date(this.nextAllowedAttemptAtMs).toISOString()}.`,
      );
    }

    this.inFlight = this.doLogin();
    try {
      return await this.inFlight;
    } finally {
      this.inFlight = null;
    }
  }

  private async doLogin(): Promise<AngelOneSession> {
    const apiKey = this.configService.angelOneApiKey;
    const clientCode = this.configService.angelOneClientCode;
    const password = this.configService.angelOnePassword;
    const totpSecret = this.configService.angelOneTotpSecret;

    const diagnostics = {
      apiKeyConfigured: apiKey.trim() !== '',
      clientCodeConfigured: clientCode.trim() !== '',
      passwordConfigured: password.trim() !== '',
      totpSecretConfigured: totpSecret.trim() !== '',
    };
    this.logger.log(
      JSON.stringify({
        event: 'angelone.auth.configuration_checked',
        ...diagnostics,
      }),
    );

    if (!this.isConfigured()) {
      throw new AngelOneAuthUnavailableException(
        'Angel One credentials are not fully configured — ANGELONE_API_KEY, ANGELONE_CLIENT_CODE, ANGELONE_PASSWORD, and ANGELONE_TOTP_SECRET are all required.',
      );
    }

    this.logger.log(JSON.stringify({ event: 'angelone.auth.session_started' }));

    let httpStatus: number | undefined;
    try {
      const totp = this.generateTOTP();

      const response = await this.httpClient.request<unknown>({
        method: 'POST',
        url: `${ANGELONE_AUTH_BASE_URL}${ANGELONE_LOGIN_PATH}`,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
          // Derived the same way Angel One's own official smartapi-python
          // SmartConnect client derives them when the caller doesn't supply
          // real values — see angelone-client-network-info.util.ts for the
          // exact fallback behavior this mirrors. Never arbitrary/fake
          // values invented for this codebase.
          'X-ClientLocalIP': getClientLocalIp(),
          'X-ClientPublicIP': getClientPublicIp(),
          'X-MACAddress': getClientMacAddress(),
          'X-PrivateKey': apiKey.trim(),
        },
        body: {
          clientcode: clientCode.trim(),
          password: password.trim(),
          totp,
        },
        timeoutMs: ANGELONE_AUTH_HTTP_TIMEOUT_MS,
      });
      httpStatus = response.status;

      const parsed = this.parseResponse(response.status, response.body);
      this.session = {
        jwtToken: parsed.jwtToken,
        feedToken: parsed.feedToken,
        refreshToken: parsed.refreshToken,
        expiresAt: parsed.expiresAt,
      };
      this.consecutiveFailures = 0;
      this.nextAllowedAttemptAtMs = 0;

      this.logger.log(
        JSON.stringify({
          event: 'angelone.auth.success',
          clientCodeConfigured: diagnostics.clientCodeConfigured,
          apiKeyConfigured: diagnostics.apiKeyConfigured,
          feedReceived: parsed.feedToken !== '',
          expiresAt: parsed.expiresAt.toISOString(),
          expirySource: parsed.expirySource,
        }),
      );

      return this.session;
    } catch (error) {
      this.consecutiveFailures += 1;
      const delay = Math.min(
        AUTH_RETRY_BASE_DELAY_MS * 2 ** (this.consecutiveFailures - 1),
        AUTH_RETRY_MAX_DELAY_MS,
      );
      this.nextAllowedAttemptAtMs = this.clock.now().getTime() + delay;
      this.logger.error(
        JSON.stringify({
          event: 'angelone.auth.login_failed',
          ...diagnostics,
          httpStatus: httpStatus ?? null,
          consecutiveFailures: this.consecutiveFailures,
          nextRetryDelayMs: delay,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          sanitizedErrorMessage: this.sanitizeErrorMessage(
            error instanceof Error ? error.message : 'unknown error',
          ),
        }),
      );
      throw error instanceof AngelOneAuthUnavailableException
        ? error
        : new AngelOneAuthUnavailableException(
            `Angel One TOTP-based login failed: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
    }
  }

  /** Strips anything resembling a JWT/token from an error message before it's logged. */
  private sanitizeErrorMessage(message: string): string {
    return message.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[redacted-jwt]');
  }

  private parseResponse(status: number, body: unknown): ParsedLoginResponse {
    if (status < 200 || status >= 300) {
      throw new AngelOneAuthUnavailableException(
        `Angel One loginByPassword rejected the request (HTTP ${status}).`,
      );
    }
    if (typeof body !== 'object' || body === null) {
      throw new AngelOneAuthUnavailableException(
        'Angel One loginByPassword returned an unexpected response body.',
      );
    }

    const record = body as Record<string, unknown>;
    const data =
      typeof record.data === 'object' && record.data !== null
        ? (record.data as Record<string, unknown>)
        : record;

    const jwtToken = this.firstString(data.jwtToken, record.jwtToken);
    const feedToken = this.firstString(data.feedToken, record.feedToken) ?? '';
    const refreshToken =
      this.firstString(data.refreshToken, record.refreshToken) ?? '';

    if (!jwtToken) {
      const message = this.firstString(record.message, data.message);
      throw new AngelOneAuthUnavailableException(
        `Angel One loginByPassword response did not contain a jwtToken${message ? ` (${message})` : ''}.`,
      );
    }

    const decoded = this.decodeJwtExpiry(jwtToken);
    if (decoded) {
      return {
        jwtToken,
        feedToken,
        refreshToken,
        expiresAt: decoded,
        expirySource: 'jwt_exp_claim',
      };
    }

    // Defensive last resort — the exact JWT claim shape is not verifiable
    // without a live account in this environment.
    return {
      jwtToken,
      feedToken,
      refreshToken,
      expiresAt: new Date(this.clock.now().getTime() + FALLBACK_TOKEN_TTL_MS),
      expirySource: 'fallback',
    };
  }

  /** Decodes a JWT's `exp` claim (seconds since epoch) without verifying the signature — signature verification is Angel One's job, not ours; we only need the expiry for proactive renewal scheduling. */
  private decodeJwtExpiry(jwtToken: string): Date | null {
    const parts = jwtToken.split('.');
    if (parts.length !== 3) {
      return null;
    }
    try {
      const payloadJson = Buffer.from(
        parts[1].replace(/-/g, '+').replace(/_/g, '/'),
        'base64',
      ).toString('utf8');
      const payload = JSON.parse(payloadJson) as Record<string, unknown>;
      const exp = payload.exp;
      if (typeof exp !== 'number' || !Number.isFinite(exp)) {
        return null;
      }
      const date = new Date(exp * 1000);
      return Number.isNaN(date.getTime()) ? null : date;
    } catch {
      return null;
    }
  }

  private firstString(...values: unknown[]): string | null {
    for (const value of values) {
      if (typeof value === 'string' && value.trim() !== '') {
        return value;
      }
    }
    return null;
  }
}
