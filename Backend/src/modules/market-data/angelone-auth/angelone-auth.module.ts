import { Module } from '@nestjs/common';
import { CLOCK } from '@shared/clock/clock.constants';
import { SystemClock } from '@shared/clock/system-clock';
import { FetchBrokerHttpClient } from '@modules/broker/broker-auth/fetch-broker-http-client';
import { ANGELONE_AUTH_HTTP_CLIENT } from './angelone-auth.constants';
import { AngelOneAuthService } from './angelone-auth.service';

/**
 * Small, standalone module for Angel One SmartAPI's TOTP-based login
 * (AngelOneAuthService) — imported by MarketDataModule so
 * AngelOneMarketDataProvider can depend on it. Deliberately independent of
 * BrokerAuthModule: this is the platform's own shared market-data
 * credential, never a per-user broker session (mirrors the account-auth module's
 * same separation).
 */
@Module({
  providers: [
    AngelOneAuthService,
    { provide: CLOCK, useClass: SystemClock },
    { provide: ANGELONE_AUTH_HTTP_CLIENT, useClass: FetchBrokerHttpClient },
  ],
  exports: [AngelOneAuthService],
})
export class AngelOneAuthModule {}
