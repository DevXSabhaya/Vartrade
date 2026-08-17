import { Injectable } from '@nestjs/common';
import { ConfigService as NestConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from './env.validation';
import { parseAllowedOrigins } from './cors-origin.util';

@Injectable()
export class ConfigService {
  constructor(
    private readonly nestConfigService: NestConfigService<
      EnvironmentVariables,
      true
    >,
  ) {}

  get nodeEnv(): EnvironmentVariables['NODE_ENV'] {
    return this.nestConfigService.get('NODE_ENV', { infer: true });
  }

  get port(): number {
    return this.nestConfigService.get('PORT', { infer: true });
  }

  get mongodbUri(): string {
    return this.nestConfigService.get('MONGODB_URI', { infer: true });
  }

  /** Angel One SmartAPI developer/API dashboard key. Never logged. */
  get angelOneApiKey(): string {
    return this.nestConfigService.get('ANGELONE_API_KEY', { infer: true });
  }

  /** Angel One trading/login client ID (clientcode). Never logged. */
  get angelOneClientCode(): string {
    return this.nestConfigService.get('ANGELONE_CLIENT_CODE', {
      infer: true,
    });
  }

  /** Angel One trading account login password/PIN. Never logged. */
  get angelOnePassword(): string {
    return this.nestConfigService.get('ANGELONE_PASSWORD', { infer: true });
  }

  /** Base32 TOTP secret for Angel One's SmartAPI TOTP login flow. Never logged. */
  get angelOneTotpSecret(): string {
    return this.nestConfigService.get('ANGELONE_TOTP_SECRET', {
      infer: true,
    });
  }

  /**
   * Documentation-only — Angel One's static-IP requirement applies to
   * order/GTT execution, not login or market-data/WebSocket, and
   * registration happens on Angel One's own dashboard. No runtime code path
   * reads this value to make a network decision.
   */
  get angelOneStaticIp(): string {
    return this.nestConfigService.get('ANGELONE_STATIC_IP', { infer: true });
  }

  /** True only when all 4 Angel One credential vars are configured. */
  get hasAngelOneCredentials(): boolean {
    return (
      this.angelOneApiKey.trim() !== '' &&
      this.angelOneClientCode.trim() !== '' &&
      this.angelOnePassword.trim() !== '' &&
      this.angelOneTotpSecret.trim() !== ''
    );
  }

  get tokenEncryptionKey(): string {
    return this.nestConfigService.get('TOKEN_ENCRYPTION_KEY', { infer: true });
  }

  get isProduction(): boolean {
    return this.nodeEnv === 'production';
  }

  get marketDataProvider(): EnvironmentVariables['MARKET_DATA_PROVIDER'] {
    return this.nestConfigService.get('MARKET_DATA_PROVIDER', { infer: true });
  }

  get tradingMode(): EnvironmentVariables['TRADING_MODE'] {
    return this.nestConfigService.get('TRADING_MODE', { infer: true });
  }

  get killSwitchEnabled(): boolean {
    return this.nestConfigService.get('KILL_SWITCH_ENABLED', { infer: true });
  }

  get healthCheckIntervalMs(): number {
    return this.nestConfigService.get('HEALTH_CHECK_INTERVAL_MS', {
      infer: true,
    });
  }

  get heartbeatTimeoutMs(): number {
    return this.nestConfigService.get('HEARTBEAT_TIMEOUT_MS', { infer: true });
  }

  get maintenanceMode(): boolean {
    return this.nestConfigService.get('MAINTENANCE_MODE', { infer: true });
  }

  get marketOpenTime(): string {
    return this.nestConfigService.get('MARKET_OPEN_TIME', { infer: true });
  }

  get marketCloseTime(): string {
    return this.nestConfigService.get('MARKET_CLOSE_TIME', { infer: true });
  }

  get jwtSecret(): string {
    return this.nestConfigService.get('JWT_SECRET', { infer: true });
  }

  get jwtExpiresIn(): string {
    return this.nestConfigService.get('JWT_EXPIRES_IN', { infer: true });
  }

  get paperTradingInitialBalance(): number {
    return this.nestConfigService.get('PAPER_TRADING_INITIAL_BALANCE', {
      infer: true,
    });
  }

  get frontendUrl(): string {
    return this.nestConfigService.get('FRONTEND_URL', { infer: true });
  }

  /** One or more explicitly-trusted CORS origins, parsed from the (optionally comma-separated) `FRONTEND_URL` value. */
  get frontendUrls(): string[] {
    return parseAllowedOrigins(this.frontendUrl);
  }

  get instrumentMasterProvider(): EnvironmentVariables['INSTRUMENT_MASTER_PROVIDER'] {
    return this.nestConfigService.get('INSTRUMENT_MASTER_PROVIDER', {
      infer: true,
    });
  }

  get emailProvider(): EnvironmentVariables['EMAIL_PROVIDER'] {
    return this.nestConfigService.get('EMAIL_PROVIDER', { infer: true });
  }

  get googleClientId(): string {
    return this.nestConfigService.get('GOOGLE_CLIENT_ID', { infer: true });
  }

  get googleClientSecret(): string {
    return this.nestConfigService.get('GOOGLE_CLIENT_SECRET', {
      infer: true,
    });
  }

  get googleRefreshToken(): string {
    return this.nestConfigService.get('GOOGLE_REFRESH_TOKEN', {
      infer: true,
    });
  }

  get googleRedirectUri(): string {
    return this.nestConfigService.get('GOOGLE_REDIRECT_URI', {
      infer: true,
    });
  }

  get emailFrom(): string {
    return this.nestConfigService.get('EMAIL_FROM', { infer: true });
  }

  get emailFromName(): string {
    return this.nestConfigService.get('EMAIL_FROM_NAME', { infer: true });
  }

  get secretsDir(): string {
    return this.nestConfigService.get('SECRETS_DIR', { infer: true });
  }

  get brokerTokenRenewalIntervalMs(): number {
    return this.nestConfigService.get('BROKER_TOKEN_RENEWAL_INTERVAL_MS', {
      infer: true,
    });
  }
}
