import { BrokerRegistry } from './broker-registry.service';
import { BrokerFactory } from './broker-factory.service';
import { BrokerId } from './models/broker-id.enum';
import { NO_FEATURE_FLAGS } from './models/broker-feature-flags.model';
import type { BrokerDefinition } from './interfaces/broker-definition.interface';
import { UnknownBrokerException } from './exceptions/unknown-broker.exception';
import { PlaceholderBrokerAuth } from './placeholder/placeholder-broker-auth';
import { PlaceholderBrokerExecutor } from './placeholder/placeholder-broker-executor';
import { BrokerNotImplementedException } from './exceptions/broker-not-implemented.exception';

function definition(
  id: BrokerId,
  isImplemented: boolean,
  displayName: string = id,
): BrokerDefinition {
  return {
    metadata: {
      id,
      displayName,
      capabilities: [],
      featureFlags: NO_FEATURE_FLAGS,
      isImplemented,
      credentialFields: [],
      connectionInstructions: [],
    },
    auth: new PlaceholderBrokerAuth(displayName),
    executor: new PlaceholderBrokerExecutor(displayName),
  };
}

describe('BrokerRegistry', () => {
  const angelOne = definition(BrokerId.ANGEL_ONE, true, 'Angel One');
  const zerodha = definition(BrokerId.ZERODHA, false, 'Zerodha');
  let registry: BrokerRegistry;

  beforeEach(() => {
    registry = new BrokerRegistry([angelOne, zerodha]);
  });

  it('returns every registered broker via getAll', () => {
    expect(registry.getAll()).toHaveLength(2);
  });

  it('looks up a broker by id', () => {
    expect(registry.get(BrokerId.ANGEL_ONE)).toBe(angelOne);
  });

  it('throws UnknownBrokerException for an unregistered id', () => {
    expect(() => registry.get(BrokerId.SHOONYA)).toThrow(
      UnknownBrokerException,
    );
  });

  it('isSupported is true for any registered broker regardless of implementation status', () => {
    expect(registry.isSupported(BrokerId.ANGEL_ONE)).toBe(true);
    expect(registry.isSupported(BrokerId.ZERODHA)).toBe(true);
    expect(registry.isSupported(BrokerId.SHOONYA)).toBe(false);
  });

  it('isImplemented distinguishes real adapters from placeholders', () => {
    expect(registry.isImplemented(BrokerId.ANGEL_ONE)).toBe(true);
    expect(registry.isImplemented(BrokerId.ZERODHA)).toBe(false);
  });
});

describe('BrokerFactory', () => {
  const angelOne = definition(BrokerId.ANGEL_ONE, true, 'Angel One');
  const zerodha = definition(BrokerId.ZERODHA, false, 'Zerodha');
  let factory: BrokerFactory;

  beforeEach(() => {
    factory = new BrokerFactory(new BrokerRegistry([angelOne, zerodha]));
  });

  it('lists metadata for every registered broker', () => {
    const metadata = factory.listMetadata();
    expect(metadata.map((m) => m.id)).toEqual([
      BrokerId.ANGEL_ONE,
      BrokerId.ZERODHA,
    ]);
  });

  it('returns the real auth/executor for an implemented broker', () => {
    expect(factory.getAuth(BrokerId.ANGEL_ONE)).toBe(angelOne.auth);
    expect(factory.getExecutor(BrokerId.ANGEL_ONE)).toBe(angelOne.executor);
  });

  it('a placeholder broker still resolves a real, interface-satisfying object — it just rejects on use', async () => {
    const auth = factory.getAuth(BrokerId.ZERODHA);
    await expect(auth.login()).rejects.toThrow(BrokerNotImplementedException);
    await expect(auth.login()).rejects.toThrow(/Zerodha/);

    const executor = factory.getExecutor(BrokerId.ZERODHA);
    await expect(executor.placeEntryOrder({} as never, null)).rejects.toThrow(
      BrokerNotImplementedException,
    );
  });
});
