import { Controller, Get, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '@modules/auth/guards/jwt-auth.guard';
import { MarketDataService } from './market-data.service';
import { MarketDataConnectionState } from './models/market-data-connection-state.enum';
import { AngelOneAuthService } from './angelone-auth/angelone-auth.service';
import type { AngelOneAuthHealth } from './angelone-auth/angelone-auth-health.model';

interface MarketDataSubscriptionSummary {
  readonly instrumentToken: string;
  readonly exchange: string;
  readonly tradingSymbol: string;
  readonly lastPrice: number | null;
  readonly lastTickAt: string | null;
}

interface MarketDataHealthResponseBody {
  readonly provider: string;
  /**
   * The full connection state machine
   * (CONNECTING/AUTHENTICATING/CONNECTED/LIVE/RECONNECTING/DISCONNECTED) —
   * the frontend must use THIS, not `websocketConnected` alone, to decide
   * whether a price is genuinely live. A Socket.IO client being connected
   * to this backend is an entirely different thing from the backend's own
   * broker market-data connection being LIVE.
   */
  readonly state: MarketDataConnectionState;
  readonly websocketConnected: boolean;
  /**
   * True only once real market data has actually been received on the
   * CURRENT connection — never merely "the WebSocket transport opened."
   * For Angel One this means `state === LIVE` specifically; a bare
   * transport-level CONNECTED is never treated as authenticated. See
   * `MarketDataService.isGenuinelyLive()`.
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
   * AngelOneAuthService's own state — never the JWT/feed token themselves.
   * A clear top-level "is Angel One auth actually the problem" signal,
   * derived from the same `authenticated` signal above (Angel One auth and
   * the WS connection are inherently coupled: an auth failure always shows
   * up as a disconnect), reported separately here for a clearer top-level
   * signal on the frontend.
   */
  readonly angelOneAuth: {
    readonly connection: 'CONNECTED' | 'DISCONNECTED';
    readonly sessionStatus: AngelOneAuthHealth['sessionStatus'];
    readonly feedReceived: boolean;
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
    private readonly angelOneAuthService: AngelOneAuthService,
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

    // `health.authenticated` (not a bare `state === CONNECTED` check) is
    // the source of truth — see MarketDataService.isGenuinelyLive()'s
    // docstring: for a provider that exposes LIVE (Angel One), CONNECTED
    // alone means "transport open, no tick yet" and must never be reported
    // as authenticated/HEALTHY here.
    const authenticated = health.authenticated;
    const status: MarketDataHealthResponseBody['status'] = authenticated
      ? 'HEALTHY'
      : health.state === MarketDataConnectionState.DISCONNECTED
        ? 'DISCONNECTED'
        : 'DEGRADED';

    return {
      provider: health.providerType,
      state: health.state,
      websocketConnected: health.connected,
      authenticated,
      subscriptions,
      lastTickAt: mostRecentTick?.lastTickAt ?? null,
      lastTickSymbol: mostRecentTick?.tradingSymbol ?? null,
      lastTickPrice: mostRecentTick?.lastPrice ?? null,
      heartbeatAgeMs: health.heartbeatAgeMs,
      latencyMs: health.latencyMs,
      status,
      angelOneAuth: this.buildAngelOneAuthSummary(authenticated),
    };
  }

  private buildAngelOneAuthSummary(
    authenticated: boolean,
  ): MarketDataHealthResponseBody['angelOneAuth'] {
    const authHealth = this.angelOneAuthService.getHealth();
    return {
      connection: authenticated ? 'CONNECTED' : 'DISCONNECTED',
      sessionStatus: authHealth.sessionStatus,
      feedReceived: authHealth.feedReceived,
      configured: authHealth.configured,
    };
  }
}
