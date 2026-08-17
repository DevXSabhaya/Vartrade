import type { IEventBus } from '@core/event-bus/event-bus.interface';
import type { LoggerService } from '@core/logger/logger.service';
import type { BrokerSessionManager } from '@modules/broker/broker-auth/broker-session-manager';
import type { AngelOneAccountService } from '@modules/broker/broker-auth/angelone-account.service';
import { BrokerRegistry } from '../registry/broker-registry.service';
import { BrokerId } from '../registry/models/broker-id.enum';
import { NO_FEATURE_FLAGS } from '../registry/models/broker-feature-flags.model';
import type { BrokerDefinition } from '../registry/interfaces/broker-definition.interface';
import { PlaceholderBrokerAuth } from '../registry/placeholder/placeholder-broker-auth';
import { PlaceholderBrokerExecutor } from '../registry/placeholder/placeholder-broker-executor';
import { BrokerNotImplementedException } from '../registry/exceptions/broker-not-implemented.exception';
import { BrokerAccountService } from './broker-account.service';
import { BrokerAccountNotFoundException } from './exceptions/broker-account-not-found.exception';
import { BrokerCredentialsUnreadableException } from './exceptions/broker-credentials-unreadable.exception';
import { BrokerActivationPersistenceException } from './exceptions/broker-activation-persistence.exception';
import type { IBrokerAccountRepository } from './repository/broker-account-repository.interface';
import type { BrokerAccount } from './models/broker-account.model';

function definition(id: BrokerId, isImplemented: boolean): BrokerDefinition {
  return {
    metadata: {
      id,
      displayName: id,
      capabilities: [],
      featureFlags: NO_FEATURE_FLAGS,
      isImplemented,
      credentialFields: [],
      connectionInstructions: [],
    },
    auth: new PlaceholderBrokerAuth(id),
    executor: new PlaceholderBrokerExecutor(id),
  };
}

function account(overrides: Partial<BrokerAccount> = {}): BrokerAccount {
  return {
    accountId: 'acc-1',
    userId: 'user-1',
    brokerId: BrokerId.ANGEL_ONE,
    displayName: 'My Angel One',
    isActive: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    lastConnectedAt: null,
    lastError: null,
    ...overrides,
  };
}

describe('BrokerAccountService', () => {
  let repository: jest.Mocked<IBrokerAccountRepository>;
  let registry: BrokerRegistry;
  let sessionManager: jest.Mocked<
    Pick<
      BrokerSessionManager,
      'reconnectWithToken' | 'logout' | 'getAuthState' | 'ensureSession'
    >
  >;
  let angelOneAccountService: jest.Mocked<
    Pick<AngelOneAccountService, 'getAccountSummary'>
  >;
  let eventBus: jest.Mocked<IEventBus>;
  let logger: jest.Mocked<
    Pick<LoggerService, 'log' | 'error' | 'warn' | 'debug' | 'verbose'>
  >;
  let service: BrokerAccountService;

  beforeEach(() => {
    repository = {
      create: jest.fn().mockResolvedValue(undefined),
      findAllByUser: jest.fn(),
      findById: jest.fn(),
      getCredentials: jest.fn(),
      getCredentialsByAccountId: jest.fn(),
      markActive: jest.fn(),
      recordConnectionOutcome: jest.fn().mockResolvedValue(undefined),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    registry = new BrokerRegistry([
      definition(BrokerId.ANGEL_ONE, true),
      definition(BrokerId.ZERODHA, false),
    ]);
    sessionManager = {
      reconnectWithToken: jest.fn(),
      logout: jest.fn().mockResolvedValue(undefined),
      getAuthState: jest.fn().mockReturnValue('DISCONNECTED'),
      ensureSession: jest.fn(),
    };
    angelOneAccountService = {
      getAccountSummary: jest.fn(),
    };
    eventBus = {
      publish: jest.fn(),
      subscribe: jest.fn(),
      subscribeToAll: jest.fn(),
    };
    logger = {
      log: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      debug: jest.fn(),
      verbose: jest.fn(),
    };
    service = new BrokerAccountService(
      repository,
      registry,
      sessionManager as unknown as BrokerSessionManager,
      angelOneAccountService as unknown as AngelOneAccountService,
      eventBus,
      logger as unknown as LoggerService,
    );
  });

  describe('addAccount', () => {
    it('persists a new account and publishes an event', async () => {
      const created = await service.addAccount(
        'user-1',
        BrokerId.ANGEL_ONE,
        'My Angel One',
        { clientId: 'C1', accessToken: 'T1' },
      );

      expect(created.isActive).toBe(false);
      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'user-1',
          brokerId: BrokerId.ANGEL_ONE,
        }),
        { clientId: 'C1', accessToken: 'T1' },
      );
      expect(eventBus.publish).toHaveBeenCalled();
    });

    it('allows adding an account for a not-yet-implemented broker', async () => {
      await expect(
        service.addAccount('user-1', BrokerId.ANGEL_ONE, 'My Angel One', {
          clientId: 'C1',
          accessToken: 'T1',
        }),
      ).resolves.toBeDefined();
    });

    describe('with a broker that declares credentialFields', () => {
      let registryWithFields: BrokerRegistry;
      let serviceWithFields: BrokerAccountService;

      beforeEach(() => {
        const angelOneDef = definition(BrokerId.ANGEL_ONE, true);
        registryWithFields = new BrokerRegistry([
          {
            ...angelOneDef,
            metadata: {
              ...angelOneDef.metadata,
              credentialFields: [
                { key: 'clientId', label: 'Client ID', type: 'text' },
                { key: 'accessToken', label: 'Access token', type: 'password' },
              ],
            },
          },
        ]);
        serviceWithFields = new BrokerAccountService(
          repository,
          registryWithFields,
          sessionManager as unknown as BrokerSessionManager,
          angelOneAccountService as unknown as AngelOneAccountService,
          eventBus,
          logger as unknown as LoggerService,
        );
      });

      it('rejects credentials missing a declared required field', async () => {
        await expect(
          serviceWithFields.addAccount(
            'user-1',
            BrokerId.ANGEL_ONE,
            'My Angel One',
            {
              clientId: 'C1',
            },
          ),
        ).rejects.toThrow(/accessToken/);
      });

      it('rejects an unknown credential field not declared by this broker', async () => {
        await expect(
          serviceWithFields.addAccount(
            'user-1',
            BrokerId.ANGEL_ONE,
            'My Angel One',
            {
              clientId: 'C1',
              accessToken: 'T1',
              apiSecret: 'unexpected',
            },
          ),
        ).rejects.toThrow(/apiSecret/);
      });

      it('accepts credentials matching exactly the declared fields', async () => {
        await expect(
          serviceWithFields.addAccount(
            'user-1',
            BrokerId.ANGEL_ONE,
            'My Angel One',
            {
              clientId: 'C1',
              accessToken: 'T1',
            },
          ),
        ).resolves.toBeDefined();
      });
    });
  });

  describe('getAccount', () => {
    it('throws BrokerAccountNotFoundException when missing', async () => {
      repository.findById.mockResolvedValue(null);
      await expect(service.getAccount('user-1', 'missing')).rejects.toThrow(
        BrokerAccountNotFoundException,
      );
    });
  });

  describe('activate', () => {
    it('reconnects using the stored credentials and marks this one active', async () => {
      const target = account({ accountId: 'acc-1' });
      repository.findById.mockResolvedValue(target);
      repository.getCredentials.mockResolvedValue({
        clientId: 'C1',
        accessToken: 'T1',
      });
      repository.markActive.mockResolvedValue({ ...target, isActive: true });

      const result = await service.activate('user-1', 'acc-1');

      expect(sessionManager.reconnectWithToken).toHaveBeenCalledWith(
        'acc-1',
        'T1',
        'C1',
      );
      expect(repository.markActive).toHaveBeenCalledWith('user-1', 'acc-1');
      expect(result.isActive).toBe(true);
      expect(eventBus.publish).toHaveBeenCalled();
    });

    it('refuses to activate an account for a not-yet-implemented broker, without touching the session', async () => {
      repository.findById.mockResolvedValue(
        account({ brokerId: BrokerId.ZERODHA }),
      );

      await expect(service.activate('user-1', 'acc-1')).rejects.toThrow(
        BrokerNotImplementedException,
      );
      expect(sessionManager.reconnectWithToken).not.toHaveBeenCalled();
    });

    it('records the failure and rethrows when the broker rejects the credentials', async () => {
      repository.findById.mockResolvedValue(account());
      repository.getCredentials.mockResolvedValue({
        clientId: 'C1',
        accessToken: 'bad-token',
      });
      sessionManager.reconnectWithToken.mockRejectedValue(
        new Error('invalid token'),
      );

      await expect(service.activate('user-1', 'acc-1')).rejects.toThrow(
        'invalid token',
      );
      expect(repository.recordConnectionOutcome).toHaveBeenCalledWith(
        'user-1',
        'acc-1',
        'invalid token',
      );
    });

    it('surfaces a safe, distinct error when stored credentials cannot be decrypted, instead of a raw 500', async () => {
      repository.findById.mockResolvedValue(account());
      repository.getCredentials.mockRejectedValue(
        new Error('Unsupported state or unable to authenticate data'),
      );

      await expect(service.activate('user-1', 'acc-1')).rejects.toThrow(
        BrokerCredentialsUnreadableException,
      );
      expect(sessionManager.reconnectWithToken).not.toHaveBeenCalled();
      expect(repository.recordConnectionOutcome).toHaveBeenCalledWith(
        'user-1',
        'acc-1',
        'Stored credentials could not be read',
      );
    });

    it('surfaces a distinct, safe error when broker auth succeeds but persisting the active status fails', async () => {
      repository.findById.mockResolvedValue(account());
      repository.getCredentials.mockResolvedValue({
        clientId: 'C1',
        accessToken: 'T1',
      });
      repository.markActive.mockRejectedValue(
        new Error('connection pool exhausted'),
      );

      await expect(service.activate('user-1', 'acc-1')).rejects.toThrow(
        BrokerActivationPersistenceException,
      );
      expect(sessionManager.reconnectWithToken).toHaveBeenCalledWith(
        'acc-1',
        'T1',
        'C1',
      );
      expect(eventBus.publish).not.toHaveBeenCalled();
    });
  });

  describe('reconnect', () => {
    it('is a no-op when already authenticated', async () => {
      sessionManager.getAuthState.mockReturnValue('AUTHENTICATED');
      repository.findById.mockResolvedValue(account({ isActive: true }));

      await service.reconnect('user-1', 'acc-1');

      expect(sessionManager.reconnectWithToken).not.toHaveBeenCalled();
    });

    it('re-activates when the session has expired', async () => {
      sessionManager.getAuthState.mockReturnValue('REAUTH_REQUIRED');
      repository.findById.mockResolvedValue(account());
      repository.getCredentials.mockResolvedValue({
        clientId: 'C1',
        accessToken: 'T1',
      });
      repository.markActive.mockResolvedValue(account({ isActive: true }));

      await service.reconnect('user-1', 'acc-1');

      expect(sessionManager.reconnectWithToken).toHaveBeenCalledWith(
        'acc-1',
        'T1',
        'C1',
      );
    });
  });

  describe('disconnect', () => {
    it('tears down only the runtime session, leaving the saved record untouched', async () => {
      repository.findById.mockResolvedValue(account({ isActive: true }));

      const result = await service.disconnect('user-1', 'acc-1');

      expect(sessionManager.logout).toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
      expect(result.isActive).toBe(true); // record itself is unchanged
    });
  });

  describe('remove', () => {
    it('logs out first when removing the active account, then deletes the record', async () => {
      repository.findById.mockResolvedValue(account({ isActive: true }));

      await service.remove('user-1', 'acc-1');

      expect(sessionManager.logout).toHaveBeenCalled();
      expect(repository.delete).toHaveBeenCalledWith('user-1', 'acc-1');
    });

    it('does not log out when removing an inactive account', async () => {
      repository.findById.mockResolvedValue(account({ isActive: false }));

      await service.remove('user-1', 'acc-1');

      expect(sessionManager.logout).not.toHaveBeenCalled();
      expect(repository.delete).toHaveBeenCalledWith('user-1', 'acc-1');
    });
  });

  describe('getAccountSummary', () => {
    it('throws BrokerAccountNotFoundException for an account belonging to another user — never leaks user B data to user A', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.getAccountSummary('user-A', 'acc-belongs-to-user-B'),
      ).rejects.toThrow(BrokerAccountNotFoundException);
      expect(repository.findById).toHaveBeenCalledWith(
        'user-A',
        'acc-belongs-to-user-B',
      );
      expect(sessionManager.ensureSession).not.toHaveBeenCalled();
    });

    it('returns supported: false with every field null for a broker with no summary adapter, never a fake zero', async () => {
      repository.findById.mockResolvedValue(
        account({ brokerId: BrokerId.ZERODHA }),
      );

      const result = await service.getAccountSummary('user-1', 'acc-1');

      expect(result.supported).toBe(false);
      expect(result.availableBalance).toBeNull();
      expect(result.usedMargin).toBeNull();
      expect(result.availableMargin).toBeNull();
      expect(result.todaysRealizedPnl).toBeNull();
      expect(result.unrealizedPnl).toBeNull();
      expect(sessionManager.ensureSession).not.toHaveBeenCalled();
      expect(angelOneAccountService.getAccountSummary).not.toHaveBeenCalled();
    });

    it('surfaces a session-expired error rather than returning a fabricated summary', async () => {
      repository.findById.mockResolvedValue(account({ isActive: true }));
      sessionManager.ensureSession.mockRejectedValue(
        new Error('No active broker session exists for this account.'),
      );

      await expect(
        service.getAccountSummary('user-1', 'acc-1'),
      ).rejects.toThrow('No active broker session exists');
      expect(angelOneAccountService.getAccountSummary).not.toHaveBeenCalled();
    });

    it('returns the real Angel One summary, tagged supported and with a fetch timestamp, for a connected Angel One account', async () => {
      repository.findById.mockResolvedValue(account({ isActive: true }));
      sessionManager.getAuthState.mockReturnValue('AUTHENTICATED');
      sessionManager.ensureSession.mockResolvedValue(
        {} as unknown as Awaited<
          ReturnType<BrokerSessionManager['ensureSession']>
        >,
      );
      angelOneAccountService.getAccountSummary.mockResolvedValue({
        availableBalance: 50000,
        usedMargin: 10000,
        availableMargin: 40000,
        todaysRealizedPnl: 250,
        unrealizedPnl: -75,
      });

      const result = await service.getAccountSummary('user-1', 'acc-1');

      expect(result.supported).toBe(true);
      expect(result.connectionStatus).toBe('CONNECTED');
      expect(result.availableBalance).toBe(50000);
      expect(result.todaysRealizedPnl).toBe(250);
      expect(result.lastUpdatedAt).toBeInstanceOf(Date);
    });
  });

  describe('getRuntimeStatus', () => {
    it('reports NOT_IMPLEMENTED for a placeholder broker regardless of isActive', () => {
      expect(
        service.getRuntimeStatus(
          account({ brokerId: BrokerId.ZERODHA, isActive: true }),
        ),
      ).toBe('NOT_IMPLEMENTED');
    });

    it('reports NOT_CONNECTED for an inactive implemented-broker account', () => {
      expect(service.getRuntimeStatus(account({ isActive: false }))).toBe(
        'NOT_CONNECTED',
      );
    });

    it('reports CONNECTED for an active account with an authenticated session', () => {
      sessionManager.getAuthState.mockReturnValue('AUTHENTICATED');
      expect(service.getRuntimeStatus(account({ isActive: true }))).toBe(
        'CONNECTED',
      );
    });

    it('reports REAUTH_REQUIRED for an active account whose session expired', () => {
      sessionManager.getAuthState.mockReturnValue('REAUTH_REQUIRED');
      expect(service.getRuntimeStatus(account({ isActive: true }))).toBe(
        'REAUTH_REQUIRED',
      );
    });
  });
});
