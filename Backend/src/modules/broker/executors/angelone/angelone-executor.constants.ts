/**
 * Angel One SmartAPI order endpoint paths, verified against Angel One's own
 * official `smartapi-python` reference client source
 * (`SmartApi/smartConnect.py`'s `placeOrder`/`modifyOrder`/`cancelOrder`/
 * `orderBook` methods and its README's documented `orderparams` example) —
 * not from memory. Response field names for the order-book entry shape
 * follow Angel One's publicly documented Orders API schema; not exercised
 * against the real API in this environment (no live credentials) — verify
 * against a real/sandbox account before enabling Live trading, same caveat
 * every broker adapter in this codebase carries.
 */
export const ANGELONE_ORDER_BASE_PATH = '/rest/secure/angelbroking/order/v1';
export const ANGELONE_PLACE_ORDER_PATH = `${ANGELONE_ORDER_BASE_PATH}/placeOrder`;
export const ANGELONE_MODIFY_ORDER_PATH = `${ANGELONE_ORDER_BASE_PATH}/modifyOrder`;
export const ANGELONE_CANCEL_ORDER_PATH = `${ANGELONE_ORDER_BASE_PATH}/cancelOrder`;
export const ANGELONE_ORDER_BOOK_PATH = `${ANGELONE_ORDER_BASE_PATH}/getOrderBook`;

export const ANGELONE_VARIETY_NORMAL = 'NORMAL';
export const ANGELONE_PRODUCT_TYPE_INTRADAY = 'INTRADAY';
export const ANGELONE_DURATION_DAY = 'DAY';

export const ANGELONE_ORDER_HTTP_CLIENT = Symbol('ANGELONE_ORDER_HTTP_CLIENT');
