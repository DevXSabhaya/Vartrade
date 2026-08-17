export interface WebSocketCloseInfo {
  readonly code?: number;
  readonly reason?: string;
}

/**
 * A thin, generic WebSocket transport abstraction — any WS-based market data
 * provider (AngelOneMarketDataProvider today) depends on this rather than a
 * concrete socket library, so the real transport can be swapped or mocked
 * without touching provider business logic. `data` is `ArrayBuffer` for
 * binary frames (Angel One's live market feed is a binary protocol) and
 * `string` for text frames.
 */
export interface IWebSocketClient {
  /**
   * `headers` is optional and only meaningfully supported by
   * implementations built on a client that allows setting custom
   * handshake headers (e.g. `ws`-backed clients) — Angel One's SmartAPI
   * WebSocket 2.0 requires `Authorization`/`x-api-key`/`x-client-code`/
   * `x-feed-token` handshake headers, which the WHATWG-spec browser-parity
   * `WebSocket` global (used by `NativeWebSocketClient`, sufficient for
   * a query-param-authenticated feed) cannot send.
   */
  connect(url: string, headers?: Record<string, string>): Promise<void>;
  disconnect(): Promise<void>;
  send(data: string): void;
  isOpen(): boolean;
  onMessage(handler: (data: string | ArrayBuffer) => void): void;
  onOpen(handler: () => void): void;
  onClose(handler: (info: WebSocketCloseInfo) => void): void;
  onError(handler: (error: Error) => void): void;
}
