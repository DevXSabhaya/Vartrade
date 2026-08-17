import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { EVENT_BUS } from '@core/event-bus/event-bus.constants';
import type { IEventBus } from '@core/event-bus/event-bus.interface';
import {
  createCorsOriginValidator,
  parseAllowedOrigins,
} from '@core/config/cors-origin.util';
import { UsersService } from '@modules/users/users.service';
import { UserStatus } from '@modules/users/models/user-status.enum';
import type { JwtPayload } from '@modules/auth/models/jwt-payload.model';
import { PaperTradeOwnershipService } from '@modules/paper-trading/paper-trade-ownership.service';
import { MarketDataService } from '@modules/market-data/market-data.service';
import { MarketDataInstrument } from '@modules/market-data/models/market-data-instrument.model';
import { MarketPriceUpdatedEvent } from '@shared/events/market-price-updated.event';
import { MarketDataStateChangedEvent } from '@modules/market-data/events/market-data-state-changed.event';
import { TargetHitEvent } from '@modules/trading-engine/events/target-hit.event';
import { StopLossHitEvent } from '@modules/trading-engine/events/stop-loss-hit.event';
import { TradeExitedEvent } from '@modules/trading-engine/events/trade-exited.event';
import { TradeCompletedEvent } from '@modules/trading-engine/events/trade-completed.event';
import { StopLossMovedEvent } from '@modules/trade-lifecycle/events/stop-loss-moved.event';

interface AuthenticatedSocketData {
  userId: string;
}

interface SubscribeInstrumentPayload {
  instrumentToken: string;
  exchange: string;
  tradingSymbol: string;
}

interface SubscribeTradePayload {
  tradeId: string;
}

/**
 * The only network transport out of the backend (Phase 15). Bridges the
 * existing, unmodified internal Event Bus into the browser — never a second
 * source of truth for price/trade state, only a live re-broadcast of events
 * every REST endpoint already reflects. Two channels, joined explicitly by
 * the client (never auto-subscribed to everything):
 *  - `instrument:<token>` — price ticks for a specific instrument. No
 *    per-user authorization needed; price is not private data.
 *  - `trade:<tradeId>` — target/SL/exit/completion events for one trade.
 *    Gated by `PaperTradeOwnershipService` so a user can never observe
 *    another user's trade activity over the socket, mirroring the same
 *    ownership check the REST paper-trading endpoints already enforce.
 */
// Evaluated once at class-decoration time, before Nest's DI container
// exists — mirrors the exact same env-driven allow-list + dev-localhost
// fallback `main.ts` uses for the REST API's CORS (`cors-origin.util.ts`),
// just read directly from `process.env` since a decorator can't inject
// `ConfigService`.
const frontendUrlEnv = process.env.FRONTEND_URL?.trim();
const wsAllowedOrigins = parseAllowedOrigins(
  frontendUrlEnv && frontendUrlEnv !== ''
    ? frontendUrlEnv
    : 'http://localhost:5173',
);
const wsIsDevelopment = process.env.NODE_ENV !== 'production';

@WebSocketGateway({
  namespace: '/realtime',
  cors: {
    origin: createCorsOriginValidator(wsAllowedOrigins, wsIsDevelopment),
    credentials: false,
  },
})
export class RealtimeGateway
  implements OnGatewayInit, OnGatewayDisconnect, OnModuleInit
{
  @WebSocketServer()
  private readonly server!: Server;

  private readonly logger = new Logger(RealtimeGateway.name);
  /** Tracks which instrument tokens each socket explicitly subscribed to, so disconnect can cleanly unsubscribe from MarketDataService. */
  private readonly socketInstrumentSubscriptions = new Map<
    string,
    Set<string>
  >();

  constructor(
    private readonly jwtService: JwtService,
    private readonly usersService: UsersService,
    private readonly marketDataService: MarketDataService,
    private readonly paperTradeOwnershipService: PaperTradeOwnershipService,
    @Inject(EVENT_BUS) private readonly eventBus: IEventBus,
  ) {}

  onModuleInit(): void {
    this.eventBus.subscribe<MarketPriceUpdatedEvent>(
      MarketPriceUpdatedEvent.EVENT_NAME,
      (event) => {
        // This event only ever fires from a genuinely processed, normalized
        // tick (MarketDataService.handleTick) — never a fabricated or
        // replayed price — so every broadcast here is a real live update.
        // `isLive: true` distinguishes this from the one-time cached
        // snapshot sent on subscribe (see handleSubscribeInstrument), which
        // the frontend must NOT treat as a current live price.
        this.server.to(`instrument:${event.instrumentToken}`).emit('price', {
          instrumentToken: event.instrumentToken,
          price: event.price,
          timestamp: event.metadata.timestamp,
          isLive: true,
        });
      },
    );

    // Broadcasts the full market-data connection state machine
    // (CONNECTING/AUTHENTICATING/CONNECTED/LIVE/RECONNECTING/DISCONNECTED)
    // to every connected client — a Socket.IO client being connected to
    // THIS backend says nothing about whether the backend's own broker
    // market-data connection is actually LIVE, so the frontend must key off
    // this event (or the snapshot sent on `subscribe:instrument`), never
    // Socket.IO's own connect/disconnect status.
    this.eventBus.subscribe<MarketDataStateChangedEvent>(
      MarketDataStateChangedEvent.EVENT_NAME,
      (event) => {
        this.server.emit('market-data:state', {
          state: event.state,
          authenticated: event.authenticated,
        });
      },
    );

    this.eventBus.subscribe<TargetHitEvent>(
      TargetHitEvent.EVENT_NAME,
      (event) => {
        this.emitTradeEvent(event.tradeId, 'targetHit', {
          targetPrice: event.targetPrice,
          targetIndex: event.targetIndex,
          remainingTargetsCount: event.remainingTargetsCount,
        });
      },
    );

    this.eventBus.subscribe<StopLossHitEvent>(
      StopLossHitEvent.EVENT_NAME,
      (event) => {
        this.emitTradeEvent(event.tradeId, 'stopLossHit', {
          price: event.price,
          stopLossPrice: event.stopLossPrice,
        });
      },
    );

    this.eventBus.subscribe<StopLossMovedEvent>(
      StopLossMovedEvent.EVENT_NAME,
      (event) => {
        this.emitTradeEvent(event.tradeId, 'stopLossMoved', {
          previousStopLoss: event.previousStopLoss,
          newStopLoss: event.newStopLoss,
          strategy: event.strategy,
        });
      },
    );

    this.eventBus.subscribe<TradeExitedEvent>(
      TradeExitedEvent.EVENT_NAME,
      (event) => {
        this.emitTradeEvent(event.tradeId, 'tradeExited', {
          exitPrice: event.exitPrice,
          exitedQuantity: event.exitedQuantity,
        });
      },
    );

    this.eventBus.subscribe<TradeCompletedEvent>(
      TradeCompletedEvent.EVENT_NAME,
      (event) => {
        this.emitTradeEvent(event.tradeId, 'tradeCompleted', {
          realizedPnl: event.realizedPnl,
        });
      },
    );
  }

  /**
   * Authenticates every socket in a namespace-level middleware — run to
   * completion *before* the connection handshake is acknowledged — rather
   * than in `handleConnection`, which only runs *after* the client already
   * has its `connect` event. `useInstrumentPriceStream` (and this e2e
   * suite) both emit `subscribe:instrument` the instant `connect` fires;
   * with auth done post-connection, a slow-but-successful JWT
   * verify/user-lookup (a real DB round trip, not a nop in production) could
   * lose that race, silently dropping the subscription — the socket stayed
   * open, but no tick could ever arrive for it. Doing auth here means
   * `client.data.userId` is always set by the time the client can observe
   * `connect` at all, so `handleSubscribeInstrument`'s `isAuthenticated`
   * check can never reject a subscription from a client that just connected
   * successfully.
   */
  afterInit(server: Server): void {
    server.use((client: Socket, next: (error?: Error) => void) => {
      void this.authenticate(client).then((userId) => {
        if (userId === null) {
          next(new Error('Unauthorized'));
          return;
        }
        (client.data as AuthenticatedSocketData).userId = userId;
        next();
      });
    });
  }

  private async authenticate(client: Socket): Promise<string | null> {
    const token = this.extractToken(client);
    if (!token) {
      return null;
    }

    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token);
      const user = await this.usersService.findById(payload.sub);
      if (user.status !== UserStatus.ACTIVE) {
        return null;
      }
      return user.id;
    } catch {
      return null;
    }
  }

  handleDisconnect(client: Socket): void {
    const tokens = this.socketInstrumentSubscriptions.get(client.id);
    if (tokens) {
      for (const instrumentToken of tokens) {
        void this.marketDataService
          .unsubscribeInstrument(instrumentToken, `ws:${client.id}`)
          .catch(() => undefined);
      }
      this.socketInstrumentSubscriptions.delete(client.id);
    }
  }

  @SubscribeMessage('subscribe:instrument')
  async handleSubscribeInstrument(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SubscribeInstrumentPayload,
  ): Promise<void> {
    if (!this.isAuthenticated(client)) return;

    await client.join(`instrument:${payload.instrumentToken}`);
    await this.marketDataService
      .subscribeInstrument(
        new MarketDataInstrument(
          payload.exchange,
          payload.tradingSymbol,
          payload.instrumentToken,
        ),
        `ws:${client.id}`,
      )
      .then(() => {
        this.logger.log(
          JSON.stringify({
            event: 'market_data.subscribed',
            userId: this.userIdOf(client),
            instrumentToken: payload.instrumentToken,
            exchange: payload.exchange,
            timestamp: new Date().toISOString(),
          }),
        );
      })
      .catch((error: unknown) => {
        this.logger.warn(
          `Failed to subscribe socket ${client.id} to ${payload.instrumentToken}: ${String(error)}`,
        );
      });

    // Without this, a client that subscribes after ticks are already
    // flowing (the overwhelmingly common case — market data rarely starts
    // the same instant a chart opens) would otherwise wait indefinitely for
    // the *next* tick with no indication anything is wrong. Sent only to
    // this joining client, never broadcast to the whole room (already-
    // subscribed clients would otherwise see a duplicate/out-of-order tick).
    //
    // `isLive: false` — deliberately, always. This is a CACHED snapshot
    // (`MarketDataService.getLastTick`'s "last known regardless of
    // freshness" contract), not proof the connection is live right now.
    // The frontend must never present this value as a current live price;
    // it may only be shown as a stale/snapshot reference alongside the
    // separately-broadcast `market-data:state` (see below and
    // onModuleInit), never fabricated or upgraded to "live" on its own.
    const lastTick = this.marketDataService.getLastTick(
      payload.instrumentToken,
    );
    if (lastTick) {
      client.emit('price', {
        instrumentToken: lastTick.instrumentToken,
        price: lastTick.lastPrice,
        timestamp: lastTick.timestamp,
        isLive: false,
      });
    }

    // Current market-data connection state, sent immediately so the
    // frontend never has to wait for the next global state-change broadcast
    // to know whether the snapshot above (or any price it's about to
    // receive) is genuinely live.
    const health = this.marketDataService.getHealth();
    client.emit('market-data:state', {
      state: health.state,
      authenticated: health.authenticated,
    });

    const tokens =
      this.socketInstrumentSubscriptions.get(client.id) ?? new Set();
    tokens.add(payload.instrumentToken);
    this.socketInstrumentSubscriptions.set(client.id, tokens);
  }

  @SubscribeMessage('unsubscribe:instrument')
  async handleUnsubscribeInstrument(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { instrumentToken: string },
  ): Promise<void> {
    await client.leave(`instrument:${payload.instrumentToken}`);
    await this.marketDataService
      .unsubscribeInstrument(payload.instrumentToken, `ws:${client.id}`)
      .then(() => {
        this.logger.log(
          JSON.stringify({
            event: 'market_data.unsubscribed',
            userId: this.isAuthenticated(client) ? this.userIdOf(client) : null,
            instrumentToken: payload.instrumentToken,
            timestamp: new Date().toISOString(),
          }),
        );
      })
      .catch(() => undefined);
    this.socketInstrumentSubscriptions
      .get(client.id)
      ?.delete(payload.instrumentToken);
  }

  @SubscribeMessage('subscribe:trade')
  async handleSubscribeTrade(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SubscribeTradePayload,
  ): Promise<void> {
    if (!this.isAuthenticated(client)) return;

    const ownership = await this.paperTradeOwnershipService.findByTradeId(
      payload.tradeId,
    );
    if (!ownership || ownership.userId !== this.userIdOf(client)) {
      // Never confirms or denies the trade's existence to a non-owner —
      // silently refuses to join, exactly like the REST endpoints return 404
      // (not 403) for another user's trade.
      return;
    }

    await client.join(`trade:${payload.tradeId}`);
  }

  private emitTradeEvent(
    tradeId: string,
    type: string,
    payload: Record<string, unknown>,
  ): void {
    this.server.to(`trade:${tradeId}`).emit('tradeEvent', {
      tradeId,
      type,
      ...payload,
    });
  }

  private isAuthenticated(client: Socket): boolean {
    return typeof (client.data as AuthenticatedSocketData).userId === 'string';
  }

  private userIdOf(client: Socket): string {
    return (client.data as AuthenticatedSocketData).userId;
  }

  private extractToken(client: Socket): string | null {
    const fromAuth = client.handshake.auth?.token as string | undefined;
    if (fromAuth) return fromAuth;
    const fromQuery = client.handshake.query?.token;
    if (typeof fromQuery === 'string') return fromQuery;
    return null;
  }
}
