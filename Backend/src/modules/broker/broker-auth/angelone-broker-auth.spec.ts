import { AngelOneBrokerAuth } from './angelone-broker-auth';
import { BrokerSession } from './entities/broker-session.entity';
import { BrokerToken } from './value-objects/broker-token.vo';
import type { ConfigService } from '@core/config/config.service';
import type { IBrokerHttpClient } from './interfaces/broker-http-client.interface';
import { InvalidCredentialsException } from './exceptions/invalid-credentials.exception';
import { BrokerNetworkException } from './exceptions/broker-network.exception';
import { BrokerTimeoutException } from './exceptions/broker-timeout.exception';

function createJwtWithExpiry(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString(
    'base64url',
  );
  return `${header}.${payload}.signature`;
}

function createConfigService(
  overrides: Partial<{
    angelOneApiKey: string;
    angelOneClientCode: string;
    angelOnePassword: string;
    angelOneTotpSecret: string;
  }> = {},
): ConfigService {
  return {
    angelOneApiKey: 'API_KEY_1',
    angelOneClientCode: 'CLIENT1',
    angelOnePassword: 'pass1234',
    angelOneTotpSecret: 'JBSWY3DPEHPK3PXP',
    ...overrides,
  } as unknown as ConfigService;
}

describe('AngelOneBrokerAuth', () => {
  let httpClient: jest.Mocked<IBrokerHttpClient>;
  let configService: ConfigService;
  let auth: AngelOneBrokerAuth;

  beforeEach(() => {
    httpClient = { request: jest.fn() };
    configService = createConfigService();
    auth = new AngelOneBrokerAuth(configService, httpClient);
  });

  describe('login', () => {
    it('returns a BrokerSession derived from the exp claim of the returned jwtToken', async () => {
      const futureExp = Math.floor(Date.now() / 1000) + 3600;
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          status: true,
          data: {
            jwtToken: createJwtWithExpiry(futureExp),
            feedToken: 'ft',
            refreshToken: 'rt',
          },
        },
      });

      const session = await auth.login();

      expect(session.clientCode).toBe('CLIENT1');
      expect(session.expiresAt.getTime()).toBe(futureExp * 1000);
    });

    it('POSTs to loginByPassword with clientcode/password/totp and the required headers', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          status: true,
          data: { jwtToken: createJwtWithExpiry(9_999_999_999) },
        },
      });

      await auth.login();

      expect(httpClient.request).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          url: 'https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword',
          headers: expect.objectContaining({
            'X-PrivateKey': 'API_KEY_1',
            'X-UserType': 'USER',
            'X-SourceID': 'WEB',
          }),
          body: expect.objectContaining({
            clientcode: 'CLIENT1',
            password: 'pass1234',
          }),
        }),
      );
      const call = httpClient.request.mock.calls[0][0];
      const body = call.body as Record<string, unknown>;
      expect(body.totp).toHaveLength(6);
    });

    it('throws InvalidCredentialsException when Angel One rejects the login', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { status: false, message: 'Invalid TOTP' },
      });

      await expect(auth.login()).rejects.toThrow(InvalidCredentialsException);
    });

    it('throws InvalidCredentialsException on a non-2xx response', async () => {
      httpClient.request.mockResolvedValue({
        status: 401,
        body: { status: false, message: 'Invalid credentials' },
      });

      await expect(auth.login()).rejects.toThrow(InvalidCredentialsException);
    });

    it('throws InvalidCredentialsException when credentials are not fully configured', async () => {
      auth = new AngelOneBrokerAuth(
        createConfigService({ angelOneTotpSecret: '' }),
        httpClient,
      );

      await expect(auth.login()).rejects.toThrow(InvalidCredentialsException);
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('throws BrokerTimeoutException when the request times out', async () => {
      const timeoutError = new Error('The operation was aborted');
      timeoutError.name = 'TimeoutError';
      httpClient.request.mockRejectedValue(timeoutError);

      await expect(auth.login()).rejects.toThrow(BrokerTimeoutException);
    });

    it('throws BrokerNetworkException on any other transport failure', async () => {
      httpClient.request.mockRejectedValue(new TypeError('fetch failed'));

      await expect(auth.login()).rejects.toThrow(BrokerNetworkException);
    });

    it('falls back to a default TTL when the jwtToken has no decodable exp claim', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { status: true, data: { jwtToken: 'not-a-real-jwt' } },
      });

      const before = Date.now();
      const session = await auth.login();

      expect(session.expiresAt.getTime()).toBeGreaterThan(before);
    });

    it('uses the override clientId for the resulting session instead of the env-configured one', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          status: true,
          data: { jwtToken: createJwtWithExpiry(9_999_999_999) },
        },
      });

      const session = await auth.login(undefined, 'USER-OWNED-ID');

      expect(session.clientCode).toBe('USER-OWNED-ID');
    });
  });

  describe('refresh', () => {
    function existingSession(): BrokerSession {
      return new BrokerSession(
        'CLIENT1',
        new BrokerToken('old-jwt-token'),
        new Date(),
        new Date(Date.now() - 1),
      );
    }

    it('re-logs-in from scratch with a fresh TOTP, preserving the session clientCode', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          status: true,
          data: { jwtToken: createJwtWithExpiry(9_999_999_999) },
        },
      });

      const refreshed = await auth.refresh(existingSession());

      expect(refreshed.clientCode).toBe('CLIENT1');
      expect(httpClient.request).toHaveBeenCalledTimes(1);
      const call = httpClient.request.mock.calls[0][0];
      expect(call.url).toContain('loginByPassword');
    });
  });

  describe('logout', () => {
    it('POSTs to the logout endpoint with the session token, and never throws even if the call fails', async () => {
      httpClient.request.mockRejectedValue(new TypeError('fetch failed'));
      const session = new BrokerSession(
        'CLIENT1',
        new BrokerToken('jwt-token'),
        new Date(),
        new Date(),
      );

      await expect(auth.logout(session)).resolves.toBeUndefined();
    });

    it('sends the session JWT as a Bearer token on logout', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { status: true },
      });
      const session = new BrokerSession(
        'CLIENT1',
        new BrokerToken('jwt-token'),
        new Date(),
        new Date(),
      );

      await auth.logout(session);

      expect(httpClient.request).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer jwt-token',
          }),
        }),
      );
    });
  });

  describe('validateSession', () => {
    it('returns true for a session that has not expired', () => {
      const session = new BrokerSession(
        'CLIENT1',
        new BrokerToken('jwt-token'),
        new Date(),
        new Date(Date.now() + 60_000),
      );
      expect(auth.validateSession(session)).toBe(true);
    });

    it('returns false for an expired session', () => {
      const session = new BrokerSession(
        'CLIENT1',
        new BrokerToken('jwt-token'),
        new Date(),
        new Date(Date.now() - 1),
      );
      expect(auth.validateSession(session)).toBe(false);
    });
  });
});
