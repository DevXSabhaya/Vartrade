import type { BrokerId } from '../../registry/models/broker-id.enum';

/** Persisted, non-secret shape of a saved broker account — what BrokerAccountService/Controller work with. Credentials are never included: they live only in the repository's encrypted column and are read back out only at the moment of activation. */
export interface BrokerAccount {
  readonly accountId: string;
  readonly userId: string;
  readonly brokerId: BrokerId;
  readonly displayName: string;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly lastConnectedAt: Date | null;
  readonly lastError: string | null;
}

/**
 * Broker-specific secret material for a saved account, keyed by the field
 * keys that broker's `BrokerMetadata.credentialFields` declares (`clientId`/
 * `accessToken` for a given broker). Deliberately opaque here — the repository
 * only ever stores/retrieves this as an encrypted JSON blob; only the
 * broker-specific adapter boundary (e.g. `BrokerAccountService.activate`
 * reading `credentials.clientId`/`credentials.accessToken` for a given broker) ever
 * assumes specific keys.
 */
export type BrokerAccountCredentials = Record<string, string>;
