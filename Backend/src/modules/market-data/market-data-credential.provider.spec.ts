import type { ConfigService } from '@core/config/config.service';
import { MarketDataCredentialProvider } from './market-data-credential.provider';
import { MarketDataCredentialsMissingException } from './exceptions/market-data-credentials-missing.exception';

function buildConfigService(
  overrides: Partial<
    Pick<
      ConfigService,
      'dhanClientId' | 'dhanAccessToken' | 'hasDhanCredentials'
    >
  > = {},
): ConfigService {
  return {
    dhanClientId: '',
    dhanAccessToken: '',
    hasDhanCredentials: false,
    ...overrides,
  } as unknown as ConfigService;
}

describe('MarketDataCredentialProvider', () => {
  describe('getCredentials', () => {
    it('throws MarketDataCredentialsMissingException when no credentials are configured', async () => {
      const provider = new MarketDataCredentialProvider(buildConfigService());

      await expect(provider.getCredentials()).rejects.toThrow(
        MarketDataCredentialsMissingException,
      );
    });

    it('returns the configured clientId/accessToken when present', async () => {
      const provider = new MarketDataCredentialProvider(
        buildConfigService({
          dhanClientId: '1000000132',
          dhanAccessToken: 'real-token-value',
          hasDhanCredentials: true,
        }),
      );

      await expect(provider.getCredentials()).resolves.toEqual({
        clientId: '1000000132',
        accessToken: 'real-token-value',
      });
    });
  });

  describe('getDiagnostics', () => {
    it('reports everything unconfigured when nothing is set — never throws, unlike getCredentials()', () => {
      const provider = new MarketDataCredentialProvider(buildConfigService());

      expect(provider.getDiagnostics()).toEqual({
        clientIdConfigured: false,
        tokenConfigured: false,
        tokenLength: 0,
        tokenPrefix: null,
        tokenSuffix: null,
      });
    });

    it('reports tokenConfigured: false for a whitespace-only token, not just an empty one', () => {
      const provider = new MarketDataCredentialProvider(
        buildConfigService({ dhanAccessToken: '   ' }),
      );

      expect(provider.getDiagnostics().tokenConfigured).toBe(false);
    });

    it('reports length/prefix/suffix for a configured token without ever exposing the middle of it', () => {
      const provider = new MarketDataCredentialProvider(
        buildConfigService({
          dhanClientId: '1000000132',
          dhanAccessToken: 'abcd1234567890wxyz',
        }),
      );

      const diagnostics = provider.getDiagnostics();
      expect(diagnostics).toEqual({
        clientIdConfigured: true,
        tokenConfigured: true,
        tokenLength: 18,
        tokenPrefix: 'abcd',
        tokenSuffix: 'wxyz',
      });
    });
  });
});
