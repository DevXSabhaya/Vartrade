import { Inject, Injectable, Logger } from '@nestjs/common';
import { BROKER_HTTP_CLIENT } from './broker-auth.constants';
import type { IBrokerHttpClient } from './interfaces/broker-http-client.interface';
import type { BrokerSession } from './entities/broker-session.entity';
import {
  getClientLocalIp,
  getClientMacAddress,
  getClientPublicIp,
} from '@modules/market-data/angelone-auth/angelone-client-network-info.util';
import { ConfigService } from '@core/config/config.service';
import type { BrokerAccountSummary } from './models/broker-account-summary.model';

/**
 * Angel One SmartAPI's Risk Management System (RMS) endpoint — one single
 * call surfaces both funds/margin AND mark-to-market P&L, so no separate
 * positions call is needed for the summary this platform shows. Path and
 * field names (`net`, `availablecash`, `m2munrealized`, `m2mrealized`,
 * `utiliseddebits`) confirmed via Angel One's official `smartapigo`
 * reference client source and public SmartAPI documentation — not from
 * memory. Not exercised against the real API in this environment (no live
 * credentials) — verify against a real/sandbox account before relying on
 * it in production, same caveat every broker adapter in this codebase
 * carries.
 */
const RMS_PATH = '/rest/secure/angelbroking/user/v1/getRMS';

interface AngelOneRmsResponseBody {
  status?: boolean;
  data?: {
    net?: string | number;
    availablecash?: string | number;
    availableintradaypayin?: string | number;
    availablelimitmargin?: string | number;
    collateral?: string | number;
    m2munrealized?: string | number;
    m2mrealized?: string | number;
    utiliseddebits?: string | number;
  };
}

@Injectable()
export class AngelOneAccountService {
  private readonly logger = new Logger(AngelOneAccountService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(BROKER_HTTP_CLIENT) private readonly httpClient: IBrokerHttpClient,
  ) {}

  /**
   * The full account summary this platform surfaces — funds/margin and
   * today's mark-to-market P&L, both from the single `getRMS` call. Every
   * field is `null` (never fabricated) when Angel One didn't return a
   * usable number for it.
   */
  async getAccountSummary(
    session: BrokerSession,
  ): Promise<BrokerAccountSummary> {
    const response = await this.httpClient.request<AngelOneRmsResponseBody>({
      method: 'GET',
      url: `https://apiconnect.angelone.in${RMS_PATH}`,
      headers: this.buildHeaders(session.token.getAccessToken()),
    });

    const body = response.body;
    if (!body || body.status !== true || !body.data) {
      this.logger.warn('Angel One getRMS request did not return usable data');
      return this.emptySummary();
    }

    const data = body.data;
    return {
      availableBalance: this.parseNumber(data.availablecash),
      usedMargin: this.parseNumber(data.utiliseddebits),
      availableMargin: this.parseNumber(data.availablelimitmargin ?? data.net),
      todaysRealizedPnl: this.parseNumber(data.m2mrealized),
      unrealizedPnl: this.parseNumber(data.m2munrealized),
    };
  }

  private buildHeaders(jwtToken: string): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${jwtToken}`,
      'X-UserType': 'USER',
      'X-SourceID': 'WEB',
      'X-ClientLocalIP': getClientLocalIp(),
      'X-ClientPublicIP': getClientPublicIp(),
      'X-MACAddress': getClientMacAddress(),
      'X-PrivateKey': this.configService.angelOneApiKey,
    };
  }

  private parseNumber(
    value: string | number | null | undefined,
  ): number | null {
    if (value === undefined || value === null) {
      return null;
    }
    const numeric = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(numeric) ? numeric : null;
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
