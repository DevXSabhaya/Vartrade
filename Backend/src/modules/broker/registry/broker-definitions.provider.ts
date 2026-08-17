import { BROKER_AUTH } from '../broker-auth/broker-auth.constants';
import type { IBrokerAuth } from '../broker-auth/interfaces/broker-auth.interface';
import { AngelOneExecutor } from '../executors/angelone/angelone.executor';
import { BrokerId } from './models/broker-id.enum';
import { BrokerCapability } from './models/broker-capability.enum';
import { NO_FEATURE_FLAGS } from './models/broker-feature-flags.model';
import type { BrokerDefinition } from './interfaces/broker-definition.interface';
import { PlaceholderBrokerAuth } from './placeholder/placeholder-broker-auth';
import { PlaceholderBrokerExecutor } from './placeholder/placeholder-broker-executor';
import { BROKER_DEFINITIONS } from './broker-registry.constants';

/** Registry entries for the brokers that have no live adapter yet — one line each to add a real implementation later: swap the placeholder auth/executor pair for a real one and flip `isImplemented`. */
const PLACEHOLDER_BROKERS: ReadonlyArray<{
  id: BrokerId;
  displayName: string;
}> = [
  { id: BrokerId.UPSTOX, displayName: 'Upstox' },
  { id: BrokerId.ZERODHA, displayName: 'Zerodha' },
  { id: BrokerId.SHOONYA, displayName: 'Shoonya' },
  { id: BrokerId.FYERS, displayName: 'Fyers' },
  { id: BrokerId.ALICE_BLUE, displayName: 'Alice Blue' },
  { id: BrokerId.FIVE_PAISA, displayName: '5paisa' },
];

function buildPlaceholderDefinition(
  id: BrokerId,
  displayName: string,
): BrokerDefinition {
  return {
    metadata: {
      id,
      displayName,
      capabilities: [],
      featureFlags: NO_FEATURE_FLAGS,
      isImplemented: false,
      credentialFields: [],
      connectionInstructions: [],
    },
    auth: new PlaceholderBrokerAuth(displayName),
    executor: new PlaceholderBrokerExecutor(displayName),
  };
}

function buildAngelOneDefinition(
  brokerAuth: IBrokerAuth,
  angelOneExecutor: AngelOneExecutor,
): BrokerDefinition {
  return {
    metadata: {
      id: BrokerId.ANGEL_ONE,
      displayName: 'Angel One',
      capabilities: [
        BrokerCapability.EQUITY,
        BrokerCapability.FNO,
        BrokerCapability.MARKET_DATA,
        BrokerCapability.OPTION_CHAIN,
      ],
      featureFlags: {
        ...NO_FEATURE_FLAGS,
        supportsOptionChain: true,
        supportsMarketData: true,
      },
      isImplemented: true,
      credentialFields: [
        {
          key: 'clientCode',
          label: 'Client code',
          type: 'text',
          placeholder: 'e.g. A123456',
          helpText:
            'Your Angel One trading account login/client ID, shown on your Angel One profile.',
        },
        {
          key: 'password',
          label: 'Password / PIN',
          type: 'password',
          placeholder: 'Your Angel One login password or PIN',
          helpText:
            'The same password/PIN you use to log in to Angel One SmartAPI. Stored encrypted and never shown again after saving.',
        },
        {
          key: 'totpSecret',
          label: 'TOTP secret',
          type: 'password',
          placeholder: 'Base32 secret from the SmartAPI TOTP setup',
          helpText:
            'Generated when you enable TOTP-based login for SmartAPI in the Angel One developer console. Stored encrypted and never shown again after saving.',
        },
      ],
      connectionInstructions: [
        'Log in to smartapi.angelone.in and open your API dashboard.',
        'Create/copy your API key.',
        'Enable TOTP-based login and note the TOTP secret shown once.',
        'Enter your client code, password/PIN, and TOTP secret below and click Save.',
      ],
    },
    auth: brokerAuth,
    executor: angelOneExecutor,
  };
}

export function buildBrokerDefinitions(
  brokerAuth: IBrokerAuth,
  angelOneExecutor: AngelOneExecutor,
): BrokerDefinition[] {
  return [
    buildAngelOneDefinition(brokerAuth, angelOneExecutor),
    ...PLACEHOLDER_BROKERS.map(({ id, displayName }) =>
      buildPlaceholderDefinition(id, displayName),
    ),
  ];
}

export const BROKER_DEFINITIONS_PROVIDER = {
  provide: BROKER_DEFINITIONS,
  inject: [BROKER_AUTH, AngelOneExecutor],
  useFactory: (
    brokerAuth: IBrokerAuth,
    angelOneExecutor: AngelOneExecutor,
  ): BrokerDefinition[] => buildBrokerDefinitions(brokerAuth, angelOneExecutor),
};
