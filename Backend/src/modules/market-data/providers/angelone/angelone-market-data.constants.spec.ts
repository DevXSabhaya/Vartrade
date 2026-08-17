import {
  exchangeTypeForSegment,
  ANGELONE_EXCHANGE_TYPE_BY_SEGMENT,
} from './angelone-market-data.constants';

describe('exchangeTypeForSegment', () => {
  it('maps every documented exchange segment to its Angel One numeric exchangeType', () => {
    expect(exchangeTypeForSegment('NSE')).toBe(1);
    expect(exchangeTypeForSegment('NFO')).toBe(2);
    expect(exchangeTypeForSegment('BSE')).toBe(3);
    expect(exchangeTypeForSegment('BFO')).toBe(4);
    expect(exchangeTypeForSegment('MCX')).toBe(5);
    expect(exchangeTypeForSegment('NCX')).toBe(7);
    expect(exchangeTypeForSegment('CDS')).toBe(13);
  });

  it('is case-insensitive', () => {
    expect(exchangeTypeForSegment('nse')).toBe(1);
    expect(exchangeTypeForSegment('nfo')).toBe(2);
  });

  it('returns null for an unrecognized segment rather than guessing', () => {
    expect(exchangeTypeForSegment('UNKNOWN')).toBeNull();
    expect(exchangeTypeForSegment('')).toBeNull();
  });

  it('every mapping value is unique — no two segments silently collide', () => {
    const values = Object.values(ANGELONE_EXCHANGE_TYPE_BY_SEGMENT);
    expect(new Set(values).size).toBe(values.length);
  });
});
