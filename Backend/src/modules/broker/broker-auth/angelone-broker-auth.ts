import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { generateTotp } from './totp/totp.generator';
import {
  getClientLocalIp,
  getClientMacAddress,
  getClientPublicIp,
} from '@modules/market-data/angelone-auth/angelone-client-network-info.util';
import { BROKER_HTTP_CLIENT } from './broker-auth.constants';
import type { IBrokerHttpClient } from './interfaces/broker-http-client.interface';
import type { IBrokerAuth } from './interfaces/broker-auth.interface';
import { BrokerSession } from './entities/broker-session.entity';
import { BrokerToken } from './value-objects/broker-token.vo';
import { decodeJwtExpiry } from './utils/jwt.util';
import { InvalidCredentialsException } from './exceptions/invalid-credentials.exception';
import { InvalidTotpException } from './exceptions/invalid-totp.exception';
import { BrokerNetworkException } from './exceptions/broker-network.exception';
import { BrokerTimeoutException } from './exceptions/broker-timeout.exception';

/**
 * Angel One SmartAPI's official login endpoint, verified against Angel
 * One's own official `smartapi-python` reference client and public
 * SmartAPI documentation/forum content (not from memory) — same endpoint
 * `AngelOneAuthService` (market-data module) uses; deliberately not shared
 * with it (see class docstring below) even though the URL is identical.
 */
const ANGELONE_AUTH_BASE_URL = 'https://apiconnect.angelone.in';
const ANGELONE_LOGIN_PATH = '/rest/auth/angelbroking/user/v1/loginByPassword';
const ANGELONE_LOGOUT_PATH = '/rest/secure/angelbroking/user/v1/logout';

/** Used only when the JWT carries no decodable `exp` claim. */
const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

interface AngelOneLoginResponseBody {
  status?: boolean;
  message?: string;
  data?: {
    jwtToken?: string;
    refreshToken?: string;
    feedToken?: string;
  };
}

/**
 * Angel One's account/order-execution auth. There is no static-token
 * concept to fall back to — every session is established via a fresh
 * TOTP-based `loginByPassword` call, so `login()` always performs a real
 * login rather than merely validating a configured token.
 *
 * Deliberately independent of `AngelOneAuthService` (the market-data
 * module's own TOTP login, used only for the WebSocket feed) even though
 * both hit the same endpoint with the same credentials — mirrors this
 * codebase's existing architectural separation between market-data auth
 * and account/order auth (see `MarketDataCredentialProvider`'s docstring:
 * "no dependency on any broker session or per-user broker account"). A
 * market-data outage/re-auth must never affect order execution's session,
 * and vice versa.
 *
 * `refresh()` re-logs-in from scratch (a fresh TOTP) rather than calling an
 * unverified token-refresh endpoint — Angel One's `generateTokens` refresh
 * endpoint exists but its exact contract was not verified in this
 * environment (no live account), and re-login is always guaranteed correct
 * since it's the same call `login()` itself uses.
 */
@Injectable()
export class AngelOneBrokerAuth implements IBrokerAuth {
  constructor(
    private readonly configService: ConfigService,
    @Inject(BROKER_HTTP_CLIENT) private readonly httpClient: IBrokerHttpClient,
  ) {}

  async login(
    overrideAccessToken?: string,
    overrideClientId?: string,
  ): Promise<BrokerSession> {
    const clientCode =
      overrideClientId ?? this.configService.angelOneClientCode;
    const password = this.configService.angelOnePassword;
    const apiKey = this.configService.angelOneApiKey;
    const totpSecret = this.configService.angelOneTotpSecret;

    if (!clientCode || !password || !apiKey || !totpSecret) {
      throw new InvalidCredentialsException(
        'Angel One credentials are not fully configured — ANGELONE_CLIENT_CODE, ANGELONE_PASSWORD, ANGELONE_API_KEY, and ANGELONE_TOTP_SECRET are all required.',
      );
    }

    let totp: string;
    try {
      totp = generateTotp(totpSecret);
    } catch {
      throw new InvalidTotpException(
        'Failed to generate a TOTP code from the configured ANGELONE_TOTP_SECRET.',
      );
    }

    const response = await this.safeRequest(() =>
      this.httpClient.request<AngelOneLoginResponseBody>({
        method: 'POST',
        url: `${ANGELONE_AUTH_BASE_URL}${ANGELONE_LOGIN_PATH}`,
        headers: this.buildAuthHeaders(apiKey),
        body: { clientcode: clientCode, password, totp },
      }),
    );

    return this.toSession(clientCode, response.status, response.body);
  }

  async refresh(session: BrokerSession): Promise<BrokerSession> {
    // See class docstring: re-login from scratch with a fresh TOTP rather
    // than an unverified refresh-token endpoint.
    return this.login(undefined, session.clientCode);
  }

  async logout(session: BrokerSession): Promise<void> {
    await this.safeRequest(() =>
      this.httpClient.request<unknown>({
        method: 'POST',
        url: `${ANGELONE_AUTH_BASE_URL}${ANGELONE_LOGOUT_PATH}`,
        headers: {
          ...this.buildAuthHeaders(this.configService.angelOneApiKey),
          Authorization: `Bearer ${session.token.getAccessToken()}`,
        },
        body: { clientcode: session.clientCode },
      }),
    ).catch(() => undefined); // Angel One has no meaningful client-side recovery for a failed logout call — the session is forgotten locally either way (BrokerSessionManager).
  }

  validateSession(session: BrokerSession): boolean {
    return !session.isExpired();
  }

  private buildAuthHeaders(apiKey: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': getClientLocalIp(),
      'X-ClientPublicIP': getClientPublicIp(),
      'X-MACAddress': getClientMacAddress(),
      'X-PrivateKey': apiKey,
    };
  }

  private async safeRequest<T>(
    fn: () => Promise<{ status: number; body: T }>,
  ): Promise<{ status: number; body: T }> {
    try {
      return await fn();
    } catch (error) {
      const name = this.getErrorName(error);
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new BrokerTimeoutException('Angel One request timed out');
      }
      const message =
        error instanceof Error ? error.message : 'Angel One request failed';
      throw new BrokerNetworkException(`Angel One request failed: ${message}`);
    }
  }

  private getErrorName(error: unknown): string | undefined {
    if (typeof error === 'object' && error !== null && 'name' in error) {
      return String(error.name);
    }
    return undefined;
  }

  private toSession(
    clientCode: string,
    status: number,
    body: AngelOneLoginResponseBody,
  ): BrokerSession {
    if (status < 200 || status >= 300 || !body.status || !body.data?.jwtToken) {
      throw new InvalidCredentialsException(
        body.message || `Angel One rejected the login request (HTTP ${status})`,
      );
    }

    const jwtToken = body.data.jwtToken;
    const issuedAt = new Date();
    const expiresAt =
      decodeJwtExpiry(jwtToken) ??
      new Date(issuedAt.getTime() + DEFAULT_SESSION_TTL_MS);

    return new BrokerSession(
      clientCode,
      new BrokerToken(jwtToken),
      issuedAt,
      expiresAt,
    );
  }
}
