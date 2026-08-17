"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const system_clock_1 = require("../src/shared/clock/system-clock");
const native_timer_scheduler_1 = require("../src/shared/scheduler/native-timer-scheduler");
const fetch_broker_http_client_1 = require("../src/modules/broker/broker-auth/fetch-broker-http-client");
const angelone_auth_service_1 = require("../src/modules/market-data/angelone-auth/angelone-auth.service");
const angelone_market_data_provider_1 = require("../src/modules/market-data/providers/angelone/angelone-market-data.provider");
const ws_library_websocket_client_1 = require("../src/modules/market-data/providers/ws-library-websocket-client");
const market_data_instrument_model_1 = require("../src/modules/market-data/models/market-data-instrument.model");
const market_data_connection_state_enum_1 = require("../src/modules/market-data/models/market-data-connection-state.enum");
const reconnect_options_model_1 = require("../src/modules/market-data/models/reconnect-options.model");
const TICK_TIMEOUT_MS = 20_000;
function requireEnv(name) {
    const value = process.env[name];
    if (!value || value.trim() === '') {
        console.error(`Missing required environment variable: ${name}`);
        process.exit(1);
    }
    return value;
}
function buildFakeConfigService() {
    const apiKey = requireEnv('ANGELONE_API_KEY');
    const clientCode = requireEnv('ANGELONE_CLIENT_CODE');
    const password = requireEnv('ANGELONE_PASSWORD');
    const totpSecret = requireEnv('ANGELONE_TOTP_SECRET');
    return {
        angelOneApiKey: apiKey,
        angelOneClientCode: clientCode,
        angelOnePassword: password,
        angelOneTotpSecret: totpSecret,
        hasAngelOneCredentials: true,
    };
}
async function main() {
    const exchange = process.argv[2];
    const token = process.argv[3];
    if (!exchange || !token) {
        console.error('Usage: ts-node -r tsconfig-paths/register scripts/angelone-diagnostic.ts <EXCHANGE> <TOKEN>\n' +
            'Example: ts-node -r tsconfig-paths/register scripts/angelone-diagnostic.ts NSE 26000');
        process.exit(1);
    }
    console.log('--- Angel One Live Market Data Diagnostic ---');
    console.log(`Instrument: exchange=${exchange} token=${token}`);
    const configService = buildFakeConfigService();
    console.log(`CONFIG: API_KEY=${configService.angelOneApiKey ? 'PRESENT' : 'MISSING'} CLIENT_CODE=${configService.angelOneClientCode ? 'PRESENT' : 'MISSING'} PASSWORD=${configService.angelOnePassword ? 'PRESENT' : 'MISSING'} TOTP_SECRET=${configService.angelOneTotpSecret ? 'PRESENT' : 'MISSING'}`);
    const clock = new system_clock_1.SystemClock();
    const scheduler = new native_timer_scheduler_1.NativeTimerScheduler();
    const httpClient = new fetch_broker_http_client_1.FetchBrokerHttpClient();
    const authService = new angelone_auth_service_1.AngelOneAuthService(configService, httpClient, clock);
    console.log('\n[1/5] Logging in via AngelOneAuthService...');
    let session;
    try {
        session = await authService.getSession();
    }
    catch (error) {
        console.error('LOGIN: FAILED');
        console.error(`Reason: ${error instanceof Error ? error.message : 'unknown error'}`);
        process.exit(1);
    }
    console.log('LOGIN: SUCCESS');
    console.log(`JWT: ${session.jwtToken ? 'PRESENT' : 'MISSING'}`);
    console.log(`FEED TOKEN: ${session.feedToken ? 'PRESENT' : 'MISSING'}`);
    console.log(`REFRESH TOKEN: ${session.refreshToken ? 'PRESENT' : 'MISSING'}`);
    console.log(`SESSION EXPIRES AT: ${session.expiresAt.toISOString()}`);
    console.log('\n[2/5] Connecting to Angel One WebSocket 2.0...');
    const wsClient = new ws_library_websocket_client_1.WsLibraryWebSocketClient();
    const provider = new angelone_market_data_provider_1.AngelOneMarketDataProvider(authService, configService, wsClient, reconnect_options_model_1.DEFAULT_RECONNECT_OPTIONS, scheduler, clock);
    let receivedTick = null;
    const connectionState = {
        current: market_data_connection_state_enum_1.MarketDataConnectionState.DISCONNECTED,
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
    }
    catch (error) {
        console.error('WS: FAILED');
        console.error(`Reason: ${error instanceof Error ? error.message : 'unknown error'}`);
        process.exit(1);
    }
    console.log('WS: CONNECTED');
    console.log('\n[3/5] Subscribing to the requested instrument...');
    await provider.subscribe([
        new market_data_instrument_model_1.MarketDataInstrument(exchange, exchange, token),
    ]);
    console.log('SUBSCRIPTION: SENT');
    console.log(`\n[4/5] Waiting up to ${TICK_TIMEOUT_MS / 1000}s for a real binary tick...`);
    const deadline = Date.now() + TICK_TIMEOUT_MS;
    while (!receivedTick && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!receivedTick) {
        console.error('TICK: NOT RECEIVED (timed out)');
        console.error(`Final state was ${connectionState.current} — connection opened but no valid tick was parsed within the timeout. This does not necessarily mean failure: markets may be closed, or the instrument token may not be actively trading right now.`);
        await provider.disconnect();
        process.exit(1);
    }
    console.log('TICK: RECEIVED');
    const tick = receivedTick;
    console.log(`INSTRUMENT: ${tick.instrumentToken} (${tick.tradingSymbol})`);
    console.log(`PRICE: ${tick.lastPrice}`);
    console.log(`TIMESTAMP: ${tick.timestamp.toISOString()}`);
    console.log('\n[5/5] Verifying health reaches LIVE...');
    console.log(`STATE: ${connectionState.current}`);
    const isLive = connectionState.current === market_data_connection_state_enum_1.MarketDataConnectionState.LIVE;
    console.log(isLive ? 'RESULT: LIVE' : `RESULT: NOT LIVE (state=${connectionState.current})`);
    await provider.disconnect();
    process.exit(isLive ? 0 : 1);
}
main().catch((error) => {
    console.error('DIAGNOSTIC: UNEXPECTED FAILURE');
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
});
//# sourceMappingURL=angelone-diagnostic.js.map