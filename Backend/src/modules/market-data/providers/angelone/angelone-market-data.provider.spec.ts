import { Logger } from '@nestjs/common';
import type { ConfigService } from '@core/config/config.service';
import type { AngelOneAuthService } from '../../angelone-auth/angelone-auth.service';
import type { ReconnectOptions } from '../../models/reconnect-options.model';
import { MarketDataInstrument } from '../../models/market-data-instrument.model';
import { MarketDataConnectionState } from '../../models/market-data-connection-state.enum';
import { FakeTimerScheduler } from '../../testing/fake-timer-scheduler';
import { FakeClock } from '../../testing/fake-clock';
import type {
  IWebSocketClient,
  WebSocketCloseInfo,
} from '../websocket-client.interface';
import { AngelOneMarketDataProvider } from './angelone-market-data.provider';

const NIFTY = new MarketDataInstrument('NSE', 'NIFTY24500CE', '99926000');
const SENSEX_CE = new MarketDataInstrument('BSE', 'SENSEX77200CE', '857494');

function buildMode1Packet(
  token: string,
  lastPriceRupees: number,
  exchangeType = 1,
): ArrayBuffer {
  const buffer = new ArrayBuffer(51);
  const view = new DataView(buffer);
  view.setUint8(0, 1);
  view.setUint8(1, exchangeType);
  const tokenBytes = new TextEncoder().encode(token);
  new Uint8Array(buffer, 2, 25).set(tokenBytes.slice(0, 25));
  view.setBigInt64(27, 1n, true);
  view.setBigInt64(35, BigInt(Date.now()), true);
  view.setBigInt64(43, BigInt(Math.round(lastPriceRupees * 100)), true);
  return buffer;
}

class FakeWebSocketClient implements IWebSocketClient {
  open = false;
  sentMessages: string[] = [];
  connectUrls: string[] = [];
  connectHeaders: (Record<string, string> | undefined)[] = [];
  shouldFailConnect = false;

  private messageHandler: ((data: string | ArrayBuffer) => void) | null = null;
  private openHandler: (() => void) | null = null;
  private closeHandler: ((info: WebSocketCloseInfo) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;

  connect(url: string, headers?: Record<string, string>): Promise<void> {
    this.connectUrls.push(url);
    this.connectHeaders.push(headers);
    if (this.shouldFailConnect) {
      this.shouldFailConnect = false;
      const error = new Error('connect failed');
      this.errorHandler?.(error);
      return Promise.reject(error);
    }
    this.open = true;
    this.openHandler?.();
    return Promise.resolve();
  }

  disconnect(): Promise<void> {
    this.open = false;
    return Promise.resolve();
  }

  send(data: string): void {
    if (!this.open) {
      throw new Error('WebSocket is not open');
    }
    this.sentMessages.push(data);
  }

  isOpen(): boolean {
    return this.open;
  }

  onMessage(handler: (data: string | ArrayBuffer) => void): void {
    this.messageHandler = handler;
  }

  onOpen(handler: () => void): void {
    this.openHandler = handler;
  }

  onClose(handler: (info: WebSocketCloseInfo) => void): void {
    this.closeHandler = handler;
  }

  onError(handler: (error: Error) => void): void {
    this.errorHandler = handler;
  }

  simulateMessage(data: string | ArrayBuffer): void {
    this.messageHandler?.(data);
  }

  simulateUnexpectedClose(): void {
    this.open = false;
    this.closeHandler?.({ code: 1006, reason: 'abnormal closure' });
  }
}

function createConfigService(): ConfigService {
  return {
    angelOneApiKey: 'API_KEY_1',
    angelOneClientCode: 'CLIENT1',
  } as unknown as ConfigService;
}

function createAngelOneAuthService(
  overrides: Partial<AngelOneAuthService> = {},
): AngelOneAuthService {
  return {
    getSession: () =>
      Promise.resolve({
        jwtToken: 'jwt-token-value',
        feedToken: 'feed-token-value',
        refreshToken: 'refresh-token-value',
        expiresAt: new Date(Date.now() + 3600_000),
      }),
    handleAuthenticationFailure: () => undefined,
    ...overrides,
  } as unknown as AngelOneAuthService;
}

function reconnectOptions(
  overrides: Partial<ReconnectOptions> = {},
): ReconnectOptions {
  return {
    baseDelayMs: 100,
    maxDelayMs: 1_000,
    maxRetries: 3,
    jitterRatio: 0,
    heartbeatTimeoutMs: 5_000,
    heartbeatCheckIntervalMs: 1_000,
    ...overrides,
  };
}

describe('AngelOneMarketDataProvider', () => {
  let wsClient: FakeWebSocketClient;
  let scheduler: FakeTimerScheduler;
  let provider: AngelOneMarketDataProvider;

  beforeEach(() => {
    wsClient = new FakeWebSocketClient();
    scheduler = new FakeTimerScheduler();
    provider = new AngelOneMarketDataProvider(
      createAngelOneAuthService(),
      createConfigService(),
      wsClient,
      reconnectOptions(),
      scheduler,
      new FakeClock(),
    );
  });

  it('connects to the Angel One WS URL with the required auth headers', async () => {
    await provider.connect();

    expect(wsClient.connectUrls).toHaveLength(1);
    expect(wsClient.connectUrls[0]).toBe(
      'wss://smartapisocket.angelone.in/smart-stream',
    );
    expect(wsClient.connectHeaders[0]).toEqual({
      Authorization: 'jwt-token-value',
      'x-api-key': 'API_KEY_1',
      'x-client-code': 'CLIENT1',
      'x-feed-token': 'feed-token-value',
    });
  });

  it('sends the raw JWT (not "Bearer <jwt>") in the Authorization header — SmartWebSocketV2 differs from REST here', async () => {
    await provider.connect();

    expect(wsClient.connectHeaders[0]?.Authorization).toBe('jwt-token-value');
    expect(wsClient.connectHeaders[0]?.Authorization).not.toContain('Bearer');
  });

  it('sends the feed token exactly as received from AngelOneAuthService', async () => {
    await provider.connect();

    expect(wsClient.connectHeaders[0]?.['x-feed-token']).toBe(
      'feed-token-value',
    );
    expect(wsClient.isOpen()).toBe(true);
  });

  it('goes CONNECTING -> AUTHENTICATING -> CONNECTED (transport open, no tick yet) — never LIVE on a bare transport-level open', async () => {
    const states: MarketDataConnectionState[] = [];
    provider.onConnectionStateChange((state) => states.push(state));

    await provider.connect();

    expect(states).toEqual([
      MarketDataConnectionState.CONNECTING,
      MarketDataConnectionState.AUTHENTICATING,
      MarketDataConnectionState.CONNECTED,
    ]);
    // isConnected() means "transport open" (CONNECTED or LIVE) — a
    // separate signal from "genuinely live" (state === LIVE).
    expect(provider.isConnected()).toBe(true);
    expect(states).not.toContain(MarketDataConnectionState.LIVE);
  });

  it('transitions CONNECTED -> LIVE only once a real tick frame is successfully parsed', async () => {
    const states: MarketDataConnectionState[] = [];
    provider.onConnectionStateChange((state) => states.push(state));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildMode1Packet('99926000', 123.45));

    expect(states).toEqual([
      MarketDataConnectionState.CONNECTING,
      MarketDataConnectionState.AUTHENTICATING,
      MarketDataConnectionState.CONNECTED,
      MarketDataConnectionState.LIVE,
    ]);
    expect(provider.isConnected()).toBe(true);
  });

  it('a malformed frame received while CONNECTED does not transition to LIVE', async () => {
    const states: MarketDataConnectionState[] = [];
    provider.onConnectionStateChange((state) => states.push(state));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(new ArrayBuffer(2));

    expect(states).not.toContain(MarketDataConnectionState.LIVE);
  });

  it('resets to CONNECTED (not LIVE) on reconnect, requiring a fresh tick to become LIVE again', async () => {
    const states: MarketDataConnectionState[] = [];
    await provider.connect();
    await provider.subscribe([NIFTY]);
    wsClient.simulateMessage(buildMode1Packet('99926000', 123.45));
    expect(provider.isConnected()).toBe(true);

    provider.onConnectionStateChange((state) => states.push(state));
    wsClient.simulateUnexpectedClose();
    scheduler.fireAllTimeouts();
    await Promise.resolve();
    await Promise.resolve();

    // Reconnected (transport open again) but not yet LIVE until a fresh
    // tick arrives on the new connection.
    expect(states).toContain(MarketDataConnectionState.RECONNECTING);
    expect(states).toContain(MarketDataConnectionState.CONNECTED);
    expect(states[states.length - 1]).not.toBe(MarketDataConnectionState.LIVE);

    wsClient.simulateMessage(buildMode1Packet('99926000', 130));
    expect(states[states.length - 1]).toBe(MarketDataConnectionState.LIVE);
  });

  it('subscribing before connect just tracks the instrument, sending nothing', async () => {
    await provider.subscribe([NIFTY]);
    expect(wsClient.sentMessages).toHaveLength(0);
  });

  it('subscribing while connected sends a Mode-1 subscribe frame grouped by exchangeType', async () => {
    await provider.connect();
    await provider.subscribe([NIFTY]);

    expect(wsClient.sentMessages).toHaveLength(1);
    const frame = JSON.parse(wsClient.sentMessages[0]) as {
      action: number;
      params: {
        mode: number;
        tokenList: { exchangeType: number; tokens: string[] }[];
      };
    };
    expect(frame.action).toBe(1);
    expect(frame.params.mode).toBe(1);
    expect(frame.params.tokenList).toEqual([
      { exchangeType: 1, tokens: ['99926000'] },
    ]);
  });

  it('subscribing to multiple instruments across exchanges sends one frame per exchangeType group', async () => {
    await provider.connect();
    await provider.subscribe([NIFTY, SENSEX_CE]);

    expect(wsClient.sentMessages).toHaveLength(2);
    const groups = wsClient.sentMessages.map(
      (m) =>
        (JSON.parse(m) as { params: { tokenList: { exchangeType: number }[] } })
          .params.tokenList[0].exchangeType,
    );
    expect(groups.sort()).toEqual([1, 3]);
  });

  it('unsubscribing while connected sends an unsubscribe frame (action 0)', async () => {
    await provider.connect();
    await provider.subscribe([NIFTY]);
    await provider.unsubscribe(['99926000']);

    const frame = JSON.parse(wsClient.sentMessages[1]) as { action: number };
    expect(frame.action).toBe(0);
  });

  it('receiving a well-formed tick frame invokes the heartbeat handler', async () => {
    const heartbeats: number[] = [];
    provider.onHeartbeat(() => heartbeats.push(1));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildMode1Packet('99926000', 123.45));

    expect(heartbeats).toHaveLength(1);
  });

  it('sends periodic "ping" text frames while connected', async () => {
    await provider.connect();

    scheduler.fireAllIntervals();

    expect(wsClient.sentMessages).toContain('ping');
  });

  it('stops the periodic ping once disconnected', async () => {
    await provider.connect();
    await provider.disconnect();

    expect(scheduler.pendingIntervalCount()).toBe(0);
  });

  it('receiving a well-formed tick invokes the tick handler with a normalized Tick', async () => {
    const ticks: { instrumentToken: string; lastPrice: number }[] = [];
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildMode1Packet('99926000', 123.45));

    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toEqual(
      expect.objectContaining({
        instrumentToken: '99926000',
        lastPrice: expect.closeTo(123.45, 2),
      }),
    );
  });

  it('logs angelone.market_data.first_tick_received exactly once per instrument, with only the required fields', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildMode1Packet('99926000', 100));
    wsClient.simulateMessage(buildMode1Packet('99926000', 101));

    const firstTickLogs = logSpy.mock.calls.filter(([message]) =>
      String(message).includes('angelone.market_data.first_tick_received'),
    );
    expect(firstTickLogs).toHaveLength(1);
    const logged = JSON.parse(String(firstTickLogs[0][0])) as Record<
      string,
      unknown
    >;
    expect(logged).toEqual({
      event: 'angelone.market_data.first_tick_received',
      instrumentToken: '99926000',
      exchange: 'NSE',
      tradingSymbol: 'NIFTY24500CE',
      lastPrice: 100,
      timestamp: expect.any(String),
    });

    logSpy.mockRestore();
  });

  it('silently drops a malformed or non-binary frame without crashing', async () => {
    const ticks: unknown[] = [];
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage('not binary');
    wsClient.simulateMessage(new ArrayBuffer(2));

    expect(ticks).toHaveLength(0);
  });

  it('drops a tick for a token that was never subscribed', async () => {
    const ticks: unknown[] = [];
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildMode1Packet('unsubscribed-token', 1));

    expect(ticks).toHaveLength(0);
  });

  describe('reconnection', () => {
    it('automatically reconnects and resubscribes after an unexpected close', async () => {
      await provider.connect();
      await provider.subscribe([NIFTY]);
      wsClient.sentMessages = [];

      wsClient.simulateUnexpectedClose();
      expect(scheduler.pendingTimeoutCount()).toBe(1);

      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();

      expect(wsClient.connectUrls).toHaveLength(2);
      expect(wsClient.isOpen()).toBe(true);
      expect(wsClient.sentMessages.some((m) => m.includes('99926000'))).toBe(
        true,
      );
    });

    it('calls AngelOneAuthService.handleAuthenticationFailure when the transport drops before ever proving itself live', async () => {
      const handleAuthenticationFailure = jest.fn();
      const authedProvider = new AngelOneMarketDataProvider(
        createAngelOneAuthService({ handleAuthenticationFailure }),
        createConfigService(),
        wsClient,
        reconnectOptions(),
        scheduler,
        new FakeClock(),
      );
      await authedProvider.connect();

      wsClient.simulateUnexpectedClose();

      expect(handleAuthenticationFailure).toHaveBeenCalledTimes(1);
    });

    it('does NOT call handleAuthenticationFailure when a genuinely live connection later drops', async () => {
      const handleAuthenticationFailure = jest.fn();
      const authedProvider = new AngelOneMarketDataProvider(
        createAngelOneAuthService({ handleAuthenticationFailure }),
        createConfigService(),
        wsClient,
        reconnectOptions(),
        scheduler,
        new FakeClock(),
      );
      await authedProvider.connect();
      await authedProvider.subscribe([NIFTY]);
      wsClient.simulateMessage(buildMode1Packet('99926000', 100));
      expect(authedProvider.isConnected()).toBe(true);

      wsClient.simulateUnexpectedClose();

      expect(handleAuthenticationFailure).not.toHaveBeenCalled();
    });

    it('does not reconnect on a close that happens during the initial connect attempt', async () => {
      wsClient.shouldFailConnect = true;
      await expect(provider.connect()).rejects.toThrow();

      expect(scheduler.pendingTimeoutCount()).toBe(0);
    });

    it('does not reconnect after an intentional disconnect()', async () => {
      await provider.connect();
      await provider.disconnect();

      wsClient.simulateUnexpectedClose();

      expect(scheduler.pendingTimeoutCount()).toBe(0);
    });

    it('gives up after exceeding maxRetries and settles as DISCONNECTED', async () => {
      const limitedProvider = new AngelOneMarketDataProvider(
        createAngelOneAuthService(),
        createConfigService(),
        wsClient,
        reconnectOptions({ maxRetries: 1 }),
        scheduler,
        new FakeClock(),
      );
      await limitedProvider.connect();

      wsClient.simulateUnexpectedClose();
      wsClient.shouldFailConnect = true;
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();

      expect(limitedProvider.isConnected()).toBe(false);
    });

    it('resets the backoff counter once a real tick is received, so a connection that later drops after being genuinely live gets a fresh retry budget', async () => {
      const limitedProvider = new AngelOneMarketDataProvider(
        createAngelOneAuthService(),
        createConfigService(),
        wsClient,
        reconnectOptions({ maxRetries: 1 }),
        scheduler,
        new FakeClock(),
      );
      await limitedProvider.connect();
      await limitedProvider.subscribe([NIFTY]);

      wsClient.simulateUnexpectedClose();
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();
      expect(wsClient.isOpen()).toBe(true);

      wsClient.simulateMessage(buildMode1Packet('99926000', 123.45));
      expect(limitedProvider.isConnected()).toBe(true);

      wsClient.simulateUnexpectedClose();
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();

      expect(wsClient.isOpen()).toBe(true);
    });
  });
});
