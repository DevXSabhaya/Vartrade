import { Result } from '@shared/types/result';

/**
 * Fields parsed out of Angel One SmartAPI WebSocket 2.0's binary tick
 * packet, Mode 1 (LTP) only — the smallest subscription mode, sufficient
 * for the live-price goal. Byte offsets verified against Angel One's own
 * official `smartapi-python` reference client
 * (`SmartApi/smartWebSocketV2.py`'s binary-parsing logic), not from memory.
 * Little-endian throughout. Modes 2 (Quote) and 3 (SnapQuote) carry
 * additional fields (volume, OHLC, depth) starting at byte 51 — not parsed
 * here; add a dedicated parser for those modes if/when the app needs them,
 * without changing this one.
 */
export interface AngelOneParsedTick {
  readonly subscriptionMode: number;
  readonly exchangeType: number;
  readonly token: string;
  readonly sequenceNumber: number;
  readonly exchangeTimestampMs: number;
  /** Rupees, already divided by 100 — Angel One sends LTP in paise. */
  readonly lastTradedPrice: number;
}

const TOKEN_OFFSET = 2;
const TOKEN_LENGTH = 25;
const SEQUENCE_NUMBER_OFFSET = 27;
const EXCHANGE_TIMESTAMP_OFFSET = 35;
const LAST_TRADED_PRICE_OFFSET = 43;
/** Mode 1 (LTP) packet total length: common header + LTP field. */
const MODE1_PACKET_LENGTH = 51;

/**
 * Parses one binary WebSocket frame from Angel One's Mode-1 (LTP) feed.
 * Never guesses: a buffer too short for the fixed Mode-1 layout is a
 * Result.fail rather than a best-effort partial parse.
 */
export function parseAngelOneBinaryTick(
  buffer: ArrayBuffer,
): Result<AngelOneParsedTick, string> {
  if (buffer.byteLength < MODE1_PACKET_LENGTH) {
    return Result.fail(
      `Angel One tick frame too short for a Mode-1 (LTP) packet: ${buffer.byteLength} bytes (need at least ${MODE1_PACKET_LENGTH})`,
    );
  }

  const view = new DataView(buffer);
  const subscriptionMode = view.getUint8(0);
  const exchangeType = view.getUint8(1);

  const tokenBytes = new Uint8Array(buffer, TOKEN_OFFSET, TOKEN_LENGTH);
  const nullIndex = tokenBytes.indexOf(0);
  const tokenLength = nullIndex === -1 ? TOKEN_LENGTH : nullIndex;
  const token = Buffer.from(
    tokenBytes.buffer,
    tokenBytes.byteOffset,
    tokenLength,
  ).toString('utf8');
  if (token === '') {
    return Result.fail('Angel One tick frame has an empty instrument token');
  }

  const sequenceNumber = Number(view.getBigInt64(SEQUENCE_NUMBER_OFFSET, true));
  const exchangeTimestampMs = Number(
    view.getBigInt64(EXCHANGE_TIMESTAMP_OFFSET, true),
  );
  const lastTradedPricePaise = Number(
    view.getBigInt64(LAST_TRADED_PRICE_OFFSET, true),
  );

  if (!Number.isFinite(lastTradedPricePaise)) {
    return Result.fail('Angel One tick frame has a non-finite lastTradedPrice');
  }

  return Result.ok({
    subscriptionMode,
    exchangeType,
    token,
    sequenceNumber,
    exchangeTimestampMs,
    lastTradedPrice: lastTradedPricePaise / 100,
  });
}
