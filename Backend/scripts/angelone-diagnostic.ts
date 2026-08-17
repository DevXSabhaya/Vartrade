/**
 * One-time, manual diagnostic tool for the Angel One SmartAPI live
 * market-data pipeline — NOT part of the running application, NOT invoked
 * by any test, and never wired into any module. Run this by hand, once
 * ANGELONE_API_KEY/ANGELONE_CLIENT_CODE/ANGELONE_PASSWORD/
 * ANGELONE_TOTP_SECRET are set in the environment, to verify — against a
 * REAL Angel One account — that the exact same classes the running backend
 * uses (AngelOneAuthService, AngelOneMarketDataProvider, the Mode-1 binary
 * parser/normalizer) can genuinely log in, open a WebSocket, subscribe, and
 * parse a real tick end to end.
 *
 * Usage (from Backend/):
 *   ANGELONE_API_KEY=... ANGELONE_CLIENT_CODE=... ANGELONE_PASSWORD=... ANGELONE_TOTP_SECRET=... \
 *     npx ts-node -r tsconfig-paths/register scripts/angelone-diagnostic.ts <EXCHANGE> <TOKEN>
 *
 * Example (NIFTY 50 index, NSE):
 *   ... npx ts-node -r tsconfig-paths/register scripts/angelone-diagnostic.ts NSE 26000
 *
 * Prints ONLY safe, credential-free status lines (LOGIN: SUCCESS,
 * JWT: PRESENT, WS: CONNECTED, TICK: RECEIVED, PRICE: <value>, ...). Never
 * prints the API key, password, TOTP secret, JWT, feed token, or refresh
 * token — not even truncated.
 *
 * Exits 0 only if a real tick was received, parsed, and normalized, and the
 * state genuinely reached LIVE within the timeout. Exits 1 on any failure,
 * printing which stage failed.
 */
import { ConfigService } from '@core/config/config.service';
import { SystemClock } from '@shared/clock/system-clock';
import { NativeTimerScheduler } from '@shared/scheduler/native-timer-scheduler';
import { FetchBrokerHttpClient } from '@modules/broker/broker-auth/fetch-broker-http-client';
import { AngelOneAuthService } from '@modules/market-data/angelone-auth/angelone-auth.service';
import { AngelOneMarketDataProvider } from '@modules/market-data/providers/angelone/angelone-market-data.provider';
import { WsLibraryWebSocketClient } from '@modules/market-data/providers/ws-library-websocket-client';
import { MarketDataInstrument } from '@modules/market-data/models/market-data-instrument.model';
import { MarketDataConnectionState } from '@modules/market-data/models/market-data-connection-state.enum';
import { DEFAULT_RECONNECT_OPTIONS } from '@modules/market-data/models/reconnect-options.model';
import type { Tick } from '@modules/market-data/models/tick.model';

const TICK_TIMEOUT_MS = 20_000;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }
  return value;
}

function buildFakeConfigService(): ConfigService {
  const apiKey = requireEnv('ANGELONE_API_KEY');
  const clientCode = requireEnv('ANGELONE_CLIENT_CODE');
  const password = requireEnv('ANGELONE_PASSWORD');
  const totpSecret = requireEnv('ANGELONE_TOTP_SECRET');

  // A minimal object satisfying only the ConfigService members this
  // diagnostic's dependencies actually read — the same lightweight
  // stand-in pattern this codebase's own unit tests already use, so this
  // script never needs a full Nest application bootstrap.
  return {
    angelOneApiKey: apiKey,
    angelOneClientCode: clientCode,
    angelOnePassword: password,
    angelOneTotpSecret: totpSecret,
    hasAngelOneCredentials: true,
  } as unknown as ConfigService;
}

async function main(): Promise<void> {
  const exchange = process.argv[2];
  const token = process.argv[3];
  if (!exchange || !token) {
    console.error(
      'Usage: ts-node -r tsconfig-paths/register scripts/angelone-diagnostic.ts <EXCHANGE> <TOKEN>\n' +
        'Example: ts-node -r tsconfig-paths/register scripts/angelone-diagnostic.ts NSE 26000',
    );
    process.exit(1);
  }

  console.log('--- Angel One Live Market Data Diagnostic ---');
  console.log(`Instrument: exchange=${exchange} token=${token}`);

  const configService = buildFakeConfigService();
  console.log(
    `CONFIG: API_KEY=${configService.angelOneApiKey ? 'PRESENT' : 'MISSING'} CLIENT_CODE=${configService.angelOneClientCode ? 'PRESENT' : 'MISSING'} PASSWORD=${configService.angelOnePassword ? 'PRESENT' : 'MISSING'} TOTP_SECRET=${configService.angelOneTotpSecret ? 'PRESENT' : 'MISSING'}`,
  );

  const clock = new SystemClock();
  const scheduler = new NativeTimerScheduler();
  const httpClient = new FetchBrokerHttpClient();
  const authService = new AngelOneAuthService(configService, httpClient, clock);

  console.log('\n[1/5] Logging in via AngelOneAuthService...');
  let session;
  try {
    session = await authService.getSession();
  } catch (error) {
    console.error('LOGIN: FAILED');
    console.error(
      `Reason: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    process.exit(1);
  }
  console.log('LOGIN: SUCCESS');
  console.log(`JWT: ${session.jwtToken ? 'PRESENT' : 'MISSING'}`);
  console.log(`FEED TOKEN: ${session.feedToken ? 'PRESENT' : 'MISSING'}`);
  console.log(`REFRESH TOKEN: ${session.refreshToken ? 'PRESENT' : 'MISSING'}`);
  console.log(`SESSION EXPIRES AT: ${session.expiresAt.toISOString()}`);

  console.log('\n[2/5] Connecting to Angel One WebSocket 2.0...');
  const wsClient = new WsLibraryWebSocketClient();
  const provider = new AngelOneMarketDataProvider(
    authService,
    configService,
    wsClient,
    DEFAULT_RECONNECT_OPTIONS,
    scheduler,
    clock,
  );

  let receivedTick: Tick | null = null;
  // A plain object (not a bare `let`) so TypeScript never narrows the
  // captured value back to its initializer literal at later read points —
  // a known control-flow-analysis gap with primitives reassigned only
  // inside a callback.
  const connectionState: { current: MarketDataConnectionState } = {
    current: MarketDataConnectionState.DISCONNECTED,
  };
  provider.onConnectionStateChange((state) => {
    connectionState.current = state;
    console.log(`STATE: ${state}`);
  });
  provider.onTick((tick) => {
    if (!receivedTick) {
      receivedTick = tick;
    }
  });

  try {
    await provider.connect();
  } catch (error) {
    console.error('WS: FAILED');
    console.error(
      `Reason: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
    process.exit(1);
  }
  console.log('WS: CONNECTED');

  console.log('\n[3/5] Subscribing to the requested instrument...');
  await provider.subscribe([
    new MarketDataInstrument(exchange, exchange, token),
  ]);
  console.log('SUBSCRIPTION: SENT');

  console.log(
    `\n[4/5] Waiting up to ${TICK_TIMEOUT_MS / 1000}s for a real binary tick...`,
  );
  const deadline = Date.now() + TICK_TIMEOUT_MS;
  while (!receivedTick && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  if (!receivedTick) {
    console.error('TICK: NOT RECEIVED (timed out)');
    console.error(
      `Final state was ${connectionState.current} — connection opened but no valid tick was parsed within the timeout. This does not necessarily mean failure: markets may be closed, or the instrument token may not be actively trading right now.`,
    );
    await provider.disconnect();
    process.exit(1);
  }

  console.log('TICK: RECEIVED');
  const tick: Tick = receivedTick;
  console.log(`INSTRUMENT: ${tick.instrumentToken} (${tick.tradingSymbol})`);
  console.log(`PRICE: ${tick.lastPrice}`);
  console.log(`TIMESTAMP: ${tick.timestamp.toISOString()}`);

  console.log('\n[5/5] Verifying health reaches LIVE...');
  console.log(`STATE: ${connectionState.current}`);
  const isLive = connectionState.current === MarketDataConnectionState.LIVE;
  console.log(isLive ? 'RESULT: LIVE' : `RESULT: NOT LIVE (state=${connectionState.current})`);

  await provider.disconnect();
  process.exit(isLive ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error('DIAGNOSTIC: UNEXPECTED FAILURE');
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
