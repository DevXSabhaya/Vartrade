import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/guards/jwt-auth.guard';
import { MarketDataService } from './market-data.service';
import { MarketDataConnectionState } from './models/market-data-connection-state.enum';

interface MarketDataSubscriptionSummary {
  readonly instrumentToken: string;
  readonly exchange: string;
  readonly tradingSymbol: string;
  readonly lastPrice: number | null;
  readonly lastTickAt: string | null;
}

interface MarketDataHealthResponseBody {
  readonly provider: string;
  readonly websocketConnected: boolean;
  /**
   * True only once real market data has actually been received and
   * `MarketDataConnectionState` reached CONNECTED — never merely "the
   * WebSocket transport opened." See `DhanMarketDataProvider.connect()`'s
   * docstring: Dhan accepts the socket unconditionally and only rejects an
   * invalid/expired token asynchronously, so a bare transport-level open
   * is never treated as authenticated here either.
   */
  readonly authenticated: boolean;
  readonly subscriptions: readonly MarketDataSubscriptionSummary[];
  readonly lastTickAt: string | null;
  readonly lastTickSymbol: string | null;
  readonly lastTickPrice: number | null;
  readonly heartbeatAgeMs: number | null;
  readonly latencyMs: number | null;
  readonly status: 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED';
}

/**
 * A safe, credential-free diagnostic snapshot of the market-data pipeline's
 * live state — never access tokens, client secrets, or any other broker
 * credential. Exists purely to answer, without reading server logs, "is the
 * feed actually authenticated and delivering real ticks right now, and for
 * which instruments" — the exact distinction (`transport open` vs
 * `authenticated` vs `receiving ticks`) that a plain "is it connected"
 * check can't surface.
 */
@Controller('market-data')
@UseGuards(JwtAuthGuard)
export class MarketDataController {
  constructor(private readonly marketDataService: MarketDataService) {}

  @Get('health')
  health(): MarketDataHealthResponseBody {
    const health = this.marketDataService.getHealth();
    const subscribedInstruments =
      this.marketDataService.getSubscribedInstruments();

    const subscriptions: MarketDataSubscriptionSummary[] =
      subscribedInstruments.map((instrument) => {
        const tick = this.marketDataService.getLastTick(
          instrument.instrumentToken,
        );
        return {
          instrumentToken: instrument.instrumentToken,
          exchange: instrument.exchange,
          tradingSymbol: instrument.tradingSymbol,
          lastPrice: tick?.lastPrice ?? null,
          lastTickAt: tick ? tick.timestamp.toISOString() : null,
        };
      });

    const mostRecentTick = subscriptions
      .filter(
        (s): s is MarketDataSubscriptionSummary & { lastTickAt: string } =>
          s.lastTickAt !== null,
      )
      .sort((a, b) => b.lastTickAt.localeCompare(a.lastTickAt))[0];

    const authenticated = health.state === MarketDataConnectionState.CONNECTED;
    const status: MarketDataHealthResponseBody['status'] = authenticated
      ? 'HEALTHY'
      : health.state === MarketDataConnectionState.RECONNECTING
        ? 'DEGRADED'
        : 'DISCONNECTED';

    return {
      provider: health.providerType,
      websocketConnected: health.connected,
      authenticated,
      subscriptions,
      lastTickAt: mostRecentTick?.lastTickAt ?? null,
      lastTickSymbol: mostRecentTick?.tradingSymbol ?? null,
      lastTickPrice: mostRecentTick?.lastPrice ?? null,
      heartbeatAgeMs: health.heartbeatAgeMs,
      latencyMs: health.latencyMs,
      status,
    };
  }
}
