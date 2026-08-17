/**
 * Angel One SmartAPI WebSocket 2.0 endpoint and subscribe/unsubscribe
 * action codes — verified against Angel One's own official
 * `smartapi-python` reference client (`SmartApi/smartWebSocketV2.py`) and
 * public SmartAPI documentation/forum search results, not from memory.
 */
export const ANGELONE_WS_URL = 'wss://smartapisocket.angelone.in/smart-stream';

export const ANGELONE_WS_ACTION_SUBSCRIBE = 1;
export const ANGELONE_WS_ACTION_UNSUBSCRIBE = 0;

/** Subscription mode 1 = LTP-only — the smallest, lowest-risk packet, sufficient for the live-price goal. Modes 2 (Quote) and 3 (SnapQuote) carry volume/OHLC/depth and can be added later without changing this pipeline. */
export const ANGELONE_WS_MODE_LTP = 1;

/** Angel One caps subscriptions at 1000 token-mode pairs per socket. */
export const ANGELONE_MAX_TOKENS_PER_SUBSCRIBE_MESSAGE = 1000;

/** Angel One requires a periodic text "ping" frame roughly every 10s to keep the connection alive. */
export const ANGELONE_WS_PING_INTERVAL_MS = 10_000;
export const ANGELONE_WS_PING_MESSAGE = 'ping';

export const ANGELONE_MARKET_DATA_WEBSOCKET_CLIENT = Symbol(
  'ANGELONE_MARKET_DATA_WEBSOCKET_CLIENT',
);

/**
 * Exchange segment string -> Angel One's numeric `exchangeType`, confirmed
 * via web search against Angel One's own SmartAPI documentation/forum
 * content (not from memory).
 */
export const ANGELONE_EXCHANGE_TYPE_BY_SEGMENT: Readonly<
  Record<string, number>
> = {
  NSE: 1,
  NFO: 2,
  BSE: 3,
  BFO: 4,
  MCX: 5,
  NCX: 7,
  CDS: 13,
};

export function exchangeTypeForSegment(exchange: string): number | null {
  return ANGELONE_EXCHANGE_TYPE_BY_SEGMENT[exchange.toUpperCase()] ?? null;
}
