import { Result } from '@shared/types/result';
import { BrokerOrderApiException } from '../exceptions/broker-order-api.exception';
import { OrderRequest } from '../models/order-request.model';
import { OrderModification } from '../models/order-modification.model';
import { OrderResponse } from '../models/order-response.model';
import { OrderSide } from '../models/order-side.enum';
import { OrderPriceType } from '../models/order-price-type.enum';
import { OrderStatus } from '../models/order-status.enum';
import type { AngelOneOrderBookEntry } from './angelone-order-raw.dto';
import type {
  AngelOneModifyOrderRequestBody,
  AngelOnePlaceOrderRequestBody,
} from './angelone-order-raw.dto';
import {
  ANGELONE_DURATION_DAY,
  ANGELONE_PRODUCT_TYPE_INTRADAY,
  ANGELONE_VARIETY_NORMAL,
} from './angelone-executor.constants';

/**
 * Angel One's own documented order-status strings (lowercase, per its
 * publicly published Orders API reference). "trigger pending"/"modified"/
 * "*pending"/"*req received" are all transitional-open states — this
 * executor only ever places plain intraday orders (no bracket/cover
 * variety), so no terminal state beyond these four is expected. Never
 * guesses: an unrecognized status string is a Result failure, mirroring
 * this codebase's existing broker-adapter discipline.
 */
const STATUS_MAP: Record<string, OrderStatus> = {
  'put order req received': OrderStatus.OPEN,
  'validation pending': OrderStatus.OPEN,
  'open pending': OrderStatus.OPEN,
  'modify pending': OrderStatus.OPEN,
  'cancel pending': OrderStatus.OPEN,
  'after market order req received': OrderStatus.OPEN,
  'trigger pending': OrderStatus.OPEN,
  open: OrderStatus.OPEN,
  modified: OrderStatus.OPEN,
  complete: OrderStatus.FILLED,
  cancelled: OrderStatus.CANCELLED,
  rejected: OrderStatus.REJECTED,
};

export function buildPlaceOrderRequestBody(
  request: OrderRequest,
): AngelOnePlaceOrderRequestBody {
  return {
    variety: ANGELONE_VARIETY_NORMAL,
    tradingsymbol: request.tradingSymbol,
    symboltoken: request.instrumentToken,
    transactiontype: request.side === OrderSide.BUY ? 'BUY' : 'SELL',
    exchange: request.exchange,
    ordertype: request.priceType === OrderPriceType.LIMIT ? 'LIMIT' : 'MARKET',
    producttype: ANGELONE_PRODUCT_TYPE_INTRADAY,
    duration: ANGELONE_DURATION_DAY,
    price:
      request.priceType === OrderPriceType.LIMIT
        ? String(request.price ?? 0)
        : '0',
    squareoff: '0',
    stoploss: '0',
    quantity: String(request.quantity),
    triggerprice: request.triggerPrice ? String(request.triggerPrice) : '0',
  };
}

/**
 * Angel One's modifyOrder API is stateless — the full current
 * order details must be resent (per `smartConnect.py`'s `modifyOrder`,
 * which posts the caller-supplied param dict verbatim) rather than just a
 * delta, so the caller must supply the current order-book entry.
 */
export function buildModifyOrderRequestBody(
  entry: Pick<
    AngelOneOrderBookEntry,
    | 'orderid'
    | 'tradingsymbol'
    | 'symboltoken'
    | 'exchange'
    | 'quantity'
    | 'price'
  >,
  changes: OrderModification,
): AngelOneModifyOrderRequestBody {
  const currentPrice = entry.price;
  const priceType =
    changes.priceType ??
    (currentPrice > 0 ? OrderPriceType.LIMIT : OrderPriceType.MARKET);

  return {
    variety: ANGELONE_VARIETY_NORMAL,
    orderid: entry.orderid,
    tradingsymbol: entry.tradingsymbol,
    symboltoken: entry.symboltoken,
    transactiontype: 'BUY',
    exchange: entry.exchange,
    ordertype: priceType === OrderPriceType.LIMIT ? 'LIMIT' : 'MARKET',
    producttype: ANGELONE_PRODUCT_TYPE_INTRADAY,
    duration: ANGELONE_DURATION_DAY,
    price: String(changes.price ?? currentPrice),
    squareoff: '0',
    stoploss: '0',
    quantity: String(changes.quantity ?? entry.quantity),
  };
}

/** Never guesses: an unrecognized status string is a Result failure, not a silent default. */
export function mapAngelOneOrderStatus(
  rawStatus: string,
): Result<OrderStatus, string> {
  const normalized = rawStatus.trim().toLowerCase();
  const mapped = STATUS_MAP[normalized];
  if (!mapped) {
    return Result.fail(`Unrecognized Angel One order status: "${rawStatus}"`);
  }
  return Result.ok(mapped);
}

export function mapOrderBookEntryToResponse(
  entry: AngelOneOrderBookEntry,
): OrderResponse {
  const statusResult = mapAngelOneOrderStatus(entry.orderstatus);
  if (statusResult.isFailure) {
    throw new BrokerOrderApiException(statusResult.error);
  }

  const filledQuantity = Number(entry.filledshares);
  const averagePriceRaw = entry.averageprice;

  return new OrderResponse(
    entry.orderid,
    statusResult.value,
    Number.isFinite(filledQuantity) ? filledQuantity : 0,
    Number.isFinite(averagePriceRaw) && averagePriceRaw > 0
      ? averagePriceRaw
      : null,
    entry.updatetime ? new Date(entry.updatetime) : new Date(),
    entry.text ?? undefined,
  );
}
