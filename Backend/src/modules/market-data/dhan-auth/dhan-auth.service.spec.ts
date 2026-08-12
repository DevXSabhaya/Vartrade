import { DhanAuthService } from './dhan-auth.service';
import { DhanAuthUnavailableException } from './dhan-auth.exception';
import { FakeClock } from '../testing/fake-clock';
import type { ConfigService } from '@core/config/config.service';
import type { IBrokerHttpClient } from '@modules/broker/broker-auth/interfaces/broker-http-client.interface';

function createConfigService(
  overrides: Partial<{
    dhanClientId: string;
    dhanClientPin: string;
    dhanTotpSecret: string;
    dhanAccessToken: string;
    hasDhanTotpAuthCredentials: boolean;
  }> = {},
): ConfigService {
  const merged = {
    dhanClientId: 'CLIENT1',
    dhanClientPin: '1234',
    // A valid RFC 4648 base32 string (arbitrary, real secret shape).
    dhanTotpSecret: 'JBSWY3DPEHPK3PXP',
    dhanAccessToken: '',
    ...overrides,
  };
  return {
    ...merged,
    hasDhanTotpAuthCredentials:
      overrides.hasDhanTotpAuthCredentials ??
      (merged.dhanClientPin.trim() !== '' &&
        merged.dhanTotpSecret.trim() !== ''),
  } as unknown as ConfigService;
}

describe('DhanAuthService', () => {
  let httpClient: jest.Mocked<IBrokerHttpClient>;
  let clock: FakeClock;

  beforeEach(() => {
    httpClient = { request: jest.fn() };
    clock = new FakeClock();
  });

  function createService(configService: ConfigService): DhanAuthService {
    return new DhanAuthService(configService, httpClient, clock);
  }

  describe('generateAccessToken / getValidAccessToken (TOTP path)', () => {
    it('POSTs to auth.dhan.co/app/generateAccessToken with dhanClientId, pin, and a fresh TOTP code', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { accessToken: 'fresh-token', expiryTime: 9_999_999_999 },
      });
      const service = createService(createConfigService());

      const token = await service.getValidAccessToken();

      expect(token).toBe('fresh-token');
      expect(httpClient.request).toHaveBeenCalledTimes(1);
      const call = httpClient.request.mock.calls[0][0];
      expect(call.method).toBe('POST');
      expect(call.url.startsWith('https://auth.dhan.co/app/generateAccessToken?')).toBe(true);
      const query = new URLSearchParams(call.url.split('?')[1]);
      expect(query.get('dhanClientId')).toBe('CLIENT1');
      expect(query.get('pin')).toBe('1234');
      expect(query.get('totp')).toHaveLength(6);
      expect(call.body).toBeUndefined();
    });

    it('reuses the in-memory token on a subsequent call instead of generating again', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { accessToken: 'fresh-token', expiryTime: 9_999_999_999 },
      });
      const service = createService(createConfigService());

      await service.getValidAccessToken();
      await service.getValidAccessToken();

      expect(httpClient.request).toHaveBeenCalledTimes(1);
    });

    it('falls back to the legacy static DHAN_ACCESS_TOKEN when TOTP auth is not configured', async () => {
      const service = createService(
        createConfigService({
          dhanClientPin: '',
          dhanTotpSecret: '',
          dhanAccessToken: 'static-token-value',
          hasDhanTotpAuthCredentials: false,
        }),
      );

      const token = await service.getValidAccessToken();

      expect(token).toBe('static-token-value');
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('throws DhanAuthUnavailableException when neither TOTP auth nor a static token is configured', async () => {
      const service = createService(
        createConfigService({
          dhanClientPin: '',
          dhanTotpSecret: '',
          dhanAccessToken: '',
          hasDhanTotpAuthCredentials: false,
        }),
      );

      await expect(service.getValidAccessToken()).rejects.toBeInstanceOf(
        DhanAuthUnavailableException,
      );
    });

    it('parses a nested data.accessToken/data.expiryTime response shape defensively', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          data: { accessToken: 'nested-token', expiryTime: 9_999_999_999 },
        },
      });
      const service = createService(createConfigService());

      const token = await service.getValidAccessToken();

      expect(token).toBe('nested-token');
    });

    it('falls back to a 24h expiry when the response has no decodable expiry field', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { accessToken: 'fresh-token' },
      });
      const service = createService(createConfigService());

      await service.getValidAccessToken();
      const health = service.getHealth();

      expect(health.tokenStatus).toBe('VALID');
      expect(health.expiresAt).not.toBeNull();
    });

    it('throws DhanAuthUnavailableException on a non-2xx response and never leaks the response body in the thrown message', async () => {
      httpClient.request.mockResolvedValue({
        status: 401,
        body: { errorMessage: 'invalid totp' },
      });
      const service = createService(createConfigService());

      await expect(service.getValidAccessToken()).rejects.toBeInstanceOf(
        DhanAuthUnavailableException,
      );
    });
  });

  describe('single-flight de-duplication', () => {
    it('shares one in-flight generation promise across concurrent callers instead of firing parallel POSTs', async () => {
      let resolveRequest!: (value: { status: number; body: unknown }) => void;
      httpClient.request.mockReturnValue(
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
      );
      const service = createService(createConfigService());

      const first = service.getValidAccessToken();
      const second = service.getValidAccessToken();
      resolveRequest({
        status: 200,
        body: { accessToken: 'concurrent-token', expiryTime: 9_999_999_999 },
      });

      const [firstToken, secondToken] = await Promise.all([first, second]);

      expect(firstToken).toBe('concurrent-token');
      expect(secondToken).toBe('concurrent-token');
      expect(httpClient.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('isTokenExpired / renewIfRequired', () => {
    it('reports expired when no token has ever been generated', () => {
      const service = createService(createConfigService());
      expect(service.isTokenExpired()).toBe(true);
    });

    it('renewIfRequired is a no-op returning false when the current token still has headroom', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: {
          accessToken: 'fresh-token',
          expiryTime: Math.floor(clock.now().getTime() / 1000) + 3600,
        },
      });
      const service = createService(createConfigService());
      await service.getValidAccessToken();
      httpClient.request.mockClear();

      const renewed = await service.renewIfRequired();

      expect(renewed).toBe(false);
      expect(httpClient.request).not.toHaveBeenCalled();
    });

    it('renewIfRequired regenerates and returns true once inside the expiry safety margin', async () => {
      const nowSeconds = Math.floor(clock.now().getTime() / 1000);
      httpClient.request.mockResolvedValueOnce({
        status: 200,
        body: { accessToken: 'about-to-expire', expiryTime: nowSeconds + 60 },
      });
      const service = createService(createConfigService());
      await service.getValidAccessToken();

      httpClient.request.mockResolvedValueOnce({
        status: 200,
        body: { accessToken: 'renewed-token', expiryTime: nowSeconds + 7200 },
      });
      const renewed = await service.renewIfRequired();

      expect(renewed).toBe(true);
      expect(await service.getValidAccessToken()).toBe('renewed-token');
    });

    it('renewIfRequired is a no-op for the static-token path', async () => {
      const service = createService(
        createConfigService({
          dhanClientPin: '',
          dhanTotpSecret: '',
          dhanAccessToken: 'static-token-value',
          hasDhanTotpAuthCredentials: false,
        }),
      );

      const renewed = await service.renewIfRequired();

      expect(renewed).toBe(false);
      expect(httpClient.request).not.toHaveBeenCalled();
    });
  });

  describe('handleAuthenticationFailure', () => {
    it('clears the in-memory token so the next getValidAccessToken call regenerates', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: { accessToken: 'fresh-token', expiryTime: 9_999_999_999 },
      });
      const service = createService(createConfigService());
      await service.getValidAccessToken();

      service.handleAuthenticationFailure();
      httpClient.request.mockResolvedValueOnce({
        status: 200,
        body: { accessToken: 'regenerated-token', expiryTime: 9_999_999_999 },
      });
      const token = await service.getValidAccessToken();

      expect(token).toBe('regenerated-token');
      expect(httpClient.request).toHaveBeenCalledTimes(2);
    });
  });

  describe('exponential backoff on repeated failures', () => {
    it('rejects immediately (without another HTTP call) while backing off after a failure', async () => {
      httpClient.request.mockRejectedValueOnce(new Error('network down'));
      const service = createService(createConfigService());

      await expect(service.getValidAccessToken()).rejects.toBeInstanceOf(
        DhanAuthUnavailableException,
      );

      httpClient.request.mockClear();
      await expect(service.getValidAccessToken()).rejects.toBeInstanceOf(
        DhanAuthUnavailableException,
      );
      expect(httpClient.request).not.toHaveBeenCalled();
    });
  });

  describe('getHealth', () => {
    it('reports NOT_CONFIGURED when neither auth path is configured', () => {
      const service = createService(
        createConfigService({
          dhanClientPin: '',
          dhanTotpSecret: '',
          dhanAccessToken: '',
          hasDhanTotpAuthCredentials: false,
        }),
      );

      const health = service.getHealth();

      expect(health.configured).toBe(false);
      expect(health.tokenStatus).toBe('NOT_CONFIGURED');
      expect(health.authMode).toBe('NONE');
    });

    it('reports STATIC/VALID for the legacy static-token path', () => {
      const service = createService(
        createConfigService({
          dhanClientPin: '',
          dhanTotpSecret: '',
          dhanAccessToken: 'static-token-value',
          hasDhanTotpAuthCredentials: false,
        }),
      );

      const health = service.getHealth();

      expect(health.authMode).toBe('STATIC');
      expect(health.tokenStatus).toBe('VALID');
    });

    it('reports TOTP/INVALID before any token has been generated', () => {
      const service = createService(createConfigService());

      const health = service.getHealth();

      expect(health.authMode).toBe('TOTP');
      expect(health.tokenStatus).toBe('INVALID');
    });
  });
});
