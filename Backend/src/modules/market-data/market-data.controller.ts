import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/guards/jwt-auth.guard';
import { MarketDataService } from './market-data.service';
import { MarketDataConnectionState } from './models/market-data-connection-state.enum';
import { DhanAuthService } from './dhan-auth/dhan-auth.service';
import type { DhanAuthHealth } from './dhan-auth/dhan-auth-health.model';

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
  /**
   * DhanAuthService's own state — never the token itself. `connection` is
   * derived from the same `authenticated` signal above (Dhan auth and the
   * WS connection are inherently coupled: an auth failure always shows up
   * as a disconnect), reported separately here for a clearer top-level
   * "is Dhan auth actually the problem" signal on the frontend.
   */
  readonly dhanAuth: {
    readonly connection: 'CONNECTED' | 'DISCONNECTED';
    readonly credentialState: DhanAuthHealth['tokenStatus'];
    readonly authMode: DhanAuthHealth['authMode'];
    readonly configured: boolean;
  };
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
  constructor(
    private readonly marketDataService: MarketDataService,
    private readonly dhanAuthService: DhanAuthService,
  ) {}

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
      dhanAuth: this.buildDhanAuthSummary(authenticated),
    };
  }

  private buildDhanAuthSummary(
    authenticated: boolean,
  ): MarketDataHealthResponseBody['dhanAuth'] {
    const authHealth = this.dhanAuthService.getHealth();
    return {
      connection: authenticated ? 'CONNECTED' : 'DISCONNECTED',
      credentialState: authHealth.tokenStatus,
      authMode: authHealth.authMode,
      configured: authHealth.configured,
    };
  }
}
