/**
 * Shape of a single entry in Angel One's OpenAPIScripMaster.json — all
 * values arrive as strings (the file has no numeric typing), per the
 * publicly documented/observed field set: `token, symbol, name, expiry,
 * strike, lotsize, instrumenttype, exch_seg, tick_size`.
 */
export interface AngelOneRawInstrument {
  readonly token: string;
  readonly symbol: string;
  readonly name: string;
  readonly expiry: string;
  readonly strike: string;
  readonly lotsize: string;
  readonly instrumenttype: string;
  readonly exch_seg: string;
  readonly tick_size: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/** Never guesses: any entry missing a required string field is rejected rather than coerced, so a handful of malformed rows never silently mis-map. */
export function isAngelOneRawInstrument(
  value: unknown,
): value is AngelOneRawInstrument {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    isNonEmptyString(record.token) &&
    isNonEmptyString(record.symbol) &&
    typeof record.name === 'string' &&
    typeof record.expiry === 'string' &&
    typeof record.strike === 'string' &&
    typeof record.lotsize === 'string' &&
    typeof record.instrumenttype === 'string' &&
    isNonEmptyString(record.exch_seg) &&
    typeof record.tick_size === 'string'
  );
}
