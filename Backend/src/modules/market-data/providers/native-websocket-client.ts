import { Injectable } from '@nestjs/common';
import { MarketDataProviderException } from '../exceptions/market-data-provider.exception';
import type {
  IWebSocketClient,
  WebSocketCloseInfo,
} from './websocket-client.interface';

/**
 * A real, generic WebSocket client built on Node's native global WebSocket
 * (stable since Node 22) — this would work against any real WS endpoint.
 * It is not exercised against Angel One's real feed in this environment (no
 * live credentials); AngelOneMarketDataProvider is unit-tested against a fake
 * IWebSocketClient instead. Same "real but unverified against the live
 * broker" posture as FetchBrokerHttpClient. `binaryType` is forced to
 * `arraybuffer` because Angel One's live market feed is a binary protocol —
 * without this, Node's native WebSocket delivers binary frames as a `Blob`,
 * which can't be synchronously parsed.
 */
@Injectable()
export class NativeWebSocketClient implements IWebSocketClient {
  private socket: WebSocket | null = null;
  private messageHandler: ((data: string | ArrayBuffer) => void) | null = null;
  private openHandler: (() => void) | null = null;
  private closeHandler: ((info: WebSocketCloseInfo) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;

  connect(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.binaryType = 'arraybuffer';
      this.socket = socket;

      let settled = false;
      let closeInfo: WebSocketCloseInfo | null = null;

      // The WHATWG WebSocket spec deliberately gives the 'error' event zero
      // diagnostic detail (no code, no reason, no status) — the real cause
      // (auth rejected, DNS failure, TLS failure, server-side close) only
      // ever surfaces on the 'close' event that always follows it. Since
      // 'error' typically fires first, rejecting immediately from it (the
      // previous behavior) threw away that detail forever, producing
      // exactly the unhelpful "WebSocket connection error for wss://..."
      // logs this was debugged from. Deferring settlement by one microtask
      // lets a same-tick 'close' populate `closeInfo` first, without ever
      // blocking indefinitely — if 'close' never arrives (this codebase's
      // existing error-only test), the deferred rejection still fires with
      // whatever's available.
      const settleWithError = (baseMessage: string): void => {
        if (settled) return;
        settled = true;
        const detail = closeInfo
          ? ` (closeCode=${closeInfo.code ?? 'unknown'}${
              closeInfo.reason ? `, closeReason=${closeInfo.reason}` : ''
            })`
          : '';
        const error = new MarketDataProviderException(
          `${baseMessage}${detail}`,
        );
        this.errorHandler?.(error);
        reject(error);
      };

      socket.addEventListener('open', () => {
        settled = true;
        this.openHandler?.();
        resolve();
      });
      socket.addEventListener('message', (event: MessageEvent) => {
        const data: string | ArrayBuffer =
          typeof event.data === 'string' || event.data instanceof ArrayBuffer
            ? event.data
            : String(event.data);
        this.messageHandler?.(data);
      });
      socket.addEventListener('close', (event: CloseEvent) => {
        closeInfo = { code: event.code, reason: event.reason };
        this.closeHandler?.(closeInfo);
        if (!settled) {
          queueMicrotask(() =>
            settleWithError(`WebSocket connection closed for ${url}`),
          );
        }
      });
      socket.addEventListener('error', () => {
        if (!settled) {
          queueMicrotask(() =>
            settleWithError(`WebSocket connection error for ${url}`),
          );
        }
      });
    });
  }

  disconnect(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.socket) {
        resolve();
        return;
      }
      this.socket.addEventListener('close', () => resolve(), { once: true });
      this.socket.close();
    });
  }

  send(data: string): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      throw new MarketDataProviderException(
        'Cannot send: WebSocket connection is not open',
      );
    }
    this.socket.send(data);
  }

  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  onMessage(handler: (data: string | ArrayBuffer) => void): void {
    this.messageHandler = handler;
  }

  onOpen(handler: () => void): void {
    this.openHandler = handler;
  }

  onClose(handler: (info: WebSocketCloseInfo) => void): void {
    this.closeHandler = handler;
  }

  onError(handler: (error: Error) => void): void {
    this.errorHandler = handler;
  }
}
