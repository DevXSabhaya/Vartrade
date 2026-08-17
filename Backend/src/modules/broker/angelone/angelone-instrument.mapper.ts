import { Instrument } from '@modules/instrument-master/entities/instrument.entity';
import { OptionType } from '@modules/instrument-master/option-type.enum';
import type { AngelOneRawInstrument } from './angelone-instrument-raw.dto';

const MONTH_ABBREVIATIONS: Record<string, number> = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

/** Angel One's `expiry` field is "DDMMMYYYY" (e.g. "25MAR2024"), unlike some brokers' ISO-shaped dates — empty for non-derivative rows (equities, indices without a contract). */
function parseExpiry(raw: string): Date | null {
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) {
    return null;
  }
  const match = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(trimmed);
  if (!match) {
    return null;
  }
  const [, day, monthAbbr, year] = match;
  const month = MONTH_ABBREVIATIONS[monthAbbr];
  if (month === undefined) {
    return null;
  }
  const date = new Date(Date.UTC(Number(year), month, Number(day), 23, 59, 59));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Angel One's `strike` field is scaled by 100 (e.g. "2200000" for a strike of 22000) and is "-1.000000" for non-option rows — never a real strike. */
function parseStrike(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  return value / 100;
}

/** Angel One's trading symbols end in "CE"/"PE" for options (e.g. "NIFTY28MAR2422000CE") — there is no separate option-type column, unlike some brokers. */
function parseOptionType(tradingSymbol: string): OptionType | null {
  if (tradingSymbol.endsWith('CE')) {
    return OptionType.CE;
  }
  if (tradingSymbol.endsWith('PE')) {
    return OptionType.PE;
  }
  return null;
}

function computePrecision(tickSize: number): number {
  if (!Number.isFinite(tickSize) || tickSize <= 0) {
    return 2;
  }
  const text = tickSize.toString();
  const dotIndex = text.indexOf('.');
  return dotIndex === -1 ? 0 : text.length - dotIndex - 1;
}

/**
 * Angel One's `instrumenttype` column is the classification field (FUTSTK,
 * FUTIDX, OPTSTK, OPTIDX, FUTCUR, OPTCUR, FUTCOM, INDEX, ...) — except
 * cash/equity rows carry an *empty* string rather than a literal 'EQUITY'
 * value. Normalize that empty case to 'EQUITY' so it matches
 * `KNOWN_SEGMENTS` and the resolver's classification logic.
 */
function resolveSegment(instrumentType: string): string {
  const trimmed = instrumentType.trim();
  return trimmed === '' ? 'EQUITY' : trimmed;
}

/**
 * Maps one raw Angel One OpenAPIScripMaster.json entry into our normalized
 * Instrument. Returns null for malformed/unusable rows so a handful of bad
 * entries never fail the entire load — the caller filters nulls out.
 * `exch_seg` (e.g. NSE/NFO/BSE/BFO/MCX/CDS) becomes `exchange`; `segment` is
 * derived from `instrumenttype` (see `resolveSegment`), not from `exch_seg`
 * — the two are distinct concepts and must not be conflated.
 */
export function mapAngelOneInstrument(
  raw: AngelOneRawInstrument,
): Instrument | null {
  const lotSize = Number(raw.lotsize);
  const tickSize = Number(raw.tick_size);

  if (
    !raw.token ||
    !raw.symbol ||
    !raw.exch_seg ||
    !Number.isFinite(lotSize) ||
    !Number.isFinite(tickSize)
  ) {
    return null;
  }

  return new Instrument(
    raw.token,
    raw.exch_seg,
    resolveSegment(raw.instrumenttype),
    raw.symbol,
    raw.name || raw.symbol,
    parseExpiry(raw.expiry),
    parseStrike(raw.strike),
    parseOptionType(raw.symbol),
    lotSize,
    tickSize,
    computePrecision(tickSize),
  );
}
