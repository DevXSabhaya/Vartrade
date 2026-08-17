import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { EVENT_BUS } from '@core/event-bus/event-bus.constants';
import type { IEventBus } from '@core/event-bus/event-bus.interface';
import { LoggerService } from '@core/logger/logger.service';
import { CorrelationIdStore } from '@core/correlation/correlation-id.store';
import { BrokerSessionManager } from '@modules/broker/broker-auth/broker-session-manager';
import { AngelOneAccountService } from '@modules/broker/broker-auth/angelone-account.service';
import type { BrokerAccountSummary } from '@modules/broker/broker-auth/models/broker-account-summary.model';
import { BrokerId } from '../registry/models/broker-id.enum';
import { BrokerRegistry } from '../registry/broker-registry.service';
import { BrokerStatus } from '../registry/models/broker-status.enum';
import type { BrokerMetadata } from '../registry/models/broker-metadata.model';
import { BROKER_ACCOUNT_REPOSITORY } from './broker-account.constants';
import type { IBrokerAccountRepository } from './repository/broker-account-repository.interface';
import type {
  BrokerAccount,
  BrokerAccountCredentials,
} from './models/broker-account.model';
import { BrokerAccountNotFoundException } from './exceptions/broker-account-not-found.exception';
import { BrokerCredentialsUnreadableException } from './exceptions/broker-credentials-unreadable.exception';
import { BrokerActivationPersistenceException } from './exceptions/broker-activation-persistence.exception';
import { BrokerNotImplementedException } from '../registry/exceptions/broker-not-implemented.exception';
import { BaseException } from '@common/exceptions/base.exception';
import { BrokerAccountAddedEvent } from './events/broker-account-added.event';
import { BrokerAccountActivatedEvent } from './events/broker-account-activated.event';
import { BrokerAccountDisconnectedEvent } from './events/broker-account-disconnected.event';
import { BrokerAccountRemovedEvent } from './events/broker-account-removed.event';

/**
 * What `GET /broker-accounts/:id/summary` actually returns. `supported:
 * false` (every non-Angel-One broker today) means "this broker has no
 * summary adapter" — distinct from every individual field being `null`, which means
 * "this broker supports summaries but this particular value wasn't
 * available right now." The frontend must render these two states
 * differently rather than collapsing both into blank/zero.
 */
export interface BrokerAccountSummaryResponse extends BrokerAccountSummary {
  readonly supported: boolean;
  readonly connectionStatus: BrokerStatus;
  readonly lastUpdatedAt: Date | null;
}

/**
 * Owns the per-user catalog of saved broker accounts and the rules around
 * connecting one of them:
 *  - A user can save any number of broker accounts, for any registered
 *    broker (implemented or not — an unimplemented one just can never be
 *    activated).
 *  - Every account holds its **own independent** `BrokerSessionManager`
 *    session, keyed by `accountId` — activating one account never touches
 *    any other account's session, whether owned by the same user or a
 *    different one. Any number of a user's accounts can be simultaneously
 *    connected; `isActive` here means "this account currently has an
 *    established (or last-attempted) session," not "the one used for Live
 *    trading" — that's a separate, explicit selection owned by
 *    `TradingModeService`/`UserTradingPreference`.
 *  - `disconnect` tears down only that account's runtime broker session
 *    (`BrokerSessionManager.logout(accountId)`) — the saved account record
 *    is untouched, so reconnecting never requires re-onboarding.
 *  - `reconnect` is a no-op once that account is already authenticated — it
 *    only actually re-authenticates when its session has expired.
 *  - `remove` is the only operation that deletes the saved record.
 */
@Injectable()
export class BrokerAccountService {
  constructor(
    @Inject(BROKER_ACCOUNT_REPOSITORY)
    private readonly repository: IBrokerAccountRepository,
    private readonly brokerRegistry: BrokerRegistry,
    private readonly brokerSessionManager: BrokerSessionManager,
    private readonly angelOneAccountService: AngelOneAccountService,
    @Inject(EVENT_BUS) private readonly eventBus: IEventBus,
    private readonly logger: LoggerService,
  ) {}

  async addAccount(
    userId: string,
    brokerId: BrokerId,
    displayName: string,
    credentials: BrokerAccountCredentials,
  ): Promise<BrokerAccount> {
    const { metadata } = this.brokerRegistry.get(brokerId); // throws UnknownBrokerException if not registered
    this.assertCredentialsMatchDeclaredFields(metadata, credentials);

    const now = new Date();
    const account: BrokerAccount = {
      accountId: randomUUID(),
      userId,
      brokerId,
      displayName,
      isActive: false,
      createdAt: now,
      updatedAt: now,
      lastConnectedAt: null,
      lastError: null,
    };
    await this.repository.create(account, credentials);
    this.eventBus.publish(
      new BrokerAccountAddedEvent(userId, account.accountId, brokerId),
    );
    return account;
  }

  async listAccounts(userId: string): Promise<BrokerAccount[]> {
    return this.repository.findAllByUser(userId);
  }

  async getAccount(userId: string, accountId: string): Promise<BrokerAccount> {
    const account = await this.repository.findById(userId, accountId);
    if (!account) {
      throw new BrokerAccountNotFoundException(accountId);
    }
    return account;
  }

  /** Live status for a saved account — never trusted from the persisted `isActive` flag alone, since the runtime session may have since expired or been disconnected. */
  getRuntimeStatus(account: BrokerAccount): BrokerStatus {
    if (!this.brokerRegistry.isImplemented(account.brokerId)) {
      return BrokerStatus.NOT_IMPLEMENTED;
    }
    if (!account.isActive) {
      return BrokerStatus.NOT_CONNECTED;
    }
    const authState = this.brokerSessionManager.getAuthState(account.accountId);
    if (authState === 'AUTHENTICATED') {
      return BrokerStatus.CONNECTED;
    }
    if (authState === 'REAUTH_REQUIRED') {
      return BrokerStatus.REAUTH_REQUIRED;
    }
    return BrokerStatus.NOT_CONNECTED;
  }

  async activate(userId: string, accountId: string): Promise<BrokerAccount> {
    const account = await this.getAccount(userId, accountId);
    const metadata = this.brokerRegistry.get(account.brokerId).metadata;
    if (!metadata.isImplemented) {
      throw new BrokerNotImplementedException(metadata.displayName);
    }

    this.logger.log(
      `broker-account activate starting [userId=${userId} accountId=${accountId} brokerId=${account.brokerId} correlationId=${CorrelationIdStore.getId()}]`,
      'BrokerAccountService',
    );

    let credentials: BrokerAccountCredentials;
    try {
      credentials = await this.repository.getCredentials(userId, accountId);
    } catch (error) {
      // Decryption failures (e.g. TOKEN_ENCRYPTION_KEY mismatch, corrupted
      // payload) are not broker-auth failures — surface them distinctly so
      // the user knows to re-add the account rather than just retrying.
      this.logger.error(
        `broker-account activate failed to read stored credentials [userId=${userId} accountId=${accountId} brokerId=${account.brokerId} correlationId=${CorrelationIdStore.getId()}]: ${this.describeError(error)}`,
        error instanceof Error ? error.stack : undefined,
        'BrokerAccountService',
      );
      await this.repository
        .recordConnectionOutcome(
          userId,
          accountId,
          'Stored credentials could not be read',
        )
        .catch(() => undefined);
      throw new BrokerCredentialsUnreadableException(accountId);
    }

    try {
      await this.brokerSessionManager.reconnectWithToken(
        accountId,
        credentials.accessToken,
        credentials.clientId,
      );
    } catch (error) {
      await this.repository.recordConnectionOutcome(
        userId,
        accountId,
        this.describeError(error),
      );
      if (error instanceof BaseException) {
        throw error;
      }
      // An unexpected (non-domain) exception from the broker-auth layer —
      // never leak it raw; log the real cause with a correlation ID and
      // surface a safe, generic broker-auth failure instead.
      this.logger.error(
        `broker-account activate unexpected broker-auth failure [userId=${userId} accountId=${accountId} brokerId=${account.brokerId} correlationId=${CorrelationIdStore.getId()}]: ${this.describeError(error)}`,
        error instanceof Error ? error.stack : undefined,
        'BrokerAccountService',
      );
      throw error;
    }

    // Broker authentication has already succeeded by this point (a real
    // session exists in BrokerSessionManager) — a failure here is a
    // persistence problem, never a credentials/broker-auth one, so it gets
    // its own stage-tagged log line and a distinct exception rather than
    // falling through to the generic 500 fallback.
    try {
      const activated = await this.repository.markActive(userId, accountId);
      this.eventBus.publish(
        new BrokerAccountActivatedEvent(userId, accountId, account.brokerId),
      );
      return activated;
    } catch (error) {
      this.logger.error(
        `broker-account activate failed to persist active status after a successful broker session was established [userId=${userId} accountId=${accountId} brokerId=${account.brokerId} correlationId=${CorrelationIdStore.getId()}]: ${this.describeError(error)}`,
        error instanceof Error ? error.stack : undefined,
        'BrokerAccountService',
      );
      throw new BrokerActivationPersistenceException(accountId);
    }
  }

  /** Only actually re-authenticates when this account's session has expired — a healthy session is left untouched. */
  async reconnect(userId: string, accountId: string): Promise<BrokerAccount> {
    if (this.brokerSessionManager.getAuthState(accountId) === 'AUTHENTICATED') {
      return this.getAccount(userId, accountId);
    }
    return this.activate(userId, accountId);
  }

  /** Tears down only this account's runtime session — the saved account record (and its isActive flag) is untouched, so reconnecting never re-triggers onboarding. Other accounts' sessions (this user's or any other user's) are entirely unaffected. */
  async disconnect(userId: string, accountId: string): Promise<BrokerAccount> {
    const account = await this.getAccount(userId, accountId);
    await this.brokerSessionManager.logout(accountId);
    this.eventBus.publish(
      new BrokerAccountDisconnectedEvent(userId, accountId),
    );
    return account;
  }

  async remove(userId: string, accountId: string): Promise<void> {
    const account = await this.getAccount(userId, accountId);
    if (account.isActive) {
      await this.brokerSessionManager.logout(accountId).catch(() => undefined);
    }
    await this.repository.delete(userId, accountId);
    this.eventBus.publish(new BrokerAccountRemovedEvent(userId, accountId));
  }

  /**
   * The real broker account summary for one of this user's own accounts —
   * ownership is enforced by `getAccount` (throws `BrokerAccountNotFoundException`
   * for an account that isn't this user's, exactly like every other method
   * here), and the data itself always comes from that account's own,
   * independent `BrokerSessionManager` session (never a shared/env
   * credential — see `MarketDataCredentialProvider` for the one legitimate
   * exception to that rule, which this is not). `ensureSession` throws
   * `BrokerSessionExpiredException` when this account has no valid session,
   * which the controller surfaces as a clear "reconnect required" error —
   * never a fabricated summary.
   */
  async getAccountSummary(
    userId: string,
    accountId: string,
  ): Promise<BrokerAccountSummaryResponse> {
    const account = await this.getAccount(userId, accountId);
    if (account.brokerId !== BrokerId.ANGEL_ONE) {
      // Every broker other than Angel One has no real summary adapter yet —
      // an explicit "unsupported" response, never a fake zeroed-out summary.
      return {
        supported: false,
        connectionStatus: this.getRuntimeStatus(account),
        lastUpdatedAt: null,
        availableBalance: null,
        usedMargin: null,
        availableMargin: null,
        todaysRealizedPnl: null,
        unrealizedPnl: null,
      };
    }

    const session = await this.brokerSessionManager.ensureSession(accountId);
    const summary =
      await this.angelOneAccountService.getAccountSummary(session);
    return {
      supported: true,
      connectionStatus: this.getRuntimeStatus(account),
      lastUpdatedAt: new Date(),
      ...summary,
    };
  }

  /**
   * Rejects credentials missing a key this broker's `credentialFields`
   * declares as required, or carrying a key that isn't one of them — a
   * generic `Record<string, string>` payload otherwise has no shape
   * enforcement of its own. Brokers with no declared fields yet (every
   * unimplemented one) skip this check entirely, since there's nothing to
   * validate against; `activate()` already refuses to actually connect one
   * regardless.
   */
  private assertCredentialsMatchDeclaredFields(
    metadata: BrokerMetadata,
    credentials: BrokerAccountCredentials,
  ): void {
    if (metadata.credentialFields.length === 0) {
      return;
    }
    const declaredKeys = new Set(metadata.credentialFields.map((f) => f.key));
    const providedKeys = Object.keys(credentials);

    const missing = metadata.credentialFields
      .map((f) => f.key)
      .filter((key) => !credentials[key]?.trim());
    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing required credential field(s) for ${metadata.displayName}: ${missing.join(', ')}`,
      );
    }
    const unknown = providedKeys.filter((key) => !declaredKeys.has(key));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Unknown credential field(s) for ${metadata.displayName}: ${unknown.join(', ')}`,
      );
    }
  }

  private describeError(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown broker error';
  }
}
