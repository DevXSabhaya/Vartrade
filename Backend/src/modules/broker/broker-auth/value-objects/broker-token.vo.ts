import { inspect } from 'node:util';

/**
 * Wraps the broker session's own access token (Angel One's JWT for
 * account/order-execution auth) — never logged, never serialized in full.
 */
export class BrokerToken {
  constructor(private readonly accessToken: string) {}

  getAccessToken(): string {
    return this.accessToken;
  }

  toJSON(): Record<string, unknown> {
    return {
      accessToken: '[REDACTED]',
    };
  }

  toString(): string {
    return 'BrokerToken([REDACTED])';
  }

  [inspect.custom](): string {
    return this.toString();
  }
}
