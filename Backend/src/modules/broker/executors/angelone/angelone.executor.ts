import { Inject, Injectable } from '@nestjs/common';
import type {
  BrokerHttpRequest,
  IBrokerHttpClient,
} from '@modules/broker/broker-auth/interfaces/broker-http-client.interface';
import { BrokerSessionManager } from '@modules/broker/broker-auth/broker-session-manager';
import type { BrokerSession } from '@modules/broker/broker-auth/entities/broker-session.entity';
import { BROKER_ACCOUNT_REPOSITORY } from '@modules/broker/broker-account/broker-account.constants';
import type { IBrokerAccountRepository } from '@modules/broker/broker-account/repository/broker-account-repository.interface';
import { ConfigService } from '@core/config/config.service';
import {
  getClientLocalIp,
  getClientMacAddress,
  getClientPublicIp,
} from '@modules/market-data/angelone-auth/angelone-client-network-info.util';
import type { IOrderExecutor } from '../order-executor.interface';
import { LiveOrderSafetyGateService } from '../live-order-safety-gate.service';
import { OrderRequest } from '../models/order-request.model';
import { OrderModification } from '../models/order-modification.model';
import { ExitRequest } from '../models/exit-request.model';
import { OrderResponse } from '../models/order-response.model';
import { OrderSide } from '../models/order-side.enum';
import { OrderPriceType } from '../models/order-price-type.enum';
import { OrderStatus } from '../models/order-status.enum';
import { OrderPlacementException } from '../exceptions/order-placement.exception';
import { OrderModificationException } from '../exceptions/order-modification.exception';
import { OrderCancellationException } from '../exceptions/order-cancellation.exception';
import { OrderNotFoundException } from '../exceptions/order-not-found.exception';
import { BrokerOrderApiException } from '../exceptions/broker-order-api.exception';
import { ANGELONE_ORDER_HTTP_CLIENT } from './angelone-executor.constants';
import {
  ANGELONE_CANCEL_ORDER_PATH,
  ANGELONE_MODIFY_ORDER_PATH,
  ANGELONE_ORDER_BOOK_PATH,
  ANGELONE_PLACE_ORDER_PATH,
  ANGELONE_VARIETY_NORMAL,
} from './angelone-executor.constants';
import {
  buildModifyOrderRequestBody,
  buildPlaceOrderRequestBody,
  mapOrderBookEntryToResponse,
} from './angelone-order.mapper';
import type {
  AngelOneCancelOrderRequestBody,
  AngelOneOrderBookEntry,
  AngelOneOrderMutationResponseBody,
} from './angelone-order-raw.dto';
import {
  isAngelOneOrderBookResponseBody,
  isAngelOneOrderMutationResponseBody,
} from './angelone-order-raw.dto';

/**
 * Production-shaped Angel One SmartAPI order executor. Endpoint paths and
 * request/response field names verified against Angel One's own official
 * `smartapi-python` reference client source and README example — see
 * `angelone-executor.constants.ts`/`angelone-order-raw.dto.ts` docstrings.
 * Not exercised against the real API in this environment (no real broker
 * calls in automated tests, no live credentials) — verify against a
 * real/sandbox account before enabling Live trading, same caveat every
 * broker adapter in this codebase carries.
 *
 * Every public method requires the caller's `accountId`: a `null`
 * accountId is a programmer error (this executor is only ever reached for
 * a trade already pinned to a real, owned account) and throws immediately.
 */
@Injectable()
export class AngelOneExecutor implements IOrderExecutor {
  /** Angel One's order book has no domain-level EXITED status — tracked locally instead. */
  private readonly exitedOrderIds = new Set<string>();

  constructor(
    @Inject(BROKER_ACCOUNT_REPOSITORY)
    private readonly brokerAccountRepository: IBrokerAccountRepository,
    private readonly sessionManager: BrokerSessionManager,
    private readonly liveOrderSafetyGate: LiveOrderSafetyGateService,
    private readonly configService: ConfigService,
    @Inject(ANGELONE_ORDER_HTTP_CLIENT)
    private readonly httpClient: IBrokerHttpClient,
  ) {}

  async placeEntryOrder(
    request: OrderRequest,
    accountId: string | null,
  ): Promise<OrderResponse> {
    const resolvedAccountId = this.requireAccountId(accountId);

    // Last gate before a real broker call for a genuine new entry.
    // exitPosition deliberately bypasses this (see submitOrder call site
    // below).
    const confirmed = request.metadata?.liveTradingConfirmed === true;
    const gateResult = await this.liveOrderSafetyGate.checkEntryAllowed(
      confirmed,
      resolvedAccountId,
    );
    if (!gateResult.allowed) {
      throw new OrderPlacementException(
        `Live order blocked by safety gate: ${gateResult.reason}`,
      );
    }

    return this.submitOrder(request, resolvedAccountId);
  }

  private async submitOrder(
    request: OrderRequest,
    accountId: string,
  ): Promise<OrderResponse> {
    const body = buildPlaceOrderRequestBody(request);
    const responseBody = await this.request<AngelOneOrderMutationResponseBody>(
      ANGELONE_PLACE_ORDER_PATH,
      body,
      isAngelOneOrderMutationResponseBody,
      accountId,
    );

    if (!responseBody.status || !responseBody.data?.orderid) {
      throw new OrderPlacementException(
        `Angel One rejected the order placement${responseBody.message ? `: ${responseBody.message}` : ''}`,
      );
    }

    return this.getOrderStatus(responseBody.data.orderid, accountId);
  }

  async modifyOrder(
    brokerOrderId: string,
    changes: OrderModification,
    accountId: string | null,
  ): Promise<OrderResponse> {
    const resolvedAccountId = this.requireAccountId(accountId);
    const entry = await this.findOrderBookEntry(
      brokerOrderId,
      resolvedAccountId,
    );
    const body = buildModifyOrderRequestBody(entry, changes);

    await this.request<AngelOneOrderMutationResponseBody>(
      ANGELONE_MODIFY_ORDER_PATH,
      body,
      isAngelOneOrderMutationResponseBody,
      resolvedAccountId,
    ).catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : 'Unknown transport error';
      throw new OrderModificationException(
        `Failed to modify order ${brokerOrderId}: ${message}`,
      );
    });

    return this.getOrderStatus(brokerOrderId, resolvedAccountId);
  }

  async cancelOrder(
    brokerOrderId: string,
    accountId: string | null,
  ): Promise<OrderResponse> {
    const resolvedAccountId = this.requireAccountId(accountId);

    const currentStatus = await this.getOrderStatus(
      brokerOrderId,
      resolvedAccountId,
    );
    if (
      currentStatus.status !== OrderStatus.OPEN &&
      currentStatus.status !== OrderStatus.PARTIALLY_FILLED
    ) {
      throw new OrderCancellationException(
        `Order ${brokerOrderId} cannot be cancelled: it is already ${currentStatus.status}`,
      );
    }

    const body: AngelOneCancelOrderRequestBody = {
      variety: ANGELONE_VARIETY_NORMAL,
      orderid: brokerOrderId,
    };

    await this.request<AngelOneOrderMutationResponseBody>(
      ANGELONE_CANCEL_ORDER_PATH,
      body,
      isAngelOneOrderMutationResponseBody,
      resolvedAccountId,
    ).catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : 'Unknown transport error';
      throw new OrderCancellationException(
        `Failed to cancel order ${brokerOrderId}: ${message}`,
      );
    });

    return this.getOrderStatus(brokerOrderId, resolvedAccountId);
  }

  async exitPosition(
    brokerOrderId: string,
    exitRequest: ExitRequest,
    accountId: string | null,
  ): Promise<OrderResponse> {
    const resolvedAccountId = this.requireAccountId(accountId);
    const entry = await this.findOrderBookEntry(
      brokerOrderId,
      resolvedAccountId,
    );
    const filledQuantity = Number(entry.filledshares);

    if (!Number.isFinite(filledQuantity) || filledQuantity <= 0) {
      throw new OrderPlacementException(
        `Cannot exit order ${brokerOrderId}: it has no filled quantity`,
      );
    }
    if (exitRequest.quantity <= 0 || exitRequest.quantity > filledQuantity) {
      throw new OrderPlacementException(
        `Exit quantity ${exitRequest.quantity} is invalid for order ${brokerOrderId} (filled: ${filledQuantity})`,
      );
    }

    const exitOrderRequest = new OrderRequest(
      entry.exchange,
      entry.tradingsymbol,
      entry.symboltoken,
      // Every entry order this executor places is a BUY (long options), so
      // exiting it is always the opposite side, SELL.
      OrderSide.SELL,
      exitRequest.quantity,
      exitRequest.price !== undefined
        ? OrderPriceType.LIMIT
        : OrderPriceType.MARKET,
      exitRequest.price,
    );

    const exitResponse = await this.submitOrder(
      exitOrderRequest,
      resolvedAccountId,
    );
    this.exitedOrderIds.add(brokerOrderId);
    return exitResponse;
  }

  async getOrderStatus(
    brokerOrderId: string,
    accountId: string | null,
  ): Promise<OrderResponse> {
    const resolvedAccountId = this.requireAccountId(accountId);
    const entry = await this.findOrderBookEntry(
      brokerOrderId,
      resolvedAccountId,
    );
    const response = mapOrderBookEntryToResponse(entry);

    if (this.exitedOrderIds.has(brokerOrderId)) {
      return new OrderResponse(
        response.brokerOrderId,
        OrderStatus.EXITED,
        response.filledQuantity,
        response.averagePrice,
        response.updatedAt,
        response.message,
      );
    }

    return response;
  }

  private requireAccountId(accountId: string | null): string {
    if (!accountId) {
      throw new OrderPlacementException(
        'AngelOneExecutor requires a broker account id — this is a Live-only executor and must never be called without one',
      );
    }
    return accountId;
  }

  private async findOrderBookEntry(
    brokerOrderId: string,
    accountId: string,
  ): Promise<AngelOneOrderBookEntry> {
    const responseBody = await this.request(
      ANGELONE_ORDER_BOOK_PATH,
      undefined,
      isAngelOneOrderBookResponseBody,
      accountId,
      'GET',
    );

    const entries = responseBody.data ?? [];
    const entry = entries.find(
      (candidate) => candidate.orderid === brokerOrderId,
    );
    if (!entry) {
      throw new OrderNotFoundException(
        `No Angel One order found with id ${brokerOrderId}`,
      );
    }
    return entry;
  }

  private async request<T>(
    path: string,
    body: unknown,
    isValidResponse: (value: unknown) => value is T,
    accountId: string,
    method: 'GET' | 'POST' = 'POST',
  ): Promise<T> {
    const session = await this.sessionManager.ensureSession(accountId);
    return this.performRequest<T>(
      path,
      body,
      isValidResponse,
      method,
      session,
      accountId,
      false,
    );
  }

  private async performRequest<T>(
    path: string,
    body: unknown,
    isValidResponse: (value: unknown) => value is T,
    method: 'GET' | 'POST',
    session: BrokerSession,
    accountId: string,
    isRetry: boolean,
  ): Promise<T> {
    const httpRequest: BrokerHttpRequest = {
      method,
      url: `https://apiconnect.angelone.in${path}`,
      headers: this.buildHeaders(session.token.getAccessToken()),
      body,
    };

    const response = await this.safeSend<T>(httpRequest);

    if (!isRetry && this.isSessionExpired(response.status, response.body)) {
      const refreshedSession = await this.sessionManager.refresh(accountId);
      return this.performRequest<T>(
        path,
        body,
        isValidResponse,
        method,
        refreshedSession,
        accountId,
        true,
      );
    }

    if (!isValidResponse(response.body)) {
      throw new BrokerOrderApiException(
        `Unexpected response shape from Angel One order API at ${path}`,
      );
    }

    return response.body;
  }

  private static readonly MAX_TRANSIENT_RETRIES = 2;
  private static readonly RETRY_BASE_DELAY_MS = 300;

  private async safeSend<T>(
    httpRequest: BrokerHttpRequest,
    attempt = 1,
  ): Promise<{ status: number; body: T }> {
    try {
      const response = await this.httpClient.request<T>(httpRequest);
      if (
        response.status >= 500 &&
        attempt <= AngelOneExecutor.MAX_TRANSIENT_RETRIES
      ) {
        await this.delayBeforeRetry(attempt);
        return this.safeSend<T>(httpRequest, attempt + 1);
      }
      return response;
    } catch (error) {
      const name = this.getErrorName(error);
      if (attempt <= AngelOneExecutor.MAX_TRANSIENT_RETRIES) {
        await this.delayBeforeRetry(attempt);
        return this.safeSend<T>(httpRequest, attempt + 1);
      }
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new BrokerOrderApiException(
          `Angel One order API request to ${httpRequest.url} timed out after ${AngelOneExecutor.MAX_TRANSIENT_RETRIES} retries`,
        );
      }
      const message =
        error instanceof Error ? error.message : 'Unknown transport error';
      throw new BrokerOrderApiException(
        `Angel One order API request failed after ${AngelOneExecutor.MAX_TRANSIENT_RETRIES} retries: ${message}`,
      );
    }
  }

  private delayBeforeRetry(attempt: number): Promise<void> {
    const delayMs = AngelOneExecutor.RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
    return new Promise((resolve) => setTimeout(resolve, delayMs));
  }

  private isSessionExpired(status: number, body: unknown): boolean {
    if (status === 401) {
      return true;
    }
    if (typeof body === 'object' && body !== null && 'message' in body) {
      const message = String(
        (body as { message?: unknown }).message,
      ).toLowerCase();
      return (
        message.includes('session') ||
        message.includes('token') ||
        message.includes('invalid') ||
        message.includes('login')
      );
    }
    return false;
  }

  private getErrorName(error: unknown): string | undefined {
    if (typeof error === 'object' && error !== null && 'name' in error) {
      return String(error.name);
    }
    return undefined;
  }

  /**
   * Secure REST order endpoints use `Bearer <jwt>` in Authorization —
   * distinct from SmartWebSocketV2, which sends the raw JWT (see
   * `AngelOneMarketDataProvider`). Plus the standard SmartAPI header set —
   * see `angelone-client-network-info.util.ts` for how local IP/MAC/public
   * IP are derived (mirrors Angel One's own official SDK fallback
   * behavior, never invented values).
   */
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
}
