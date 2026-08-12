import { Module } from '@nestjs/common';
import { CLOCK } from '@shared/clock/clock.constants';
import { SystemClock } from '@shared/clock/system-clock';
import { FetchBrokerHttpClient } from '@modules/broker/broker-auth/fetch-broker-http-client';
import { DHAN_AUTH_HTTP_CLIENT } from './dhan-auth.constants';
import { DhanAuthService } from './dhan-auth.service';

/**
 * Small, standalone module for Dhan's TOTP-based automatic access-token
 * generation (DhanAuthService) — imported by MarketDataModule so
 * DhanMarketDataProvider can depend on it. Deliberately independent of
 * BrokerAuthModule: this is the platform's own shared market-data
 * credential, never a per-user broker session (same separation
 * MarketDataCredentialProvider already documents).
 */
@Module({
  providers: [
    DhanAuthService,
    { provide: CLOCK, useClass: SystemClock },
    { provide: DHAN_AUTH_HTTP_CLIENT, useClass: FetchBrokerHttpClient },
  ],
  exports: [DhanAuthService],
})
export class DhanAuthModule {}
