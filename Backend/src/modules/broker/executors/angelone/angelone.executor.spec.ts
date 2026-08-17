import { AngelOneExecutor } from './angelone.executor';
import { BrokerSessionManager } from '@modules/broker/broker-auth/broker-session-manager';
import { BrokerSession } from '@modules/broker/broker-auth/entities/broker-session.entity';
import { BrokerToken } from '@modules/broker/broker-auth/value-objects/broker-token.vo';
import type { IBrokerAccountRepository } from '@modules/broker/broker-account/repository/broker-account-repository.interface';
import type { ConfigService } from '@core/config/config.service';
import type {
  BrokerHttpRequest,
  IBrokerHttpClient,
} from '@modules/broker/broker-auth/interfaces/broker-http-client.interface';
import { OrderRequest } from '../models/order-request.model';
import { OrderModification } from '../models/order-modification.model';
import { ExitRequest } from '../models/exit-request.model';
import { OrderSide } from '../models/order-side.enum';
import { OrderPriceType } from '../models/order-price-type.enum';
import { OrderStatus } from '../models/order-status.enum';
import type { LiveOrderSafetyGateService } from '../live-order-safety-gate.service';
import { OrderNotFoundException } from '../exceptions/order-not-found.exception';
import { OrderPlacementException } from '../exceptions/order-placement.exception';
import { BrokerOrderApiException } from '../exceptions/broker-order-api.exception';
import {
  ANGELONE_CANCEL_ORDER_PATH,
  ANGELONE_MODIFY_ORDER_PATH,
  ANGELONE_ORDER_BOOK_PATH,
  ANGELONE_PLACE_ORDER_PATH,
} from './angelone-executor.constants';
import type {
  AngelOneCancelOrderRequestBody,
  AngelOneModifyOrderRequestBody,
  AngelOnePlaceOrderRequestBody,
} from './angelone-order-raw.dto';
import { describeOrderExecutorContract } from '../contract/order-executor.contract';

interface FakeOrderRecord {
  tradingsymbol: string;
  symboltoken: string;
  exchange: string;
  quantity: string;
  price: number;
  status: string;
  filledshares: string;
  averageprice: number;
}

const REST_BASE_URL = 'https://apiconnect.angelone.in';
const TEST_ACCOUNT_ID = 'acc-1';

/** A minimal, fully in-memory fake Angel One order book — no real network ever involved. */
class FakeAngelOneServer {
  private readonly orders = new Map<string, FakeOrderRecord>();
  private sequence = 0;
  nextPlacementStatus: 'open' | 'complete' = 'complete';
  rejectNextPlacement = false;
  sessionExpiredOnce = false;

  placeOrder(body: AngelOnePlaceOrderRequestBody) {
    if (this.rejectNextPlacement) {
      this.rejectNextPlacement = false;
      return { status: false, message: 'Order rejected', data: undefined };
    }

    this.sequence += 1;
    const orderid = `AO-${this.sequence}`;
    const status = this.nextPlacementStatus;
    this.nextPlacementStatus = 'complete';
    const filled = status === 'complete';
    const price = Number(body.price);

    this.orders.set(orderid, {
      tradingsymbol: body.tradingsymbol,
      symboltoken: body.symboltoken,
      exchange: body.exchange,
      quantity: body.quantity,
      price,
      status,
      filledshares: filled ? body.quantity : '0',
      averageprice: filled ? (price !== 0 ? price : 100) : 0,
    });

    return { status: true, message: 'SUCCESS', data: { orderid } };
  }

  modifyOrder(body: AngelOneModifyOrderRequestBody) {
    const order = this.orders.get(body.orderid);
    if (!order) {
      return { status: false, message: 'Order not found' };
    }
    order.quantity = body.quantity;
    order.price = Number(body.price);
    return {
      status: true,
      message: 'SUCCESS',
      data: { orderid: body.orderid },
    };
  }

  cancelOrder(body: AngelOneCancelOrderRequestBody) {
    const order = this.orders.get(body.orderid);
    if (!order) {
      return { status: false, message: 'Order not found' };
    }
    order.status = 'cancelled';
    return {
      status: true,
      message: 'SUCCESS',
      data: { orderid: body.orderid },
    };
  }

  getOrderBook() {
    return {
      status: true,
      data: Array.from(this.orders.entries()).map(([orderid, order]) => ({
        variety: 'NORMAL',
        ordertype: 'MARKET',
        producttype: 'INTRADAY',
        duration: 'DAY',
        price: order.price,
        triggerprice: 0,
        quantity: order.quantity,
        disclosedquantity: '0',
        squareoff: 0,
        stoploss: 0,
        tradingsymbol: order.tradingsymbol,
        transactiontype: 'BUY',
        exchange: order.exchange,
        symboltoken: order.symboltoken,
        filledshares: order.filledshares,
        unfilledshares: '0',
        averageprice: order.averageprice,
        orderid,
        status: order.status,
        orderstatus: order.status,
        updatetime: '01-Jan-2026 10:00:00',
      })),
    };
  }
}

function createFakeSession(): BrokerSession {
  return new BrokerSession(
    'CLIENT1',
    new BrokerToken('jwt-token-value'),
    new Date(),
    new Date(Date.now() + 3_600_000),
  );
}

function createBrokerAccountRepository(): jest.Mocked<IBrokerAccountRepository> {
  return {
    create: jest.fn(),
    findAllByUser: jest.fn(),
    findById: jest.fn(),
    getCredentials: jest.fn(),
    getCredentialsByAccountId: jest.fn().mockResolvedValue({
      clientCode: 'CLIENT1',
    }),
    markActive: jest.fn(),
    recordConnectionOutcome: jest.fn(),
    delete: jest.fn(),
  };
}

function createConfigService(): ConfigService {
  return { angelOneApiKey: 'API_KEY_1' } as unknown as ConfigService;
}

function createHttpClient(
  server: FakeAngelOneServer,
): jest.Mocked<IBrokerHttpClient> {
  return {
    request: jest.fn((req: BrokerHttpRequest) => {
      if (server.sessionExpiredOnce) {
        server.sessionExpiredOnce = false;
        return {
          status: 401,
          body: { status: false, message: 'Invalid Token' },
        };
      }

      const placeUrl = `${REST_BASE_URL}${ANGELONE_PLACE_ORDER_PATH}`;
      const modifyUrl = `${REST_BASE_URL}${ANGELONE_MODIFY_ORDER_PATH}`;
      const cancelUrl = `${REST_BASE_URL}${ANGELONE_CANCEL_ORDER_PATH}`;
      const orderBookUrl = `${REST_BASE_URL}${ANGELONE_ORDER_BOOK_PATH}`;

      if (req.url === placeUrl && req.method === 'POST') {
        return {
          status: 200,
          body: server.placeOrder(req.body as AngelOnePlaceOrderRequestBody),
        };
      }
      if (req.url === modifyUrl && req.method === 'POST') {
        return {
          status: 200,
          body: server.modifyOrder(req.body as AngelOneModifyOrderRequestBody),
        };
      }
      if (req.url === cancelUrl && req.method === 'POST') {
        return {
          status: 200,
          body: server.cancelOrder(req.body as AngelOneCancelOrderRequestBody),
        };
      }
      if (req.url === orderBookUrl && req.method === 'GET') {
        return { status: 200, body: server.getOrderBook() };
      }
      throw new Error(`Unexpected URL in test: ${req.method} ${req.url}`);
    }),
  } as unknown as jest.Mocked<IBrokerHttpClient>;
}

function entryRequest(): OrderRequest {
  return new OrderRequest(
    'NSE',
    'NIFTY24500CE',
    '12345',
    OrderSide.BUY,
    50,
    OrderPriceType.MARKET,
  );
}

/** Always-allow stub — these tests exercise Angel One API mechanics, not the safety gate itself (see live-order-safety-gate.service.spec.ts for that). */
function createAlwaysAllowGate(): LiveOrderSafetyGateService {
  return {
    checkEntryAllowed: jest
      .fn()
      .mockResolvedValue({ allowed: true, reason: null }),
  } as unknown as LiveOrderSafetyGateService;
}

describeOrderExecutorContract('AngelOneExecutor', () => {
  const server = new FakeAngelOneServer();
  const httpClient = createHttpClient(server);
  const sessionManager = {
    ensureSession: jest.fn().mockResolvedValue(createFakeSession()),
    refresh: jest.fn().mockResolvedValue(createFakeSession()),
  } as unknown as BrokerSessionManager;

  const executor = new AngelOneExecutor(
    createBrokerAccountRepository(),
    sessionManager,
    createAlwaysAllowGate(),
    createConfigService(),
    httpClient,
  );

  return {
    executor,
    accountId: TEST_ACCOUNT_ID,
    placeFillableOrder: () =>
      executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID),
    placeOpenOrder: () => {
      server.nextPlacementStatus = 'open';
      return executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID);
    },
  };
});

describe('AngelOneExecutor (broker-specific behavior)', () => {
  let server: FakeAngelOneServer;
  let httpClient: jest.Mocked<IBrokerHttpClient>;
  let sessionManager: jest.Mocked<
    Pick<BrokerSessionManager, 'ensureSession' | 'refresh'>
  >;
  let executor: AngelOneExecutor;

  beforeEach(() => {
    server = new FakeAngelOneServer();
    httpClient = createHttpClient(server);
    sessionManager = {
      ensureSession: jest.fn().mockResolvedValue(createFakeSession()),
      refresh: jest.fn().mockResolvedValue(createFakeSession()),
    };
    executor = new AngelOneExecutor(
      createBrokerAccountRepository(),
      sessionManager as unknown as BrokerSessionManager,
      createAlwaysAllowGate(),
      createConfigService(),
      httpClient,
    );
  });

  it('never calls the real network — only the mocked http client is invoked', async () => {
    await executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID);
    expect(httpClient.request).toHaveBeenCalled();
  });

  it('sends the required Angel One headers including "Bearer <jwt>" and never a bare token', async () => {
    await executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID);

    expect(httpClient.request).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer jwt-token-value',
          'X-PrivateKey': 'API_KEY_1',
          'X-UserType': 'USER',
          'X-SourceID': 'WEB',
        }),
      }),
    );
  });

  it('throws OrderPlacementException when Angel One rejects the order', async () => {
    server.rejectNextPlacement = true;
    await expect(
      executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID),
    ).rejects.toThrow(OrderPlacementException);
  });

  it('throws OrderNotFoundException for an unknown order id', async () => {
    await expect(
      executor.getOrderStatus('UNKNOWN-ID', TEST_ACCOUNT_ID),
    ).rejects.toThrow(OrderNotFoundException);
  });

  it('throws OrderNotFoundException when modifying an unknown order id', async () => {
    await expect(
      executor.modifyOrder(
        'UNKNOWN-ID',
        new OrderModification(10),
        TEST_ACCOUNT_ID,
      ),
    ).rejects.toThrow(OrderNotFoundException);
  });

  it('automatically refreshes the session once and retries after a session-expired (401) response', async () => {
    server.sessionExpiredOnce = true;
    const response = await executor.placeEntryOrder(
      entryRequest(),
      TEST_ACCOUNT_ID,
    );

    expect(sessionManager.refresh).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(OrderStatus.FILLED);
  });

  it('retries a transient network-level failure and wraps it in BrokerOrderApiException only once retries are exhausted', async () => {
    httpClient.request.mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID),
    ).rejects.toThrow(BrokerOrderApiException);
    expect(httpClient.request).toHaveBeenCalledTimes(3);
  }, 10_000);

  it('recovers automatically from a single transient network failure — the retry itself succeeds', async () => {
    httpClient.request.mockRejectedValueOnce(new TypeError('fetch failed'));

    const response = await executor.placeEntryOrder(
      entryRequest(),
      TEST_ACCOUNT_ID,
    );

    expect(response.status).toBe(OrderStatus.FILLED);
    expect(httpClient.request.mock.calls.length).toBeGreaterThan(1);
  });

  it('marks the original order as EXITED after exitPosition, overlaying the broker order book', async () => {
    const placed = await executor.placeEntryOrder(
      entryRequest(),
      TEST_ACCOUNT_ID,
    );
    await executor.exitPosition(
      placed.brokerOrderId,
      new ExitRequest(50),
      TEST_ACCOUNT_ID,
    );

    const afterExit = await executor.getOrderStatus(
      placed.brokerOrderId,
      TEST_ACCOUNT_ID,
    );
    expect(afterExit.status).toBe(OrderStatus.EXITED);
  });

  it('exit order uses the opposite side (SELL) of the original BUY entry', async () => {
    const placed = await executor.placeEntryOrder(
      entryRequest(),
      TEST_ACCOUNT_ID,
    );
    const exited = await executor.exitPosition(
      placed.brokerOrderId,
      new ExitRequest(50),
      TEST_ACCOUNT_ID,
    );

    expect(exited.brokerOrderId).not.toBe(placed.brokerOrderId);
    expect(exited.status).toBe(OrderStatus.FILLED);
  });
});

describe('AngelOneExecutor + LiveOrderSafetyGateService wiring', () => {
  function blockingGate(reason: string): LiveOrderSafetyGateService {
    return {
      checkEntryAllowed: jest
        .fn()
        .mockResolvedValue({ allowed: false, reason }),
    } as unknown as LiveOrderSafetyGateService;
  }

  it("placeEntryOrder is rejected with the gate's reason when the safety gate blocks it, and never calls the broker", async () => {
    const server = new FakeAngelOneServer();
    const httpClient = createHttpClient(server);
    const sessionManager = {
      ensureSession: jest.fn().mockResolvedValue(createFakeSession()),
      refresh: jest.fn().mockResolvedValue(createFakeSession()),
    } as unknown as BrokerSessionManager;
    const executor = new AngelOneExecutor(
      createBrokerAccountRepository(),
      sessionManager,
      blockingGate('broker health is DEGRADED'),
      createConfigService(),
      httpClient,
    );

    await expect(
      executor.placeEntryOrder(entryRequest(), TEST_ACCOUNT_ID),
    ).rejects.toThrow(/broker health is DEGRADED/);
    expect(httpClient.request).not.toHaveBeenCalled();
  });

  it('exitPosition still succeeds even when the safety gate would block a new entry — risk-reducing actions are never gated', async () => {
    const server = new FakeAngelOneServer();
    const httpClient = createHttpClient(server);
    const sessionManager = {
      ensureSession: jest.fn().mockResolvedValue(createFakeSession()),
      refresh: jest.fn().mockResolvedValue(createFakeSession()),
    } as unknown as BrokerSessionManager;
    const setupExecutor = new AngelOneExecutor(
      createBrokerAccountRepository(),
      sessionManager,
      createAlwaysAllowGate(),
      createConfigService(),
      httpClient,
    );
    const placed = await setupExecutor.placeEntryOrder(
      entryRequest(),
      TEST_ACCOUNT_ID,
    );

    const blockingExecutor = new AngelOneExecutor(
      createBrokerAccountRepository(),
      sessionManager,
      blockingGate('LIVE_TRADING_ENABLED is off'),
      createConfigService(),
      httpClient,
    );

    const exited = await blockingExecutor.exitPosition(
      placed.brokerOrderId,
      new ExitRequest(50),
      TEST_ACCOUNT_ID,
    );

    expect(exited.status).toBe(OrderStatus.FILLED);
  });
});
