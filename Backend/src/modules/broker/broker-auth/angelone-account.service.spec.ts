import { AngelOneAccountService } from './angelone-account.service';
import { BrokerSession } from './entities/broker-session.entity';
import { BrokerToken } from './value-objects/broker-token.vo';
import type { ConfigService } from '@core/config/config.service';
import type { IBrokerHttpClient } from './interfaces/broker-http-client.interface';

function createConfigService(): ConfigService {
  return { angelOneApiKey: 'API_KEY_1' } as unknown as ConfigService;
}

function createSession(): BrokerSession {
  return new BrokerSession(
    'CLIENT1',
    new BrokerToken('jwt-token-value'),
    new Date(),
    new Date(Date.now() + 3_600_000),
  );
}

describe('AngelOneAccountService', () => {
  let httpClient: jest.Mocked<IBrokerHttpClient>;
  let service: AngelOneAccountService;

  beforeEach(() => {
    httpClient = { request: jest.fn() };
    service = new AngelOneAccountService(createConfigService(), httpClient);
  });

  it('maps a valid getRMS response into the broker-agnostic summary shape', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: {
        status: true,
        data: {
          net: '40000',
          availablecash: '50000',
          availablelimitmargin: '40000',
          utiliseddebits: '10000',
          m2mrealized: '250',
          m2munrealized: '-75',
        },
      },
    });

    const summary = await service.getAccountSummary(createSession());

    expect(summary.availableBalance).toBe(50000);
    expect(summary.usedMargin).toBe(10000);
    expect(summary.availableMargin).toBe(40000);
    expect(summary.todaysRealizedPnl).toBe(250);
    expect(summary.unrealizedPnl).toBe(-75);
  });

  it('calls the getRMS endpoint with a Bearer authorization header', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { status: true, data: {} },
    });

    await service.getAccountSummary(createSession());

    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: 'https://apiconnect.angelone.in/rest/secure/angelbroking/user/v1/getRMS',
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-token-value',
        }),
      }),
    );
  });

  it('returns an all-null summary (never fabricated zeros) when the response has no usable data', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { status: false },
    });

    const summary = await service.getAccountSummary(createSession());

    expect(summary.availableBalance).toBeNull();
    expect(summary.usedMargin).toBeNull();
    expect(summary.availableMargin).toBeNull();
    expect(summary.todaysRealizedPnl).toBeNull();
    expect(summary.unrealizedPnl).toBeNull();
  });

  it('never includes the JWT or API key in the response mapping (safety spot-check)', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { status: true, data: { availablecash: '1000' } },
    });

    const summary = await service.getAccountSummary(createSession());

    expect(JSON.stringify(summary)).not.toContain('jwt-token-value');
    expect(JSON.stringify(summary)).not.toContain('API_KEY_1');
  });
});
