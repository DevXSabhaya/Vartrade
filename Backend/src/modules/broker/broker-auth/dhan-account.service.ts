import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@core/config/config.service';
import { BROKER_HTTP_CLIENT } from './broker-auth.constants';
import type { IBrokerHttpClient } from './interfaces/broker-http-client.interface';
import type { BrokerSession } from './entities/broker-session.entity';

/**
 * DhanHQ v2's Fund Limit endpoint — the closest thing it exposes to an
 * account/funds summary. Not exercised against the real API in this
 * environment (no live credentials); verify against a real/sandbox account
 * before relying on it in production, exactly like `DhanBrokerAuth`'s own
 * login call.
 */
const FUND_LIMIT_PATH = '/fundlimit';

/**
 * DhanHQ v2's Positions endpoint (https://dhanhq.co/docs/v2/portfolio/) —
 * confirmed via Dhan's published docs to return `realizedProfit` ("Profit or
 * loss booked") and `unrealizedProfit` ("Profit or loss standing for open
 * position") per position, scoped to the current trading day including F&O
 * carryforward positions. Summed across every returned position to produce
 * this account's today's P&L. Not exercised against the real API in this
 * environment (no live credentials) — verify against a real/sandbox account
 * before relying on it in production, exactly like `/fundlimit` above.
 */
const POSITIONS_PATH = '/positions';

interface DhanPositionResponseBody {
  realizedProfit?: number;
  unrealizedProfit?: number;
}

interface DhanFundLimitResponseBody {
  dhanClientId?: string;
  sodLimit?: number;
  collateralAmount?: number;
  receiveableAmount?: number;
  utilizedAmount?: number;
  blockedPayoutAmount?: number;
  withdrawableBalance?: number;
  /**
   * Handles both spellings defensively: Dhan's own published docs have
   * shown this field as `availabelBalance` (a documented typo) at times and
   * `availableBalance` at others — both are read, neither is guessed.
   */
  availableBalance?: number;
  availabelBalance?: number;
}

/**
 * What this integration can actually surface from Dhan's fund-limit
 * response — every field is `null` (never fabricated) when Dhan didn't
 * return it or it wasn't a usable number. Dhan's fund-limit endpoint has no
 * concept of realized/unrealized P&L (that lives behind the separate
 * positions endpoint this service does not call) — callers must treat a
 * `null` field as "unsupported by this endpoint", not "zero".
 */
export interface BrokerAccountSummary {
  readonly availableBalance: number | null;
  readonly usedMargin: number | null;
  readonly availableMargin: number | null;
  readonly todaysRealizedPnl: number | null;
  readonly unrealizedPnl: number | null;
}

@Injectable()
export class DhanAccountService {
  private readonly logger = new Logger(DhanAccountService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(BROKER_HTTP_CLIENT) private readonly httpClient: IBrokerHttpClient,
  ) {}

  async getFundsSummary(session: BrokerSession): Promise<BrokerAccountSummary> {
    const response = await this.httpClient.request<
      DhanFundLimitResponseBody | Record<string, never>
    >({
      method: 'GET',
      url: `${this.configService.dhanRestUrl}${FUND_LIMIT_PATH}`,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'access-token': session.token.getAccessToken(),
      },
    });

    const data = response.body as DhanFundLimitResponseBody;
    if (
      typeof data !== 'object' ||
      data === null ||
      (data.availableBalance === undefined &&
        data.availabelBalance === undefined &&
        data.sodLimit === undefined)
    ) {
      this.logger.warn('Dhan fund-limit request did not return usable data');
      return this.emptySummary();
    }

    const available = data.availableBalance ?? data.availabelBalance ?? null;
    return {
      availableBalance: this.parseNumber(available),
      usedMargin: this.parseNumber(data.utilizedAmount),
      availableMargin: this.parseNumber(data.withdrawableBalance ?? available),
      // Dhan's fund-limit endpoint itself carries no P&L fields — filled in
      // by getAccountSummary() from the Positions endpoint instead. Left
      // null here since this method's own response never has a real value
      // for these.
      todaysRealizedPnl: null,
      unrealizedPnl: null,
    };
  }

  /**
   * Today's realized + unrealized P&L, summed across every position
   * DhanHQ's `/positions` endpoint returns for the day (open and
   * closed-today, including F&O carryforward) — never fabricated: a failed
   * or empty response yields `null` for both fields, not `0`.
   */
  async getPositionsPnl(
    session: BrokerSession,
  ): Promise<{ realizedPnl: number | null; unrealizedPnl: number | null }> {
    try {
      const response = await this.httpClient.request<
        DhanPositionResponseBody[] | Record<string, never>
      >({
        method: 'GET',
        url: `${this.configService.dhanRestUrl}${POSITIONS_PATH}`,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'access-token': session.token.getAccessToken(),
        },
      });

      const positions = response.body;
      if (!Array.isArray(positions)) {
        this.logger.warn('Dhan positions request did not return an array');
        return { realizedPnl: null, unrealizedPnl: null };
      }
      if (positions.length === 0) {
        // No open or closed-today positions is a real, valid state — 0 P&L,
        // not "unknown" — the account genuinely has nothing to report today.
        return { realizedPnl: 0, unrealizedPnl: 0 };
      }

      let realizedPnl = 0;
      let unrealizedPnl = 0;
      for (const position of positions) {
        realizedPnl += this.parseNumber(position.realizedProfit) ?? 0;
        unrealizedPnl += this.parseNumber(position.unrealizedProfit) ?? 0;
      }
      return { realizedPnl, unrealizedPnl };
    } catch (error) {
      this.logger.warn(
        `Dhan positions request failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return { realizedPnl: null, unrealizedPnl: null };
    }
  }

  /**
   * The full account summary this platform actually surfaces: funds/margin
   * from `/fundlimit` plus today's P&L aggregated from `/positions`. A
   * positions-fetch failure never hides the funds data that did succeed —
   * it only leaves the P&L fields `null` ("temporarily unavailable"), same
   * discipline as every other field on this summary.
   */
  async getAccountSummary(
    session: BrokerSession,
  ): Promise<BrokerAccountSummary> {
    const funds = await this.getFundsSummary(session);
    const pnl = await this.getPositionsPnl(session);
    return {
      ...funds,
      todaysRealizedPnl: pnl.realizedPnl,
      unrealizedPnl: pnl.unrealizedPnl,
    };
  }

  private parseNumber(value: number | null | undefined): number | null {
    if (value === undefined || value === null) {
      return null;
    }
    return Number.isFinite(value) ? value : null;
  }

  private emptySummary(): BrokerAccountSummary {
    return {
      availableBalance: null,
      usedMargin: null,
      availableMargin: null,
      todaysRealizedPnl: null,
      unrealizedPnl: null,
    };
  }
}
