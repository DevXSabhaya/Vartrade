/**
 * Angel One's order-mutation request body — field names verified against
 * Angel One's official `smartapi-python` README's documented `orderparams`
 * example (`variety, tradingsymbol, symboltoken, transactiontype, exchange,
 * ordertype, producttype, duration, price, squareoff, stoploss, quantity`)
 * and `smartConnect.py`'s `cancelOrder({variety, orderid})`/`modifyOrder`
 * source (modifyOrder posts the same param shape plus `orderid`). All
 * numeric-looking fields are sent as strings, matching the official
 * example exactly.
 */
export interface AngelOnePlaceOrderRequestBody {
  variety: string;
  tradingsymbol: string;
  symboltoken: string;
  transactiontype: 'BUY' | 'SELL';
  exchange: string;
  ordertype: 'MARKET' | 'LIMIT' | 'STOPLOSS_LIMIT' | 'STOPLOSS_MARKET';
  producttype: string;
  duration: string;
  price: string;
  squareoff: string;
  stoploss: string;
  quantity: string;
  triggerprice?: string;
}

export interface AngelOneModifyOrderRequestBody extends AngelOnePlaceOrderRequestBody {
  orderid: string;
}

export interface AngelOneCancelOrderRequestBody {
  variety: string;
  orderid: string;
}

/**
 * Angel One wraps every REST response in a common envelope
 * (`{status, message, errorcode, data}`), confirmed via the same
 * `loginByPassword` response shape already verified for auth — order
 * endpoints follow the same convention.
 */
export interface AngelOneOrderMutationResponseBody {
  status: boolean;
  message?: string;
  errorcode?: string;
  data?: {
    script?: string;
    orderid?: string;
    uniqueorderid?: string;
  };
}

/**
 * One entry in Angel One's order book (`getOrderBook`) — field names per
 * Angel One's publicly documented Orders API response schema. Not
 * exercised against the real API in this environment — verify against a
 * real/sandbox account before enabling Live trading.
 */
export interface AngelOneOrderBookEntry {
  variety: string;
  ordertype: string;
  producttype: string;
  duration: string;
  price: number;
  triggerprice: number;
  quantity: string;
  disclosedquantity: string;
  squareoff: number;
  stoploss: number;
  tradingsymbol: string;
  transactiontype: string;
  exchange: string;
  symboltoken: string;
  instrumenttype?: string;
  filledshares: string;
  unfilledshares: string;
  averageprice: number;
  orderid: string;
  uniqueorderid?: string;
  text?: string;
  status: string;
  orderstatus: string;
  updatetime: string;
}

export interface AngelOneOrderBookResponseBody {
  status: boolean;
  message?: string;
  errorcode?: string;
  data?: AngelOneOrderBookEntry[] | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isAngelOneOrderMutationResponseBody(
  value: unknown,
): value is AngelOneOrderMutationResponseBody {
  if (!isRecord(value)) {
    return false;
  }
  return typeof value.status === 'boolean';
}

function isAngelOneOrderBookEntry(
  value: unknown,
): value is AngelOneOrderBookEntry {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.orderid === 'string' &&
    typeof value.orderstatus === 'string' &&
    typeof value.symboltoken === 'string'
  );
}

export function isAngelOneOrderBookResponseBody(
  value: unknown,
): value is AngelOneOrderBookResponseBody {
  if (!isRecord(value)) {
    return false;
  }
  if (typeof value.status !== 'boolean') {
    return false;
  }
  if (value.data === undefined || value.data === null) {
    return true;
  }
  return (
    Array.isArray(value.data) && value.data.every(isAngelOneOrderBookEntry)
  );
}
