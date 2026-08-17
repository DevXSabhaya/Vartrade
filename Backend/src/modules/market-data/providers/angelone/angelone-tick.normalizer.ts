import { Result } from '@shared/types/result';
import { Tick } from '../../models/tick.model';
import type { MarketDataInstrument } from '../../models/market-data-instrument.model';
import type { AngelOneParsedTick } from './angelone-tick-binary.parser';

/**
 * Converts a parsed Angel One Mode-1 (LTP) binary tick into the
 * broker-independent Tick model. Never guesses: a token that doesn't match
 * the instrument this tick was received for is a Result.fail, not a
 * best-effort mapping. Mode 1 carries no bid/ask/volume/open interest —
 * `bid`/`ask` default to `lastPrice` (matching the existing
 * normalizer's convention for missing depth) and `volume`/`openInterest`
 * default to 0, never fabricated as anything else.
 */
export function normalizeAngelOneTick(
  raw: AngelOneParsedTick,
  instrument: MarketDataInstrument,
  timestamp: Date,
  sequenceNumber: number,
): Result<Tick, string> {
  if (raw.token !== instrument.instrumentToken) {
    return Result.fail(
      `Tick token ${raw.token} does not match subscribed instrument ${instrument.instrumentToken}`,
    );
  }

  // A malformed/corrupted packet must never become a Tick that looks like a
  // genuine trade — every downstream consumer (price-crossing logic, P&L,
  // the frontend's displayed LTP) trusts `lastPrice` as real.
  if (!Number.isFinite(raw.lastTradedPrice) || raw.lastTradedPrice <= 0) {
    return Result.fail(
      `Tick lastTradedPrice is not a finite positive number: ${raw.lastTradedPrice}`,
    );
  }
  if (Number.isNaN(timestamp.getTime())) {
    return Result.fail('Tick timestamp is not a valid Date');
  }

  return Result.ok(
    new Tick(
      instrument.instrumentToken,
      instrument.tradingSymbol,
      instrument.exchange,
      raw.lastTradedPrice,
      raw.lastTradedPrice,
      raw.lastTradedPrice,
      0,
      0,
      timestamp,
      sequenceNumber,
    ),
  );
}
