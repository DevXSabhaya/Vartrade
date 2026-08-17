import { AngelOneAuthService } from './angelone-auth.service';
import { AngelOneAuthUnavailableException } from './angelone-auth.exception';
import { FakeClock } from '../testing/fake-clock';
import type { ConfigService } from '@core/config/config.service';
import type { IBrokerHttpClient } from '@modules/broker/broker-auth/interfaces/broker-http-client.interface';

/** Builds an unsigned-but-well-formed JWT with the given `exp` claim (seconds since epoch) — signature verification is never our job, only decoding `exp`. */
function fakeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256' })).toString(
    'base64url',
  );
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString(
    'base64url',
  );
  return `${header}.${payload}.fakesignature`;
}

function createConfigService(
  overrides: Partial<{
    angelOneApiKey: string;
    angelOneClientCode: string;
    angelOnePassword: string;
    angelOneTotpSecret: string;
    hasAngelOneCredentials: boolean;
  }> = {},
): ConfigService {
  const merged = {
    angelOneApiKey: 'API_KEY_1',
    angelOneClientCode: 'CLIENT1',
    angelOnePassword: 'pass1234',
    // A valid RFC 4648 base32 string (arbitrary, real secret shape).
    angelOneTotpSecret: 'JBSWY3DPEHPK3PXP',
    ...overrides,
  };
  return {
    ...merged,
    hasAngelOneCredentials:
      overrides.hasAngelOneCredentials ??
      (merged.angelOneApiKey.trim() !== '' &&
        merged.angelOneClientCode.trim() !== '' &&
        merged.angelOnePassword.trim() !== '' &&
        merged.angelOneTotpSecret.trim() !== ''),
  } as unknown as ConfigService;
}

describe('AngelOneAuthService', () => {
  let httpClient: jest.Mocked<IBrokerHttpClient>;
  let clock: FakeClock;

  beforeEach(() => {
    httpClient = { request: jest.fn() };
    clock = new FakeClock();
  });

  function createService(configService: ConfigService): AngelOneAuthService {
    return new AngelOneAuthService(configService, httpClient, clock);
  }

  describe('getSession (TOTP login)', () => {
    it('POSTs to the loginByPassword endpoint with clientcode, password, and a fresh TOTP code, and required headers', async () => {
      const expSeconds = Math.floor(clock.now().getTime() / 1000) + 3600;
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(expSeconds),
            feedToken: 'feed-token-value',
            refreshToken: 'refresh-token-value',
          },
        },
      });
      const service = createService(createConfigService());

      const session = await service.getSession();

      expect(session.feedToken).toBe('feed-token-value');
      expect(httpClient.request).toHaveBeenCalledTimes(1);
      const call = httpClient.request.mock.calls[0][0];
      expect(call.method).toBe('POST');
      expect(call.url).toBe(
        'https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword',
      );
      expect(call.headers['X-PrivateKey']).toBe('API_KEY_1');
      expect(call.headers['X-UserType']).toBe('USER');
      expect(call.headers['X-SourceID']).toBe('WEB');
      const body = call.body as Record<string, unknown>;
      expect(body.clientcode).toBe('CLIENT1');
      expect(body.password).toBe('pass1234');
      expect(body.totp).toHaveLength(6);
    });

    it('reuses the in-memory session on a subsequent call instead of logging in again', async () => {
      const expSeconds = Math.floor(clock.now().getTime() / 1000) + 3600;
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(expSeconds),
            feedToken: 'ft',
            refreshToken: 'rt',
          },
        },
      });
      const service = createService(createConfigService());

      await service.getSession();
      await service.getSession();

      expect(httpClient.request).toHaveBeenCalledTimes(1);
    });

    it('logs in again once the session is inside the expiry safety margin, rather than reusing a nearly-expired session', async () => {
      const almostExpiredSeconds =
        Math.floor(clock.now().getTime() / 1000) + 60; // well inside TOKEN_EXPIRY_SAFETY_MARGIN_MS
      httpClient.request.mockResolvedValueOnce({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(almostExpiredSeconds),
            feedToken: 'ft1',
            refreshToken: 'rt',
          },
        },
      });
      const service = createService(createConfigService());
      await service.getSession();
      expect(service.isSessionExpired()).toBe(true);

      const freshSeconds = Math.floor(clock.now().getTime() / 1000) + 3600;
      httpClient.request.mockResolvedValueOnce({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(freshSeconds),
            feedToken: 'ft2',
            refreshToken: 'rt',
          },
        },
      });
      const session = await service.getSession();

      expect(session.feedToken).toBe('ft2');
      expect(httpClient.request).toHaveBeenCalledTimes(2);
      expect(service.isSessionExpired()).toBe(false);
    });

    it('throws AngelOneAuthUnavailableException when credentials are not fully configured', async () => {
      const service = createService(
        createConfigService({
          angelOneTotpSecret: '',
          hasAngelOneCredentials: false,
        }),
      );

      await expect(service.getSession()).rejects.toBeInstanceOf(
        AngelOneAuthUnavailableException,
      );
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('throws AngelOneAuthUnavailableException when the response has no jwtToken', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { data: { message: 'Invalid TOTP' } },
      });
      const service = createService(createConfigService());

      await expect(service.getSession()).rejects.toBeInstanceOf(
        AngelOneAuthUnavailableException,
      );
    });

    it('throws AngelOneAuthUnavailableException on a non-2xx response', async () => {
      httpClient.request.mockResolvedValue({
        status: 401,
        body: { message: 'invalid credentials' },
      });
      const service = createService(createConfigService());

      await expect(service.getSession()).rejects.toBeInstanceOf(
        AngelOneAuthUnavailableException,
      );
    });

    it('falls back to a fixed TTL expiry when the JWT has no decodable exp claim', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          data: {
            jwtToken: 'not-a-real-jwt',
            feedToken: 'ft',
            refreshToken: 'rt',
          },
        },
      });
      const service = createService(createConfigService());

      const session = await service.getSession();

      expect(session.expiresAt.getTime()).toBeGreaterThan(
        clock.now().getTime(),
      );
    });
  });

  describe('single-flight de-duplication', () => {
    it('shares one in-flight login promise across concurrent callers instead of firing parallel POSTs', async () => {
      let resolveRequest!: (value: { status: number; body: unknown }) => void;
      httpClient.request.mockReturnValue(
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
      );
      const service = createService(createConfigService());

      const first = service.getSession();
      const second = service.getSession();
      const expSeconds = Math.floor(clock.now().getTime() / 1000) + 3600;
      resolveRequest({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(expSeconds),
            feedToken: 'concurrent-feed-token',
            refreshToken: 'rt',
          },
        },
      });

      const [firstSession, secondSession] = await Promise.all([first, second]);

      expect(firstSession.feedToken).toBe('concurrent-feed-token');
      expect(secondSession.feedToken).toBe('concurrent-feed-token');
      expect(httpClient.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('handleAuthenticationFailure', () => {
    it('clears the in-memory session so the next getSession call logs in again', async () => {
      const expSeconds = Math.floor(clock.now().getTime() / 1000) + 3600;
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(expSeconds),
            feedToken: 'ft1',
            refreshToken: 'rt',
          },
        },
      });
      const service = createService(createConfigService());
      await service.getSession();

      service.handleAuthenticationFailure();
      httpClient.request.mockResolvedValueOnce({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(expSeconds),
            feedToken: 'ft2',
            refreshToken: 'rt',
          },
        },
      });
      const session = await service.getSession();

      expect(session.feedToken).toBe('ft2');
      expect(httpClient.request).toHaveBeenCalledTimes(2);
    });
  });

  describe('exponential backoff on repeated failures', () => {
    it('rejects immediately (without another HTTP call) while backing off after a failure', async () => {
      httpClient.request.mockRejectedValueOnce(new Error('network down'));
      const service = createService(createConfigService());

      await expect(service.getSession()).rejects.toBeInstanceOf(
        AngelOneAuthUnavailableException,
      );

      httpClient.request.mockClear();
      await expect(service.getSession()).rejects.toBeInstanceOf(
        AngelOneAuthUnavailableException,
      );
      expect(httpClient.request).not.toHaveBeenCalled();
    });
  });

  describe('getHealth', () => {
    it('reports NOT_CONFIGURED when credentials are missing', () => {
      const service = createService(
        createConfigService({
          angelOneTotpSecret: '',
          hasAngelOneCredentials: false,
        }),
      );

      const health = service.getHealth();

      expect(health.configured).toBe(false);
      expect(health.sessionStatus).toBe('NOT_CONFIGURED');
      expect(health.feedReceived).toBe(false);
    });

    it('reports INVALID before any session has been established', () => {
      const service = createService(createConfigService());

      const health = service.getHealth();

      expect(health.configured).toBe(true);
      expect(health.sessionStatus).toBe('INVALID');
    });

    it('reports VALID and feedReceived after a successful login, and never exposes the JWT/feed token values', async () => {
      const expSeconds = Math.floor(clock.now().getTime() / 1000) + 3600;
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          data: {
            jwtToken: fakeJwt(expSeconds),
            feedToken: 'ft',
            refreshToken: 'rt',
          },
        },
      });
      const service = createService(createConfigService());
      await service.getSession();

      const health = service.getHealth();

      expect(health.sessionStatus).toBe('VALID');
      expect(health.feedReceived).toBe(true);
      expect(JSON.stringify(health)).not.toContain('ft');
    });
  });
});
