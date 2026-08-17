import { Injectable } from '@nestjs/common';
import WebSocket from 'ws';
import { MarketDataProviderException } from '../exceptions/market-data-provider.exception';
import type {
  IWebSocketClient,
  WebSocketCloseInfo,
} from './websocket-client.interface';

/**
 * A `ws`-package-backed WebSocket client — unlike `NativeWebSocketClient`
 * (built on Node's WHATWG-spec-only global `WebSocket`, which cannot set
 * custom handshake headers), this client supports arbitrary connect-time
 * headers, which Angel One SmartAPI's WebSocket 2.0 requires for auth
 * (`Authorization`, `x-api-key`, `x-client-code`, `x-feed-token`). Not
 * exercised against Angel One's real feed in this environment (no live
 * credentials); AngelOneMarketDataProvider is unit-tested against a fake
 * IWebSocketClient instead — same "real but unverified against the live
 * broker" posture as every other broker adapter in this codebase.
 */
@Injectable()
export class WsLibraryWebSocketClient implements IWebSocketClient {
  private socket: WebSocket | null = null;
  private messageHandler: ((data: string | ArrayBuffer) => void) | null = null;
  private openHandler: (() => void) | null = null;
  private closeHandler: ((info: WebSocketCloseInfo) => void) | null = null;
  private errorHandler: ((error: Error) => void) | null = null;

  connect(url: string, headers?: Record<string, string>): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, { headers });
      this.socket = socket;

      let settled = false;
      let closeInfo: WebSocketCloseInfo | null = null;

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

      socket.on('open', () => {
        settled = true;
        this.openHandler?.();
        resolve();
      });
      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) {
          const buffer = Buffer.isBuffer(data)
            ? data
            : Array.isArray(data)
              ? Buffer.concat(data)
              : Buffer.from(data);
          const arrayBuffer = buffer.buffer.slice(
            buffer.byteOffset,
            buffer.byteOffset + buffer.byteLength,
          ) as ArrayBuffer;
          this.messageHandler?.(arrayBuffer);
        } else {
          const text = Buffer.isBuffer(data)
            ? data.toString('utf8')
            : Array.isArray(data)
              ? Buffer.concat(data).toString('utf8')
              : Buffer.from(data).toString('utf8');
          this.messageHandler?.(text);
        }
      });
      socket.on('close', (code: number, reason: Buffer) => {
        closeInfo = { code, reason: reason.toString() };
        this.closeHandler?.(closeInfo);
        if (!settled) {
          queueMicrotask(() =>
            settleWithError(`WebSocket connection closed for ${url}`),
          );
        }
      });
      socket.on('error', () => {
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
      this.socket.once('close', () => resolve());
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
