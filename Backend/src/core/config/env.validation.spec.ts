import { validateEnv } from './env.validation';

function baseConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    MONGODB_URI: 'mongodb://localhost:27017/test',
    TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
    JWT_SECRET: 'jwt-secret',
    ...overrides,
  };
}

/** A minimal, valid Gmail API (OAuth2) config. */
function googleConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return baseConfig({
    EMAIL_PROVIDER: 'GOOGLE',
    GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'client-secret-value',
    GOOGLE_REFRESH_TOKEN: 'refresh-token-value',
    GOOGLE_REDIRECT_URI: 'https://developers.google.com/oauthplayground',
    EMAIL_FROM: 'vertrade19@gmail.com',
    EMAIL_FROM_NAME: 'Vertrade',
    ...overrides,
  });
}

/** A minimal, valid Angel One SmartAPI credential set. */
function angelOneConfig(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    ANGELONE_API_KEY: 'real-api-key',
    ANGELONE_CLIENT_CODE: 'real-client-code',
    ANGELONE_PASSWORD: 'real-password',
    ANGELONE_TOTP_SECRET: 'real-totp-secret',
    ...overrides,
  };
}

describe('validateEnv', () => {
  it('boots successfully in PAPER mode with no Angel One credentials set', () => {
    const env = validateEnv(baseConfig({ TRADING_MODE: 'PAPER' }));
    expect(env.TRADING_MODE).toBe('PAPER');
    expect(env.ANGELONE_API_KEY).toBe('');
  });

  it('defaults to PAPER mode when TRADING_MODE is unset', () => {
    const env = validateEnv(baseConfig());
    expect(env.TRADING_MODE).toBe('PAPER');
  });

  it('fails to boot in LIVE mode without Angel One credentials', () => {
    expect(() => validateEnv(baseConfig({ TRADING_MODE: 'LIVE' }))).toThrow(
      /Missing required environment variable: ANGELONE_API_KEY/,
    );
  });

  it('boots successfully in LIVE mode when all Angel One credentials are set', () => {
    const env = validateEnv(
      baseConfig({ TRADING_MODE: 'LIVE', ...angelOneConfig() }),
    );
    expect(env.TRADING_MODE).toBe('LIVE');
  });

  it('defaults INSTRUMENT_MASTER_PROVIDER to MOCK', () => {
    const env = validateEnv(baseConfig());
    expect(env.INSTRUMENT_MASTER_PROVIDER).toBe('MOCK');
  });

  it('rejects an invalid INSTRUMENT_MASTER_PROVIDER value', () => {
    expect(() =>
      validateEnv(baseConfig({ INSTRUMENT_MASTER_PROVIDER: 'NOT_REAL' })),
    ).toThrow(/INSTRUMENT_MASTER_PROVIDER must be either MOCK or ANGELONE/);
  });

  it('defaults MARKET_DATA_PROVIDER and INSTRUMENT_MASTER_PROVIDER to ANGELONE in production, regardless of trading mode — Market Data is independent of Trading Mode, so a flat MOCK default would let a production Paper deployment silently chart off synthetic data', () => {
    const env = validateEnv(
      googleConfig({
        NODE_ENV: 'production',
        TRADING_MODE: 'PAPER',
        JWT_SECRET: 'k7Rp2mQ9vLx4Nz8Wc3Ft6Bj1Ys5Hd0Ae7Ug4Io2Pk9M',
        TOKEN_ENCRYPTION_KEY: 'a9Kd3Fh7Jm1Lp5Qs8Tv2Wy6Za0Bc4Ef8Gi1Kn5Or9Uq',
        MONGODB_URI: 'mongodb+srv://prod-cluster.example.com/trading-app',
        FRONTEND_URL: 'https://app.example.com',
        ...angelOneConfig(),
      }),
    );
    expect(env.MARKET_DATA_PROVIDER).toBe('ANGELONE');
    expect(env.INSTRUMENT_MASTER_PROVIDER).toBe('ANGELONE');
  });

  it('still honors an explicit MOCK override in production (e.g. a rehearsal deployment)', () => {
    const env = validateEnv(
      googleConfig({
        NODE_ENV: 'production',
        TRADING_MODE: 'PAPER',
        JWT_SECRET: 'k7Rp2mQ9vLx4Nz8Wc3Ft6Bj1Ys5Hd0Ae7Ug4Io2Pk9M',
        TOKEN_ENCRYPTION_KEY: 'a9Kd3Fh7Jm1Lp5Qs8Tv2Wy6Za0Bc4Ef8Gi1Kn5Or9Uq',
        MONGODB_URI: 'mongodb+srv://prod-cluster.example.com/trading-app',
        FRONTEND_URL: 'https://app.example.com',
        MARKET_DATA_PROVIDER: 'MOCK',
        INSTRUMENT_MASTER_PROVIDER: 'MOCK',
      }),
    );
    expect(env.MARKET_DATA_PROVIDER).toBe('MOCK');
    expect(env.INSTRUMENT_MASTER_PROVIDER).toBe('MOCK');
  });

  it('requires Angel One credentials outside LIVE mode when MARKET_DATA_PROVIDER=ANGELONE is explicitly set', () => {
    expect(() =>
      validateEnv(
        baseConfig({ TRADING_MODE: 'PAPER', MARKET_DATA_PROVIDER: 'ANGELONE' }),
      ),
    ).toThrow(/Missing required environment variable: ANGELONE_API_KEY/);
  });

  it('defaults EMAIL_PROVIDER to DEVELOPMENT and requires no Google credentials outside production', () => {
    const env = validateEnv(baseConfig());
    expect(env.EMAIL_PROVIDER).toBe('DEVELOPMENT');
  });

  it('rejects an invalid EMAIL_PROVIDER literal', () => {
    expect(() => validateEnv(baseConfig({ EMAIL_PROVIDER: 'SMTP' }))).toThrow(
      /EMAIL_PROVIDER must be either DEVELOPMENT or GOOGLE/,
    );
  });

  describe('EMAIL_PROVIDER=GOOGLE (Gmail API via OAuth2)', () => {
    it('fails to boot with EMAIL_PROVIDER=GOOGLE and missing Google OAuth2 config', () => {
      expect(() =>
        validateEnv(baseConfig({ EMAIL_PROVIDER: 'GOOGLE' })),
      ).toThrow(/GOOGLE_CLIENT_ID is required to send email via the Gmail API/);
    });

    it('boots with EMAIL_PROVIDER=GOOGLE when all Google OAuth2 config is present', () => {
      const env = validateEnv(googleConfig());
      expect(env.EMAIL_PROVIDER).toBe('GOOGLE');
      expect(env.GOOGLE_CLIENT_ID).toBe('client-id.apps.googleusercontent.com');
      expect(env.GOOGLE_CLIENT_SECRET).toBe('client-secret-value');
      expect(env.GOOGLE_REFRESH_TOKEN).toBe('refresh-token-value');
      expect(env.GOOGLE_REDIRECT_URI).toBe(
        'https://developers.google.com/oauthplayground',
      );
      expect(env.EMAIL_FROM).toBe('vertrade19@gmail.com');
      expect(env.EMAIL_FROM_NAME).toBe('Vertrade');
    });

    it('rejects a missing GOOGLE_CLIENT_SECRET', () => {
      expect(() =>
        validateEnv(googleConfig({ GOOGLE_CLIENT_SECRET: undefined })),
      ).toThrow(
        /GOOGLE_CLIENT_SECRET is required to send email via the Gmail API/,
      );
    });

    it('rejects a missing GOOGLE_REFRESH_TOKEN', () => {
      expect(() =>
        validateEnv(googleConfig({ GOOGLE_REFRESH_TOKEN: undefined })),
      ).toThrow(
        /GOOGLE_REFRESH_TOKEN is required to send email via the Gmail API/,
      );
    });

    it('rejects a missing GOOGLE_REDIRECT_URI', () => {
      expect(() =>
        validateEnv(googleConfig({ GOOGLE_REDIRECT_URI: undefined })),
      ).toThrow(
        /GOOGLE_REDIRECT_URI is required to send email via the Gmail API/,
      );
    });

    it('rejects an invalid EMAIL_FROM address', () => {
      expect(() =>
        validateEnv(googleConfig({ EMAIL_FROM: 'not-an-email' })),
      ).toThrow(/EMAIL_FROM is required to send email via the Gmail API/);
    });

    it('rejects a missing EMAIL_FROM_NAME', () => {
      expect(() =>
        validateEnv(googleConfig({ EMAIL_FROM_NAME: undefined })),
      ).toThrow(/EMAIL_FROM_NAME is required to send email via the Gmail API/);
    });

    it('rejects a placeholder-looking GOOGLE_CLIENT_SECRET in production', () => {
      expect(() =>
        validateEnv(
          googleConfig({
            NODE_ENV: 'production',
            GOOGLE_CLIENT_SECRET: 'your-client-secret-here',
            FRONTEND_URL: 'https://app.example.com',
            JWT_SECRET: 'a'.repeat(32),
            TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
          }),
        ),
      ).toThrow(/GOOGLE_CLIENT_SECRET looks like a placeholder value/);
    });
  });

  describe('production always sends via Gmail, regardless of EMAIL_PROVIDER', () => {
    it('requires Google OAuth2 config in production even when EMAIL_PROVIDER is unset', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            FRONTEND_URL: 'https://app.example.com',
            JWT_SECRET: 'a'.repeat(32),
            TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
          }),
        ),
      ).toThrow(/GOOGLE_CLIENT_ID is required to send email via the Gmail API/);
    });

    it('requires Google OAuth2 config in production even when EMAIL_PROVIDER=DEVELOPMENT is explicitly set', () => {
      // Regression guard: production must never be able to boot in a state
      // where email silently doesn't send for real.
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            EMAIL_PROVIDER: 'DEVELOPMENT',
            FRONTEND_URL: 'https://app.example.com',
            JWT_SECRET: 'a'.repeat(32),
            TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
          }),
        ),
      ).toThrow(/GOOGLE_CLIENT_ID is required to send email via the Gmail API/);
    });

    it('boots in production once Google OAuth2 config is present, regardless of EMAIL_PROVIDER', () => {
      const env = validateEnv(
        googleConfig({
          NODE_ENV: 'production',
          EMAIL_PROVIDER: undefined,
          MONGODB_URI: 'mongodb+srv://prod-cluster.example.com/trading-app',
          FRONTEND_URL: 'https://app.example.com',
          JWT_SECRET: 'a'.repeat(32),
          TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
          // Production always resolves Market Data/Instrument Master to
          // ANGELONE (Core Architecture Principle #1/#5), so real Angel One
          // credentials are required in production even in Paper mode.
          ...angelOneConfig(),
        }),
      );
      expect(env.NODE_ENV).toBe('production');
      expect(env.EMAIL_PROVIDER).toBe('DEVELOPMENT');
    });

    it('does not require Google OAuth2 config outside production when EMAIL_PROVIDER is unset', () => {
      expect(() => validateEnv(baseConfig())).not.toThrow();
    });
  });

  describe('Phase 20 hardening — secret strength/placeholder rejection in production', () => {
    it('rejects a short JWT_SECRET in production, even though it would pass in development', () => {
      expect(() =>
        validateEnv(
          baseConfig({ NODE_ENV: 'production', JWT_SECRET: 'short' }),
        ),
      ).toThrow(/JWT_SECRET must be at least 32 characters in production/);

      // The exact same value boots fine outside production.
      expect(() =>
        validateEnv(baseConfig({ JWT_SECRET: 'short' })),
      ).not.toThrow();
    });

    it('rejects a short TOKEN_ENCRYPTION_KEY in production', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            JWT_SECRET: 'a'.repeat(32),
            TOKEN_ENCRYPTION_KEY: 'short',
          }),
        ),
      ).toThrow(
        /TOKEN_ENCRYPTION_KEY must be at least 32 characters in production/,
      );
    });

    it('rejects a placeholder-shaped JWT_SECRET in production even if it is long enough', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            JWT_SECRET: 'change-me-please-change-me-please',
            TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
          }),
        ),
      ).toThrow(/JWT_SECRET looks like a placeholder value/);
    });

    it('accepts a long, non-placeholder JWT_SECRET/TOKEN_ENCRYPTION_KEY in production', () => {
      const env = validateEnv(
        googleConfig({
          NODE_ENV: 'production',
          JWT_SECRET: 'k7Rp2mQ9vLx4Nz8Wc3Ft6Bj1Ys5Hd0Ae7Ug4Io2Pk9M',
          TOKEN_ENCRYPTION_KEY: 'a9Kd3Fh7Jm1Lp5Qs8Tv2Wy6Za0Bc4Ef8Gi1Kn5Or9Uq',
          MONGODB_URI: 'mongodb+srv://prod-cluster.example.com/trading-app',
          FRONTEND_URL: 'https://app.example.com',
          ...angelOneConfig(),
        }),
      );
      expect(env.NODE_ENV).toBe('production');
    });

    it('rejects a localhost MONGODB_URI in production', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            JWT_SECRET: 'k7Rp2mQ9vLx4Nz8Wc3Ft6Bj1Ys5Hd0Ae7Ug4Io2Pk9M',
            TOKEN_ENCRYPTION_KEY: 'a9Kd3Fh7Jm1Lp5Qs8Tv2Wy6Za0Bc4Ef8Gi1Kn5Or9Uq',
            MONGODB_URI: 'mongodb://localhost:27017/trading-app',
            FRONTEND_URL: 'https://app.example.com',
          }),
        ),
      ).toThrow(/MONGODB_URI must not point at localhost/);
    });

    it('allows a localhost MONGODB_URI outside production', () => {
      expect(() =>
        validateEnv(
          baseConfig({ MONGODB_URI: 'mongodb://localhost:27017/dev' }),
        ),
      ).not.toThrow();
    });
  });

  describe('Phase 20 hardening — FRONTEND_URL required and non-localhost in production', () => {
    it('rejects an unset FRONTEND_URL in production (no silent localhost default)', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            JWT_SECRET: 'k7Rp2mQ9vLx4Nz8Wc3Ft6Bj1Ys5Hd0Ae7Ug4Io2Pk9M',
            TOKEN_ENCRYPTION_KEY: 'a9Kd3Fh7Jm1Lp5Qs8Tv2Wy6Za0Bc4Ef8Gi1Kn5Or9Uq',
            MONGODB_URI: 'mongodb+srv://prod-cluster.example.com/trading-app',
          }),
        ),
      ).toThrow(/FRONTEND_URL is required in production/);
    });

    it('rejects a localhost FRONTEND_URL in production', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            NODE_ENV: 'production',
            JWT_SECRET: 'k7Rp2mQ9vLx4Nz8Wc3Ft6Bj1Ys5Hd0Ae7Ug4Io2Pk9M',
            TOKEN_ENCRYPTION_KEY: 'a9Kd3Fh7Jm1Lp5Qs8Tv2Wy6Za0Bc4Ef8Gi1Kn5Or9Uq',
            MONGODB_URI: 'mongodb+srv://prod-cluster.example.com/trading-app',
            FRONTEND_URL: 'http://localhost:5173',
          }),
        ),
      ).toThrow(/FRONTEND_URL must not be a localhost\/127\.0\.0\.1 origin/);
    });

    it('defaults to localhost outside production without error', () => {
      const env = validateEnv(baseConfig());
      expect(env.FRONTEND_URL).toBe('http://localhost:5173');
    });
  });

  describe('Phase 21 hardening — LIVE mode rejects placeholder broker credentials', () => {
    function liveConfig(overrides: Record<string, unknown> = {}) {
      return baseConfig({
        TRADING_MODE: 'LIVE',
        ...angelOneConfig(),
        ...overrides,
      });
    }

    it("rejects a placeholder ANGELONE_API_KEY (exactly this repo's own .env.example shape)", () => {
      expect(() =>
        validateEnv(liveConfig({ ANGELONE_API_KEY: 'placeholder-api-key' })),
      ).toThrow(/ANGELONE_API_KEY looks like a placeholder value/);
    });

    it('rejects a "changeme"-shaped ANGELONE_PASSWORD', () => {
      expect(() =>
        validateEnv(liveConfig({ ANGELONE_PASSWORD: 'changeme123' })),
      ).toThrow(/ANGELONE_PASSWORD looks like a placeholder value/);
    });

    it('rejects a "your-..."-shaped ANGELONE_CLIENT_CODE', () => {
      expect(() =>
        validateEnv(
          liveConfig({ ANGELONE_CLIENT_CODE: 'your-client-code-here' }),
        ),
      ).toThrow(/ANGELONE_CLIENT_CODE looks like a placeholder value/);
    });

    it('boots successfully in LIVE mode with real-looking credentials', () => {
      const env = validateEnv(liveConfig());
      expect(env.TRADING_MODE).toBe('LIVE');
    });

    it('placeholder rejection applies even outside production — LIVE mode is dangerous regardless of NODE_ENV', () => {
      expect(() =>
        validateEnv(
          liveConfig({
            NODE_ENV: 'development',
            ANGELONE_API_KEY: 'placeholder-api-key',
          }),
        ),
      ).toThrow(/ANGELONE_API_KEY looks like a placeholder value/);
    });
  });

  describe('Angel One SmartAPI credentials', () => {
    it('boots successfully in PAPER/MOCK mode with no Angel One credentials set', () => {
      const env = validateEnv(baseConfig());
      expect(env.ANGELONE_API_KEY).toBe('');
      expect(env.ANGELONE_CLIENT_CODE).toBe('');
      expect(env.ANGELONE_PASSWORD).toBe('');
      expect(env.ANGELONE_TOTP_SECRET).toBe('');
    });

    it('accepts ANGELONE as a valid MARKET_DATA_PROVIDER/INSTRUMENT_MASTER_PROVIDER value', () => {
      const env = validateEnv(
        baseConfig({
          MARKET_DATA_PROVIDER: 'ANGELONE',
          INSTRUMENT_MASTER_PROVIDER: 'ANGELONE',
          ...angelOneConfig(),
        }),
      );
      expect(env.MARKET_DATA_PROVIDER).toBe('ANGELONE');
      expect(env.INSTRUMENT_MASTER_PROVIDER).toBe('ANGELONE');
    });

    it('fails to boot with MARKET_DATA_PROVIDER=ANGELONE and missing Angel One credentials, naming the exact missing variable without any secret value', () => {
      expect(() =>
        validateEnv(baseConfig({ MARKET_DATA_PROVIDER: 'ANGELONE' })),
      ).toThrow(/Missing required environment variable: ANGELONE_API_KEY/);
    });

    it('rejects a placeholder-shaped Angel One credential', () => {
      expect(() =>
        validateEnv(
          baseConfig({
            MARKET_DATA_PROVIDER: 'ANGELONE',
            ...angelOneConfig({ ANGELONE_API_KEY: 'your-api-key-here' }),
          }),
        ),
      ).toThrow(/ANGELONE_API_KEY looks like a placeholder value/);
    });

    it('requires Angel One credentials for TRADING_MODE=LIVE — Angel One is the sole live executor', () => {
      expect(() => validateEnv(baseConfig({ TRADING_MODE: 'LIVE' }))).toThrow(
        /Missing required environment variable: ANGELONE_API_KEY/,
      );
    });
  });

  describe('.env.example / ANGELONE_STATIC_IP', () => {
    it('never requires ANGELONE_STATIC_IP, even in LIVE mode', () => {
      expect(() =>
        validateEnv(baseConfig({ TRADING_MODE: 'LIVE', ...angelOneConfig() })),
      ).not.toThrow();
    });

    it('passes through ANGELONE_STATIC_IP verbatim when provided, without validating it', () => {
      const env = validateEnv(
        baseConfig({ ANGELONE_STATIC_IP: '203.0.113.5' }),
      );
      expect(env.ANGELONE_STATIC_IP).toBe('203.0.113.5');
    });
  });
});
