export enum MarketDataConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  /** Obtaining/renewing a broker session (e.g. Angel One's TOTP login) before the WebSocket transport is opened. */
  AUTHENTICATING = 'AUTHENTICATING',
  /** WebSocket transport is open, but no valid market-data tick has been parsed on this connection yet — never treated as "live" by any consumer. */
  CONNECTED = 'CONNECTED',
  /** At least one valid tick has been successfully parsed on the CURRENT connection. The only state that may be shown to the frontend as a genuinely live price. Reset to CONNECTED/CONNECTING on every reconnect — a fresh tick is always required to return to LIVE. */
  LIVE = 'LIVE',
  RECONNECTING = 'RECONNECTING',
}
