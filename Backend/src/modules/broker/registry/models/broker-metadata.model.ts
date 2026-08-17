import type { BrokerId } from './broker-id.enum';
import type { BrokerCapability } from './broker-capability.enum';
import type { BrokerFeatureFlags } from './broker-feature-flags.model';

/** One credential field this broker's connect form must collect — drives the Broker Manager's "Add a broker" form so it never hardcodes field labels for every broker. */
export interface BrokerCredentialField {
  readonly key: string;
  readonly label: string;
  readonly type: 'text' | 'password';
  readonly placeholder?: string;
  readonly helpText?: string;
}

/** Static, non-secret description of a broker — what the frontend's Broker Manager renders for a broker card, independent of whether any account has connected it yet. */
export interface BrokerMetadata {
  readonly id: BrokerId;
  readonly displayName: string;
  readonly capabilities: readonly BrokerCapability[];
  readonly featureFlags: BrokerFeatureFlags;
  /** False for every broker except Angel One until a real IBrokerAuth/IOrderExecutor adapter is written for it. */
  readonly isImplemented: boolean;
  /** Empty for every not-yet-implemented broker — the frontend never offers a connect form for one it can't actually use. */
  readonly credentialFields: readonly BrokerCredentialField[];
  /** Numbered steps shown before the credential form. Empty for a not-yet-implemented broker. */
  readonly connectionInstructions: readonly string[];
}
