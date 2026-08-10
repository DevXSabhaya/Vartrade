import { DhanAccountService } from './dhan-account.service';
import { BrokerSession } from './entities/broker-session.entity';
import { BrokerToken } from './value-objects/broker-token.vo';
import type { ConfigService } from '@core/config/config.service';
import type { IBrokerHttpClient } from './interfaces/broker-http-client.interface';

const REST_BASE_URL = 'https://api.dhan.invalid/v2';

function buildSession(): BrokerSession {
  return new BrokerSession(
    'C123',
    new BrokerToken('access-token-value'),
    new Date(),
    new Date(Date.now() + 3600_000),
  );
}

describe('DhanAccountService', () => {
  let httpClient: jest.Mocked<IBrokerHttpClient>;
  let configService: ConfigService;
  let service: DhanAccountService;

  beforeEach(() => {
    httpClient = { request: jest.fn() };
    configService = { dhanRestUrl: REST_BASE_URL } as ConfigService;
    service = new DhanAccountService(configService, httpClient);
  });

  it('maps every fund-limit field it can parse, never fabricating a value Dhan did not return', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: {
        dhanClientId: 'C123',
        sodLimit: 50000,
        availableBalance: 45000.5,
        utilizedAmount: 2000,
        withdrawableBalance: 48000,
      },
    });

    const summary = await service.getFundsSummary(buildSession());

    expect(summary).toEqual({
      availableBalance: 45000.5,
      usedMargin: 2000,
      availableMargin: 48000,
      todaysRealizedPnl: null,
      unrealizedPnl: null,
    });
  });

  it("reads the typo'd availabelBalance field when that is what Dhan returns", async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { sodLimit: 50000, availabelBalance: 45000.5 },
    });

    const summary = await service.getFundsSummary(buildSession());

    expect(summary.availableBalance).toBe(45000.5);
  });

  it('falls back to availableBalance when withdrawableBalance is missing', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { sodLimit: 50000, availableBalance: 50000 },
    });

    const summary = await service.getFundsSummary(buildSession());

    expect(summary.availableMargin).toBe(50000);
  });

  it('returns every field as null (never zero or fabricated) when Dhan returns no usable data', async () => {
    httpClient.request.mockResolvedValue({ status: 200, body: {} });

    const summary = await service.getFundsSummary(buildSession());

    expect(summary).toEqual({
      availableBalance: null,
      usedMargin: null,
      availableMargin: null,
      todaysRealizedPnl: null,
      unrealizedPnl: null,
    });
  });

  it('sends the session access-token header on the fund-limit request', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { sodLimit: 0 },
    });

    await service.getFundsSummary(buildSession());

    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: `${REST_BASE_URL}/fundlimit`,
        headers: expect.objectContaining({
          'access-token': 'access-token-value',
        }),
      }),
    );
  });

  describe('getPositionsPnl', () => {
    it('sums realizedProfit/unrealizedProfit across every returned position', async () => {
      httpClient.request.mockResolvedValue({
        status: 200,
        body: [
          { realizedProfit: 100, unrealizedProfit: -20 },
          { realizedProfit: 50, unrealizedProfit: 30 },
        ],
      });

      const pnl = await service.getPositionsPnl(buildSession());

      expect(pnl).toEqual({ realizedPnl: 150, unrealizedPnl: 10 });
    });

    it('returns zero (a real value, not unknown) for an account with no open or closed-today positions', async () => {
      httpClient.request.mockResolvedValue({ status: 200, body: [] });

      const pnl = await service.getPositionsPnl(buildSession());

      expect(pnl).toEqual({ realizedPnl: 0, unrealizedPnl: 0 });
    });

    it('returns null (never zero or fabricated) when Dhan does not return an array', async () => {
      httpClient.request.mockResolvedValue({ status: 200, body: {} });

      const pnl = await service.getPositionsPnl(buildSession());

      expect(pnl).toEqual({ realizedPnl: null, unrealizedPnl: null });
    });

    it('returns null on a request failure rather than throwing or fabricating a value', async () => {
      httpClient.request.mockRejectedValue(new Error('network error'));

      const pnl = await service.getPositionsPnl(buildSession());

      expect(pnl).toEqual({ realizedPnl: null, unrealizedPnl: null });
    });

    it("requests DhanHQ's real /positions endpoint with the session access token", async () => {
      httpClient.request.mockResolvedValue({ status: 200, body: [] });

      await service.getPositionsPnl(buildSession());

      expect(httpClient.request).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'GET',
          url: `${REST_BASE_URL}/positions`,
          headers: expect.objectContaining({
            'access-token': 'access-token-value',
          }),
        }),
      );
    });
  });

  describe('getAccountSummary', () => {
    it('merges funds and positions P&L into one summary', async () => {
      httpClient.request
        .mockResolvedValueOnce({
          status: 200,
          body: { sodLimit: 1000, availableBalance: 900, utilizedAmount: 100 },
        })
        .mockResolvedValueOnce({
          status: 200,
          body: [{ realizedProfit: 200, unrealizedProfit: -50 }],
        });

      const summary = await service.getAccountSummary(buildSession());

      expect(summary).toEqual({
        availableBalance: 900,
        usedMargin: 100,
        availableMargin: 900,
        todaysRealizedPnl: 200,
        unrealizedPnl: -50,
      });
    });

    it('still returns real funds data with null P&L when the positions fetch fails — one failure never hides data that did succeed', async () => {
      httpClient.request
        .mockResolvedValueOnce({
          status: 200,
          body: { sodLimit: 1000, availableBalance: 900 },
        })
        .mockRejectedValueOnce(new Error('positions endpoint down'));

      const summary = await service.getAccountSummary(buildSession());

      expect(summary.availableBalance).toBe(900);
      expect(summary.todaysRealizedPnl).toBeNull();
      expect(summary.unrealizedPnl).toBeNull();
    });
  });
});
