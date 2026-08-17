import type { MarketDataService } from './market-data.service';
import { MarketDataController } from './market-data.controller';
import { MarketDataInstrument } from './models/market-data-instrument.model';
import { MarketDataConnectionState } from './models/market-data-connection-state.enum';
import { MarketDataProviderType } from './models/market-data-provider-type.enum';
import { Tick } from './models/tick.model';
import type { MarketDataHealth } from './models/market-data-health.model';
import type { AngelOneAuthService } from './angelone-auth/angelone-auth.service';
import type { AngelOneAuthHealth } from './angelone-auth/angelone-auth-health.model';

const NIFTY = new MarketDataInstrument('NSE_FNO', 'NIFTY24500CE', '49081');
const BANKNIFTY = new MarketDataInstrument(
  'NSE_FNO',
  'BANKNIFTY52000CE',
  '49082',
);

function buildTick(overrides: Partial<Tick> = {}): Tick {
  return new Tick(
    overrides.instrumentToken ?? '49081',
    overrides.tradingSymbol ?? 'NIFTY24500CE',
    overrides.exchange ?? 'NSE_FNO',
    overrides.lastPrice ?? 176.5,
    overrides.bid ?? 176.4,
    overrides.ask ?? 176.6,
    overrides.volume ?? 100,
    overrides.openInterest ?? 50,
    overrides.timestamp ?? new Date('2026-01-01T09:20:00.000Z'),
    overrides.sequenceNumber ?? 1,
  );
}

function buildHealth(
  overrides: Partial<MarketDataHealth> = {},
): MarketDataHealth {
  return {
    provider: MarketDataProviderType.ANGELONE.toLowerCase(),
    providerType: MarketDataProviderType.ANGELONE,
    state: MarketDataConnectionState.DISCONNECTED,
    connected: false,
    authenticated: false,
    lastTickAt: null,
    latencyMs: null,
    heartbeatAgeMs: null,
    subscriptionsCount: 0,
    ...overrides,
  };
}

function buildAngelOneAuthHealth(
  overrides: Partial<AngelOneAuthHealth> = {},
): AngelOneAuthHealth {
  return {
    configured: true,
    sessionStatus: 'VALID',
    expiresAt: null,
    feedReceived: true,
    consecutiveFailures: 0,
    ...overrides,
  };
}

describe('MarketDataController', () => {
  let marketDataService: jest.Mocked<
    Pick<
      MarketDataService,
      'getHealth' | 'getSubscribedInstruments' | 'getLastTick'
    >
  >;
  let angelOneAuthService: jest.Mocked<Pick<AngelOneAuthService, 'getHealth'>>;
  let controller: MarketDataController;

  beforeEach(() => {
    marketDataService = {
      getHealth: jest.fn(),
      getSubscribedInstruments: jest.fn().mockReturnValue([]),
      getLastTick: jest.fn().mockReturnValue(null),
    };
    angelOneAuthService = {
      getHealth: jest.fn().mockReturnValue(buildAngelOneAuthHealth()),
    };
    controller = new MarketDataController(
      marketDataService as unknown as MarketDataService,
      angelOneAuthService as unknown as AngelOneAuthService,
    );
  });

  it('reports DISCONNECTED/not-authenticated when the provider has never connected', () => {
    marketDataService.getHealth.mockReturnValue(buildHealth());

    const result = controller.health();

    expect(result.status).toBe('DISCONNECTED');
    expect(result.websocketConnected).toBe(false);
    expect(result.authenticated).toBe(false);
    expect(result.subscriptions).toEqual([]);
    expect(result.lastTickAt).toBeNull();
    expect(result.lastTickSymbol).toBeNull();
    expect(result.lastTickPrice).toBeNull();
  });

  it('reports DEGRADED (not authenticated) while merely RECONNECTING — a bare transport reconnect is never claimed as authenticated', () => {
    marketDataService.getHealth.mockReturnValue(
      buildHealth({
        state: MarketDataConnectionState.RECONNECTING,
        connected: false,
      }),
    );

    const result = controller.health();

    expect(result.status).toBe('DEGRADED');
    expect(result.authenticated).toBe(false);
  });

  it('reports HEALTHY/authenticated only once state is genuinely CONNECTED', () => {
    marketDataService.getHealth.mockReturnValue(
      buildHealth({
        state: MarketDataConnectionState.CONNECTED,
        connected: true,
        authenticated: true,
        heartbeatAgeMs: 1200,
        latencyMs: 40,
        subscriptionsCount: 1,
      }),
    );
    marketDataService.getSubscribedInstruments.mockReturnValue([NIFTY]);
    marketDataService.getLastTick.mockReturnValue(buildTick());

    const result = controller.health();

    expect(result.status).toBe('HEALTHY');
    expect(result.authenticated).toBe(true);
    expect(result.websocketConnected).toBe(true);
    expect(result.heartbeatAgeMs).toBe(1200);
    expect(result.latencyMs).toBe(40);
  });

  it('lists every subscribed instrument with its own last tick, never a fabricated one for an instrument with no data yet', () => {
    marketDataService.getHealth.mockReturnValue(
      buildHealth({
        state: MarketDataConnectionState.CONNECTED,
        connected: true,
      }),
    );
    marketDataService.getSubscribedInstruments.mockReturnValue([
      NIFTY,
      BANKNIFTY,
    ]);
    marketDataService.getLastTick.mockImplementation((token) =>
      token === '49081' ? buildTick() : null,
    );

    const result = controller.health();

    expect(result.subscriptions).toEqual([
      {
        instrumentToken: '49081',
        exchange: 'NSE_FNO',
        tradingSymbol: 'NIFTY24500CE',
        lastPrice: 176.5,
        lastTickAt: '2026-01-01T09:20:00.000Z',
      },
      {
        instrumentToken: '49082',
        exchange: 'NSE_FNO',
        tradingSymbol: 'BANKNIFTY52000CE',
        lastPrice: null,
        lastTickAt: null,
      },
    ]);
  });

  it('surfaces the single most recent tick across all subscriptions at the top level', () => {
    marketDataService.getHealth.mockReturnValue(
      buildHealth({
        state: MarketDataConnectionState.CONNECTED,
        connected: true,
      }),
    );
    marketDataService.getSubscribedInstruments.mockReturnValue([
      NIFTY,
      BANKNIFTY,
    ]);
    marketDataService.getLastTick.mockImplementation((token) =>
      token === '49081'
        ? buildTick({
            timestamp: new Date('2026-01-01T09:20:00.000Z'),
            lastPrice: 176.5,
          })
        : buildTick({
            instrumentToken: '49082',
            tradingSymbol: 'BANKNIFTY52000CE',
            timestamp: new Date('2026-01-01T09:25:00.000Z'),
            lastPrice: 512.75,
          }),
    );

    const result = controller.health();

    expect(result.lastTickSymbol).toBe('BANKNIFTY52000CE');
    expect(result.lastTickPrice).toBe(512.75);
    expect(result.lastTickAt).toBe('2026-01-01T09:25:00.000Z');
  });

  it('never includes provider credentials or secrets in the response shape', () => {
    marketDataService.getHealth.mockReturnValue(buildHealth());

    const result = controller.health();

    const serialized = JSON.stringify(result).toLowerCase();
    expect(serialized).not.toContain('token');
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('clientid');
  });
});
