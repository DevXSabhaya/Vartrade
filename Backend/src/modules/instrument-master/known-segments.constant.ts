/**
 * Recognized normalized instrument segments — the values every broker's
 * instrument-master mapper is expected to produce for `Instrument.segment`
 * (EQUITY, FUTCOM, FUTCUR, FUTIDX, FUTSTK, INDEX, OPTCUR, OPTFUT, OPTIDX,
 * OPTSTK), regardless of what the broker's own raw field calls them —
 * e.g. Angel One's `instrumenttype` uses an empty string for equities,
 * which its mapper normalizes to 'EQUITY' before it reaches this set. Used
 * defensively by the resolver to reject a row whose segment it doesn't
 * recognize, rather than resolving to something malformed.
 */
export const KNOWN_SEGMENTS: ReadonlySet<string> = new Set([
  'EQUITY',
  'INDEX',
  'FUTSTK',
  'OPTSTK',
  'FUTIDX',
  'OPTIDX',
  'FUTCOM',
  'OPTFUT',
  'FUTCUR',
  'OPTCUR',
]);
