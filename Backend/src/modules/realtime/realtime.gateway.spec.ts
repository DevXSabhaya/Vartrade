import type { JwtService } from '@nestjs/jwt';
import type { Socket } from 'socket.io';
import type { IEventBus } from '@core/event-bus/event-bus.interface';
import type { UsersService } from '@modules/users/users.service';
import { UserStatus } from '@modules/users/models/user-status.enum';
import type { MarketDataService } from '@modules/market-data/market-data.service';
import type { PaperTradeOwnershipService } from '@modules/paper-trading/paper-trade-ownership.service';
import { Tick } from '@modules/market-data/models/tick.model';
import { MarketDataConnectionState } from '@modules/market-data/models/market-data-connection-state.enum';
import { MarketDataProviderType } from '@modules/market-data/models/market-data-provider-type.enum';
import { RealtimeGateway } from './realtime.gateway';

function buildHealth(
  overrides: Partial<ReturnType<MarketDataService['getHealth']>> = {},
) {
  return {
    provider: 'mock',
    providerType: MarketDataProviderType.MOCK,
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

function buildSocket(overrides: Partial<Socket> = {}): Socket {
  return {
    id: 'socket-1',
    data: {},
    handshake: { auth: {}, query: {} },
    disconnect: jest.fn(),
    join: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn().mockResolvedValue(undefined),
    emit: jest.fn(),
    ...overrides,
  } as unknown as Socket;
}

describe('RealtimeGateway', () => {
  let jwtService: jest.Mocked<Pick<JwtService, 'verifyAsync'>>;
  let usersService: jest.Mocked<Pick<UsersService, 'findById'>>;
  let marketDataService: jest.Mocked<
    Pick<
      MarketDataService,
      | 'subscribeInstrument'
      | 'unsubscribeInstrument'
      | 'getLastTick'
      | 'getHealth'
    >
  >;
  let ownershipService: jest.Mocked<
    Pick<PaperTradeOwnershipService, 'findByTradeId'>
  >;
  let eventBus: jest.Mocked<Pick<IEventBus, 'subscribe'>>;
  let gateway: RealtimeGateway;

  beforeEach(() => {
    jwtService = { verifyAsync: jest.fn() };
    usersService = { findById: jest.fn() };
    marketDataService = {
      subscribeInstrument: jest.fn().mockResolvedValue(undefined),
      unsubscribeInstrument: jest.fn().mockResolvedValue(undefined),
      getLastTick: jest.fn().mockReturnValue(null),
      getHealth: jest.fn().mockReturnValue(buildHealth()),
    };
    ownershipService = { findByTradeId: jest.fn() };
    eventBus = { subscribe: jest.fn() };

    gateway = new RealtimeGateway(
      jwtService as unknown as JwtService,
      usersService as unknown as UsersService,
      marketDataService as unknown as MarketDataService,
      ownershipService as unknown as PaperTradeOwnershipService,
      eventBus as unknown as IEventBus,
    );
  });

  /**
   * Auth now runs as a namespace-level `server.use()` middleware
   * (`afterInit`), completed *before* the connection handshake is
   * acknowledged — never in `handleConnection`, which only runs after the
   * client already observes `connect`. Doing it post-connection raced
   * against `useInstrumentPriceStream`'s "emit subscribe:instrument the
   * instant connect fires" pattern: a real (non-mocked) JWT verify + user
   * lookup could still be in flight when the subscribe message arrived,
   * silently dropping it. These tests exercise the middleware function
   * `afterInit` registers, via the `next` callback contract socket.io
   * middleware uses, instead of `handleConnection`.
   */
  describe('auth middleware (afterInit)', () => {
    function captureMiddleware(): (
      client: Socket,
      next: (error?: Error) => void,
    ) => void {
      const use = jest.fn();
      gateway.afterInit({ use } as never);
      return use.mock.calls[0][0] as (
        client: Socket,
        next: (error?: Error) => void,
      ) => void;
    }

    it('rejects a socket with no token', async () => {
      const middleware = captureMiddleware();
      const socket = buildSocket();
      const next = jest.fn();
      middleware(socket, next);
      await new Promise((resolve) => setImmediate(resolve));
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });

    it('rejects a socket whose token fails verification', async () => {
      jwtService.verifyAsync.mockRejectedValue(new Error('bad token'));
      const middleware = captureMiddleware();
      const socket = buildSocket({
        handshake: { auth: { token: 'x' }, query: {} } as never,
      });
      const next = jest.fn();
      middleware(socket, next);
      await new Promise((resolve) => setImmediate(resolve));
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });

    it('rejects a socket for a non-ACTIVE user', async () => {
      jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1' });
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        status: UserStatus.DISABLED,
      } as never);
      const middleware = captureMiddleware();
      const socket = buildSocket({
        handshake: { auth: { token: 'x' }, query: {} } as never,
      });
      const next = jest.fn();
      middleware(socket, next);
      await new Promise((resolve) => setImmediate(resolve));
      expect(next).toHaveBeenCalledWith(expect.any(Error));
    });

    it('authenticates a valid token for an ACTIVE user before the connection is accepted', async () => {
      jwtService.verifyAsync.mockResolvedValue({ sub: 'user-1' });
      usersService.findById.mockResolvedValue({
        id: 'user-1',
        status: UserStatus.ACTIVE,
      } as never);
      const middleware = captureMiddleware();
      const socket = buildSocket({
        handshake: { auth: { token: 'x' }, query: {} } as never,
      });
      const next = jest.fn();
      middleware(socket, next);
      await new Promise((resolve) => setImmediate(resolve));
      expect(next).toHaveBeenCalledWith();
      expect((socket.data as { userId: string }).userId).toBe('user-1');
    });
  });

  describe('handleSubscribeInstrument', () => {
    function authenticatedSocket(): Socket {
      return buildSocket({ data: { userId: 'user-1' } });
    }

    it('never joins/subscribes an unauthenticated socket', async () => {
      const socket = buildSocket({ data: {} });
      await gateway.handleSubscribeInstrument(socket, {
        instrumentToken: 'TOKEN-1',
        exchange: 'NFO',
        tradingSymbol: 'NIFTY',
      });
      expect(socket.join).not.toHaveBeenCalled();
      expect(marketDataService.subscribeInstrument).not.toHaveBeenCalled();
    });

    it('joins the instrument room and subscribes via MarketDataService for an authenticated socket', async () => {
      const socket = authenticatedSocket();
      await gateway.handleSubscribeInstrument(socket, {
        instrumentToken: 'TOKEN-1',
        exchange: 'NFO',
        tradingSymbol: 'NIFTY',
      });
      expect(socket.join).toHaveBeenCalledWith('instrument:TOKEN-1');
      expect(marketDataService.subscribeInstrument).toHaveBeenCalled();
    });

    it('emits an immediate price snapshot to the joining socket when a last tick already exists — otherwise a client subscribing after ticks started flowing would wait indefinitely', async () => {
      const tick = new Tick(
        'TOKEN-1',
        'NIFTY24500CE',
        'NFO',
        176.5,
        176.4,
        176.6,
        100,
        50,
        new Date('2026-01-01T00:00:00.000Z'),
        1,
      );
      marketDataService.getLastTick.mockReturnValue(tick);
      const socket = authenticatedSocket();

      await gateway.handleSubscribeInstrument(socket, {
        instrumentToken: 'TOKEN-1',
        exchange: 'NFO',
        tradingSymbol: 'NIFTY',
      });

      // isLive: false, always — this is a cached snapshot, never proof the
      // connection is live right now. The frontend must not present it as
      // a current live price.
      expect(socket.emit).toHaveBeenCalledWith('price', {
        instrumentToken: 'TOKEN-1',
        price: 176.5,
        timestamp: tick.timestamp,
        isLive: false,
      });
    });

    it('does not emit a price snapshot when no tick has arrived for that instrument yet', async () => {
      marketDataService.getLastTick.mockReturnValue(null);
      const socket = authenticatedSocket();

      await gateway.handleSubscribeInstrument(socket, {
        instrumentToken: 'TOKEN-NEVER-TICKED',
        exchange: 'NFO',
        tradingSymbol: 'NIFTY',
      });

      expect(socket.emit).not.toHaveBeenCalledWith('price', expect.anything());
    });

    it('always emits the current market-data state to the joining socket, distinct from Socket.IO connection status', async () => {
      marketDataService.getHealth.mockReturnValue(
        buildHealth({
          state: MarketDataConnectionState.LIVE,
          authenticated: true,
        }),
      );
      const socket = authenticatedSocket();

      await gateway.handleSubscribeInstrument(socket, {
        instrumentToken: 'TOKEN-1',
        exchange: 'NFO',
        tradingSymbol: 'NIFTY',
      });

      expect(socket.emit).toHaveBeenCalledWith('market-data:state', {
        state: MarketDataConnectionState.LIVE,
        authenticated: true,
      });
    });

    it('reports authenticated: false in the state snapshot when the connection is merely transport-open (CONNECTED, no tick yet)', async () => {
      marketDataService.getHealth.mockReturnValue(
        buildHealth({
          state: MarketDataConnectionState.CONNECTED,
          connected: true,
          authenticated: false,
        }),
      );
      const socket = authenticatedSocket();

      await gateway.handleSubscribeInstrument(socket, {
        instrumentToken: 'TOKEN-1',
        exchange: 'NFO',
        tradingSymbol: 'NIFTY',
      });

      expect(socket.emit).toHaveBeenCalledWith('market-data:state', {
        state: MarketDataConnectionState.CONNECTED,
        authenticated: false,
      });
    });
  });

  describe('market-data.state-changed broadcast', () => {
    it('subscribes to MarketDataStateChangedEvent and broadcasts it to all clients', () => {
      const server = { emit: jest.fn(), to: jest.fn() };
      (gateway as unknown as { server: unknown }).server = server;

      gateway.onModuleInit();

      const call = eventBus.subscribe.mock.calls.find(
        ([eventName]) => eventName === 'market-data.state-changed',
      );
      expect(call).toBeDefined();
      const handler = call?.[1] as unknown as (event: {
        state: MarketDataConnectionState;
        authenticated: boolean;
      }) => void;
      handler({
        state: MarketDataConnectionState.RECONNECTING,
        authenticated: false,
      });

      expect(server.emit).toHaveBeenCalledWith('market-data:state', {
        state: MarketDataConnectionState.RECONNECTING,
        authenticated: false,
      });
    });
  });

  describe('handleSubscribeTrade', () => {
    it('never joins the trade room for a non-owner, without confirming or denying the trade exists', async () => {
      ownershipService.findByTradeId.mockResolvedValue({
        tradeId: 'trade-1',
        userId: 'someone-else',
      } as never);
      const socket = buildSocket({ data: { userId: 'user-1' } });

      await gateway.handleSubscribeTrade(socket, { tradeId: 'trade-1' });

      expect(socket.join).not.toHaveBeenCalled();
    });

    it('joins the trade room for the actual owner', async () => {
      ownershipService.findByTradeId.mockResolvedValue({
        tradeId: 'trade-1',
        userId: 'user-1',
      } as never);
      const socket = buildSocket({ data: { userId: 'user-1' } });

      await gateway.handleSubscribeTrade(socket, { tradeId: 'trade-1' });

      expect(socket.join).toHaveBeenCalledWith('trade:trade-1');
    });
  });
});
