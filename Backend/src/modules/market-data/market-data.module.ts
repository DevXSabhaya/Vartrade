import { Module } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { AuthModule } from '@modules/auth/auth.module';
import { MarketDataController } from './market-data.controller';
import { CLOCK } from '@shared/clock/clock.constants';
import { SystemClock } from '@shared/clock/system-clock';
import { TIMER_SCHEDULER } from '@shared/scheduler/timer-scheduler.constants';
import { NativeTimerScheduler } from '@shared/scheduler/native-timer-scheduler';
import { MarketDataService } from './market-data.service';
import { SubscriptionManager } from './subscription/subscription-manager';
import {
  MOCK_MARKET_DATA_PROVIDER,
  ANGELONE_MARKET_DATA_PROVIDER,
  PRIMARY_MARKET_DATA_PROVIDER,
  MARKET_DATA_PROVIDER_TYPE,
  MARKET_DATA_RECONNECT_OPTIONS,
} from './market-data-provider.constants';
import { MarketDataProviderType } from './models/market-data-provider-type.enum';
import { DEFAULT_RECONNECT_OPTIONS } from './models/reconnect-options.model';
import { MockMarketDataProvider } from './providers/mock/mock-market-data.provider';
import { MOCK_MARKET_DATA_OPTIONS } from './providers/mock/mock-market-data-provider.constants';
import { DEFAULT_MOCK_PROVIDER_OPTIONS } from './providers/mock/mock-market-data-provider.options';
import { AngelOneMarketDataProvider } from './providers/angelone/angelone-market-data.provider';
import { ANGELONE_MARKET_DATA_WEBSOCKET_CLIENT } from './providers/angelone/angelone-market-data.constants';
import { WsLibraryWebSocketClient } from './providers/ws-library-websocket-client';
import { MARKET_DATA_WEBSOCKET_CLIENT } from './providers/websocket-client.constants';
import { NativeWebSocketClient } from './providers/native-websocket-client';
import type { IMarketDataProvider } from './interfaces/market-data-provider.interface';
import { AngelOneAuthModule } from './angelone-auth/angelone-auth.module';

/**
 * The single owner of market data. Provider selection is fixed once, here,
 * at module-wiring time, from `ConfigService.marketDataProvider` — never
 * from TradingModeService or any other trading-mode-aware signal, so Paper
 * and Live always observe the exact same feed (Core Architecture Principle
 * #1/#2/#5). This module has no dependency on any broker session or
 * per-user broker account (Principle #3): `AngelOneAuthService` uses only
 * its own static env-configured credentials, so market data connects and
 * streams whether or not any user has ever connected a broker.
 */
@Module({
  imports: [AuthModule, AngelOneAuthModule],
  controllers: [MarketDataController],
  providers: [
    SubscriptionManager,
    MarketDataService,
    { provide: CLOCK, useClass: SystemClock },
    { provide: TIMER_SCHEDULER, useClass: NativeTimerScheduler },
    {
      provide: MOCK_MARKET_DATA_OPTIONS,
      useValue: DEFAULT_MOCK_PROVIDER_OPTIONS,
    },
    { provide: MARKET_DATA_WEBSOCKET_CLIENT, useClass: NativeWebSocketClient },
    {
      provide: ANGELONE_MARKET_DATA_WEBSOCKET_CLIENT,
      useClass: WsLibraryWebSocketClient,
    },
    {
      provide: MARKET_DATA_RECONNECT_OPTIONS,
      useValue: DEFAULT_RECONNECT_OPTIONS,
    },
    MockMarketDataProvider,
    AngelOneMarketDataProvider,
    { provide: MOCK_MARKET_DATA_PROVIDER, useExisting: MockMarketDataProvider },
    {
      provide: ANGELONE_MARKET_DATA_PROVIDER,
      useExisting: AngelOneMarketDataProvider,
    },
    {
      provide: PRIMARY_MARKET_DATA_PROVIDER,
      // Injected via the MOCK_/ANGELONE_ tokens, not the concrete classes
      // directly — so a test's
      // `.overrideProvider(MOCK_MARKET_DATA_PROVIDER)` (or any future
      // runtime rebinding) is actually observed here.
      inject: [
        ConfigService,
        MOCK_MARKET_DATA_PROVIDER,
        ANGELONE_MARKET_DATA_PROVIDER,
      ],
      useFactory: (
        configService: ConfigService,
        mock: IMarketDataProvider,
        angelOne: IMarketDataProvider,
      ): IMarketDataProvider =>
        configService.marketDataProvider === 'ANGELONE' ? angelOne : mock,
    },
    {
      provide: MARKET_DATA_PROVIDER_TYPE,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): MarketDataProviderType =>
        configService.marketDataProvider === 'ANGELONE'
          ? MarketDataProviderType.ANGELONE
          : MarketDataProviderType.MOCK,
    },
  ],
  exports: [MarketDataService],
})
export class MarketDataModule {}
