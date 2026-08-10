export type BrokerId =
  | 'DHAN'
  | 'ANGEL_ONE'
  | 'UPSTOX'
  | 'ZERODHA'
  | 'SHOONYA'
  | 'FYERS'
  | 'ALICE_BLUE'
  | 'FIVE_PAISA'

export type BrokerCapability = 'EQUITY' | 'FNO' | 'COMMODITY' | 'CURRENCY' | 'MARKET_DATA' | 'OPTION_CHAIN'

export type BrokerRuntimeStatus =
  | 'NOT_CONNECTED'
  | 'CONNECTED'
  | 'REAUTH_REQUIRED'
  | 'ERROR'
  | 'NOT_IMPLEMENTED'

export interface BrokerFeatureFlags {
  readonly supportsBracketOrders: boolean
  readonly supportsGtt: boolean
  readonly supportsOptionChain: boolean
  readonly supportsMarketData: boolean
}

/** One credential field this broker's connect form must collect — drives AddBrokerAccountModal instead of a hardcoded Client ID/Access token pair. */
export interface BrokerCredentialField {
  readonly key: string
  readonly label: string
  readonly type: 'text' | 'password'
  readonly placeholder?: string
  readonly helpText?: string
}

/** Static catalog entry — GET /brokers. Mirrors the backend's BrokerMetadata. */
export interface BrokerMetadata {
  readonly id: BrokerId
  readonly displayName: string
  readonly capabilities: readonly BrokerCapability[]
  readonly featureFlags: BrokerFeatureFlags
  readonly isImplemented: boolean
  readonly credentialFields: readonly BrokerCredentialField[]
  readonly connectionInstructions: readonly string[]
}

/** A saved broker account — mirrors the backend's BrokerAccount + runtimeStatus. */
export interface BrokerAccount {
  readonly accountId: string
  readonly userId: string
  readonly brokerId: BrokerId
  readonly displayName: string
  readonly isActive: boolean
  readonly createdAt: string
  readonly updatedAt: string
  readonly lastConnectedAt: string | null
  readonly lastError: string | null
  readonly runtimeStatus: BrokerRuntimeStatus
}

export interface AddBrokerAccountRequest {
  readonly brokerId: BrokerId
  readonly displayName: string
  readonly credentials: Record<string, string>
}

/**
 * `GET /broker-accounts/:id/summary`. `supported: false` means this broker
 * has no summary adapter at all (every field is null then, and always will
 * be for this broker) — distinct from an individual field being `null`
 * while `supported: true`, which means "unavailable right now," not
 * "unsupported." Never render either as `0`.
 */
export interface BrokerAccountSummary {
  readonly supported: boolean
  readonly connectionStatus: BrokerRuntimeStatus
  readonly lastUpdatedAt: string | null
  readonly availableBalance: number | null
  readonly usedMargin: number | null
  readonly availableMargin: number | null
  readonly todaysRealizedPnl: number | null
  readonly unrealizedPnl: number | null
}
