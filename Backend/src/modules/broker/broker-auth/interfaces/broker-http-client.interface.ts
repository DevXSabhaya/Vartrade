export interface BrokerHttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export interface BrokerHttpResponse<T = unknown> {
  status: number;
  body: T;
}

/**
 * Isolates AngelOneBrokerAuth/AngelOneExecutor from the transport (fetch
 * today). Tests inject a fully mocked implementation of this interface, so
 * no automated test ever makes a real network call. `PUT`/`DELETE` are
 * part of the generic method set even though Angel One's own REST
 * endpoints only ever use GET/POST, so a future broker adapter needing
 * them doesn't require an interface change.
 */
export interface IBrokerHttpClient {
  request<T = unknown>(req: BrokerHttpRequest): Promise<BrokerHttpResponse<T>>;
}
