import { Logger } from '@nestjs/common';
import type { ConfigService } from '@core/config/config.service';
import { MarketDataCredentialProvider } from '../../market-data-credential.provider';
import type { ReconnectOptions } from '../../models/reconnect-options.model';
import { MarketDataInstrument } from '../../models/market-data-instrument.model';
import { MarketDataConnectionState } from '../../models/market-data-connection-state.enum';
import { FakeTimerScheduler } from '../../testing/fake-timer-scheduler';
import { FakeClock } from '../../testing/fake-clock';
import type {
  IWebSocketClient,
  WebSocketCloseInfo,
} from '../websocket-client.interface';
import { DhanMarketDataProvider } from './dhan-market-data.provider';
import type { DhanAuthService } from '../../dhan-auth/dhan-auth.service';
import {
  DHAN_FEED_RESPONSE_CODE_FULL,
  DHAN_FEED_RESPONSE_CODE_OI,
} from './dhan-market-data.constants';

const NIFTY = new MarketDataInstrument('NSE_FNO', 'NIFTY24500CE', '49081');

function buildFullPacket(securityId: number, lastPrice: number): ArrayBuffer {
  const buffer = new ArrayBuffer(8 + 54);
  const view = new DataView(buffer);
  view.setUint8(0, DHAN_FEED_RESPONSE_CODE_FULL);
  view.setInt16(1, buffer.byteLength, true);
  view.setUint8(3, 2);
  view.setInt32(4, securityId, true);
  view.setFloat32(8, lastPrice, true);
  return buffer;
}

function buildOiPacket(securityId: number, oi: number): ArrayBuffer {
  const buffer = new ArrayBuffer(12);
  const view = new DataView(buffer);
  view.setUint8(0, DHAN_FEED_RESPONSE_CODE_OI);
  view.setInt16(1, buffer.byteLength, true);
  view.setUint8(3, 2);
  view.setInt32(4, securityId, true);
  view.setInt32(8, oi, true);
  return buffer;
}

class FakeWebSocketClient implements IWebSocketClient {
  open = false;
  sentMessages: string[] = [];
  connectUrls: string[] = [];
  shouldFailConnect = false;

  private messageHandler: ((data: string | ArrayBuffer) => void) | null = null;
  private openHandler: (() => void) | null = null;
  private closeHandler: ((info: WebSocketCloseInfo) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;

  connect(url: string): Promise<void> {
    this.connectUrls.push(url);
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

function createCredentialProvider(): MarketDataCredentialProvider {
  return {
    hasCredentials: () => true,
    getCredentials: () =>
      Promise.resolve({
        clientId: 'CLIENT1',
        accessToken: 'access-token-value',
      }),
    getDiagnostics: () => ({
      clientIdConfigured: true,
      tokenConfigured: true,
      tokenLength: 'access-token-value'.length,
      tokenPrefix: 'acce',
      tokenSuffix: 'alue',
    }),
  } as unknown as MarketDataCredentialProvider;
}

function createConfigService(): ConfigService {
  return {
    dhanWsUrl: 'wss://api-feed.dhan.co',
    dhanClientId: 'CLIENT1',
  } as unknown as ConfigService;
}

function createDhanAuthService(
  overrides: Partial<DhanAuthService> = {},
): DhanAuthService {
  return {
    isTotpAuthConfigured: () => false,
    getValidAccessToken: () => Promise.resolve('access-token-value'),
    renewIfRequired: () => Promise.resolve(false),
    handleAuthenticationFailure: () => undefined,
    ...overrides,
  } as unknown as DhanAuthService;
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

describe('DhanMarketDataProvider', () => {
  let wsClient: FakeWebSocketClient;
  let scheduler: FakeTimerScheduler;
  let provider: DhanMarketDataProvider;

  beforeEach(() => {
    wsClient = new FakeWebSocketClient();
    scheduler = new FakeTimerScheduler();
    provider = new DhanMarketDataProvider(
      createCredentialProvider(),
      createConfigService(),
      createDhanAuthService(),
      wsClient,
      reconnectOptions(),
      scheduler,
      new FakeClock(),
    );
  });

  it('connects using the credential provider access token, client id, and version/authType query params', async () => {
    await provider.connect();

    expect(wsClient.connectUrls).toHaveLength(1);
    const url = new URL(wsClient.connectUrls[0]);
    expect(url.searchParams.get('clientId')).toBe('CLIENT1');
    expect(url.searchParams.get('token')).toBe('access-token-value');
    expect(url.searchParams.get('version')).toBe('2');
    expect(url.searchParams.get('authType')).toBe('2');
    // Transport-level only — see the "CONNECTING -> CONNECTED" test below
    // for why `isConnected()` itself stays false until real Dhan data
    // proves the connection genuinely authenticated.
    expect(wsClient.isOpen()).toBe(true);
  });

  it('reads the WebSocket URL from ConfigService.dhanWsUrl, not a hardcoded constant', async () => {
    const customConfig = {
      dhanWsUrl: 'wss://custom-feed.example.invalid',
    } as unknown as ConfigService;
    const customProvider = new DhanMarketDataProvider(
      createCredentialProvider(),
      customConfig,
      createDhanAuthService(),
      wsClient,
      reconnectOptions(),
      scheduler,
      new FakeClock(),
    );

    await customProvider.connect();

    expect(
      wsClient.connectUrls[0].startsWith('wss://custom-feed.example.invalid'),
    ).toBe(true);
  });

  it('stays CONNECTING (never CONNECTED) on a bare transport-level open — only a real Dhan data frame proves genuine authentication', async () => {
    const states: MarketDataConnectionState[] = [];
    provider.onConnectionStateChange((state) => states.push(state));

    await provider.connect();

    expect(states).toEqual([MarketDataConnectionState.CONNECTING]);
    expect(provider.isConnected()).toBe(false);
  });

  it('transitions CONNECTING -> CONNECTED only once a real Dhan data frame arrives', async () => {
    const states: MarketDataConnectionState[] = [];
    provider.onConnectionStateChange((state) => states.push(state));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildFullPacket(49081, 123.45));

    expect(states).toEqual([
      MarketDataConnectionState.CONNECTING,
      MarketDataConnectionState.CONNECTED,
    ]);
    expect(provider.isConnected()).toBe(true);
  });

  it('subscribing before connect just tracks the instrument, sending nothing', async () => {
    await provider.subscribe([NIFTY]);
    expect(wsClient.sentMessages).toHaveLength(0);
  });

  it('subscribing while connected sends a Full-packet subscribe frame with the security id list', async () => {
    await provider.connect();
    await provider.subscribe([NIFTY]);

    expect(wsClient.sentMessages).toHaveLength(1);
    const frame = JSON.parse(wsClient.sentMessages[0]) as {
      RequestCode: number;
      InstrumentList: { ExchangeSegment: string; SecurityId: string }[];
    };
    expect(frame.RequestCode).toBe(21);
    expect(frame.InstrumentList).toEqual([
      { ExchangeSegment: 'NSE_FNO', SecurityId: '49081' },
    ]);
  });

  it('unsubscribing while connected sends an unsubscribe frame', async () => {
    await provider.connect();
    await provider.subscribe([NIFTY]);
    await provider.unsubscribe(['49081']);

    const frame = JSON.parse(wsClient.sentMessages[1]) as {
      RequestCode: number;
    };
    expect(frame.RequestCode).toBe(22);
  });

  it('receiving any well-formed binary tick frame invokes the heartbeat handler', async () => {
    const heartbeats: number[] = [];
    provider.onHeartbeat(() => heartbeats.push(1));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildFullPacket(49081, 123.45));

    expect(heartbeats).toHaveLength(1);
  });

  it('fires a periodic heartbeat as long as the socket stays open, even with zero ticks — Dhan has no app-level ping/pong to rely on instead', async () => {
    const heartbeats: number[] = [];
    provider.onHeartbeat(() => heartbeats.push(1));
    await provider.connect();

    scheduler.fireAllIntervals();

    expect(heartbeats.length).toBeGreaterThan(0);
  });

  it('stops the periodic heartbeat once disconnected', async () => {
    await provider.connect();
    await provider.disconnect();

    expect(scheduler.pendingIntervalCount()).toBe(0);
  });

  it('logs a throttled market_data.dhan.tick_received diagnostic — at most once per instrument per throttle window', async () => {
    const debugSpy = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    const clock = new FakeClock();
    const throttledProvider = new DhanMarketDataProvider(
      createCredentialProvider(),
      createConfigService(),
      createDhanAuthService(),
      wsClient,
      reconnectOptions(),
      scheduler,
      clock,
    );
    await throttledProvider.connect();
    await throttledProvider.subscribe([NIFTY]);
    debugSpy.mockClear();

    wsClient.simulateMessage(buildFullPacket(49081, 100));
    wsClient.simulateMessage(buildFullPacket(49081, 101));
    wsClient.simulateMessage(buildFullPacket(49081, 102));

    const tickReceivedCalls = debugSpy.mock.calls.filter(([message]) =>
      String(message).includes('market_data.dhan.tick_received'),
    );
    expect(tickReceivedCalls).toHaveLength(1);
    expect(String(tickReceivedCalls[0][0])).toContain('"securityId":"49081"');

    clock.advanceBy(6_000);
    wsClient.simulateMessage(buildFullPacket(49081, 103));

    const tickReceivedCallsAfter = debugSpy.mock.calls.filter(([message]) =>
      String(message).includes('market_data.dhan.tick_received'),
    );
    expect(tickReceivedCallsAfter).toHaveLength(2);

    debugSpy.mockRestore();
  });

  it('an OI-only packet (code 5) counts as a heartbeat but never produces a Tick — it has no real last-traded price', async () => {
    const heartbeats: number[] = [];
    const ticks: unknown[] = [];
    provider.onHeartbeat(() => heartbeats.push(1));
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildOiPacket(49081, 55000));

    expect(heartbeats).toHaveLength(1);
    expect(ticks).toHaveLength(0);
  });

  it('receiving a well-formed Full-packet tick invokes the tick handler with a normalized Tick', async () => {
    const ticks: { instrumentToken: string; lastPrice: number }[] = [];
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildFullPacket(49081, 123.45));

    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toEqual(
      expect.objectContaining({
        instrumentToken: '49081',
        lastPrice: expect.closeTo(123.45, 2),
      }),
    );
  });

  it('silently drops a malformed or non-binary frame', async () => {
    const ticks: unknown[] = [];
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage('not binary');
    wsClient.simulateMessage(new ArrayBuffer(2));

    expect(ticks).toHaveLength(0);
  });

  it('drops a tick for a security id that was never subscribed', async () => {
    const ticks: unknown[] = [];
    provider.onTick((tick) => ticks.push(tick));
    await provider.connect();
    await provider.subscribe([NIFTY]);

    wsClient.simulateMessage(buildFullPacket(999999, 1));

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
      expect(wsClient.sentMessages.some((m) => m.includes('49081'))).toBe(true);
    });

    it('calls DhanAuthService.handleAuthenticationFailure when the transport drops before ever proving itself authenticated', async () => {
      const handleAuthenticationFailure = jest.fn();
      const authedProvider = new DhanMarketDataProvider(
        createCredentialProvider(),
        createConfigService(),
        createDhanAuthService({ handleAuthenticationFailure }),
        wsClient,
        reconnectOptions(),
        scheduler,
        new FakeClock(),
      );
      await authedProvider.connect();
      // Never sent a real Dhan data frame, so `state` never reached
      // CONNECTED — this must read as a likely bad/expired token.

      wsClient.simulateUnexpectedClose();

      expect(handleAuthenticationFailure).toHaveBeenCalledTimes(1);
    });

    it('does NOT call handleAuthenticationFailure when a genuinely live connection later drops', async () => {
      const handleAuthenticationFailure = jest.fn();
      const authedProvider = new DhanMarketDataProvider(
        createCredentialProvider(),
        createConfigService(),
        createDhanAuthService({ handleAuthenticationFailure }),
        wsClient,
        reconnectOptions(),
        scheduler,
        new FakeClock(),
      );
      await authedProvider.connect();
      await authedProvider.subscribe([NIFTY]);
      wsClient.simulateMessage(buildFullPacket(49081, 100));
      expect(authedProvider.isConnected()).toBe(true);

      wsClient.simulateUnexpectedClose();

      expect(handleAuthenticationFailure).not.toHaveBeenCalled();
    });

    it('proactively renews and reconnects-with-resubscribe when DhanAuthService.renewIfRequired reports a token change', async () => {
      const renewIfRequired = jest.fn().mockResolvedValue(true);
      const authedProvider = new DhanMarketDataProvider(
        createCredentialProvider(),
        createConfigService(),
        createDhanAuthService({
          isTotpAuthConfigured: () => true,
          renewIfRequired,
        }),
        wsClient,
        reconnectOptions(),
        scheduler,
        new FakeClock(),
      );
      await authedProvider.connect();
      await authedProvider.subscribe([NIFTY]);
      wsClient.simulateMessage(buildFullPacket(49081, 100));
      wsClient.sentMessages = [];
      const connectCountBefore = wsClient.connectUrls.length;

      // Fire the proactive-renewal interval registered by startAuthRenewalTimer.
      scheduler.fireAllIntervals();
      // The renewal -> reconnect -> resubscribe chain crosses several real
      // await boundaries (renewIfRequired, wsClient.disconnect, connect,
      // wsClient.connect) — flush enough microtask ticks for all of them.
      for (let i = 0; i < 10; i += 1) {
        await Promise.resolve();
      }

      expect(renewIfRequired).toHaveBeenCalled();
      expect(wsClient.connectUrls.length).toBeGreaterThan(connectCountBefore);
      // Resubscribed the previously-tracked instrument on the fresh connection.
      expect(wsClient.sentMessages.some((m) => m.includes('49081'))).toBe(true);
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

    it('does not reset the backoff counter on a bare transport-level reconnect that never receives real Dhan data — an invalid/expired access token is rejected by Dhan on every attempt, so this must eventually give up instead of looping forever', async () => {
      const limitedProvider = new DhanMarketDataProvider(
        createCredentialProvider(),
        createConfigService(),
        createDhanAuthService(),
        wsClient,
        reconnectOptions({ maxRetries: 1 }),
        scheduler,
        new FakeClock(),
      );
      await limitedProvider.connect();
      expect(wsClient.isOpen()).toBe(true);

      // Drop #1: no real Dhan data frame was ever received on this
      // connection — exactly what happens when Dhan accepts the socket and
      // then closes it because the query-param auth was rejected.
      wsClient.simulateUnexpectedClose();
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();
      // Transport-level reconnect succeeded again — but since no real data
      // ever arrived, the backoff counter must NOT have been reset, and
      // `isConnected()` (genuine-auth semantics) must still be false.
      expect(wsClient.isOpen()).toBe(true);
      expect(limitedProvider.isConnected()).toBe(false);

      // Drop #2, same story — with maxRetries: 1, a second attempt that
      // never resets the counter must exceed it and give up for good.
      wsClient.simulateUnexpectedClose();
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();

      expect(wsClient.isOpen()).toBe(false);
      expect(limitedProvider.isConnected()).toBe(false);
    });

    it('resets the backoff counter once a real Dhan data frame is received, so a connection that later drops after being genuinely live gets a fresh retry budget', async () => {
      const limitedProvider = new DhanMarketDataProvider(
        createCredentialProvider(),
        createConfigService(),
        createDhanAuthService(),
        wsClient,
        reconnectOptions({ maxRetries: 1 }),
        scheduler,
        new FakeClock(),
      );
      await limitedProvider.connect();
      await limitedProvider.subscribe([NIFTY]);

      // Drop #1, consuming one retry.
      wsClient.simulateUnexpectedClose();
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();
      expect(wsClient.isOpen()).toBe(true);

      // Real Dhan data arrives — proof of genuine auth — resetting the counter.
      wsClient.simulateMessage(buildFullPacket(49081, 123.45));
      expect(limitedProvider.isConnected()).toBe(true);

      // Drop #2 should now consume only its own single retry, not push the
      // (already-exceeded, had it not reset) counter past maxRetries.
      wsClient.simulateUnexpectedClose();
      scheduler.fireAllTimeouts();
      await Promise.resolve();
      await Promise.resolve();

      expect(wsClient.isOpen()).toBe(true);
    });

    it('gives up after exceeding maxRetries and settles as DISCONNECTED', async () => {
      const limitedProvider = new DhanMarketDataProvider(
        createCredentialProvider(),
        createConfigService(),
        createDhanAuthService(),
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
  });
});
