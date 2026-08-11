import { MarketDataInstrument } from '../../models/market-data-instrument.model';
import type { DhanParsedTick } from './dhan-tick-binary.parser';
import { normalizeDhanTick } from './dhan-tick.normalizer';

const NIFTY = new MarketDataInstrument('NSE_FNO', 'NIFTY24500CE', '49081');

function parsedTick(overrides: Partial<DhanParsedTick> = {}): DhanParsedTick {
  return {
    feedResponseCode: 8,
    exchangeSegmentCode: 2,
    securityId: '49081',
    lastPrice: 123.45,
    lastTradeTime: 1_700_000_000,
    bestBid: 123.4,
    bestAsk: 123.5,
    volume: 1000,
    openInterest: 500,
    ...overrides,
  };
}

describe('normalizeDhanTick', () => {
  it('normalizes a well-formed tick into a broker-independent Tick', () => {
    const result = normalizeDhanTick(parsedTick(), NIFTY, new Date(), 1);

    expect(result.isSuccess).toBe(true);
    expect(result.value).toEqual(
      expect.objectContaining({
        instrumentToken: '49081',
        tradingSymbol: 'NIFTY24500CE',
        exchange: 'NSE_FNO',
        lastPrice: 123.45,
        bid: 123.4,
        ask: 123.5,
        volume: 1000,
        openInterest: 500,
        sequenceNumber: 1,
      }),
    );
  });

  it('falls back to lastPrice for bid/ask when the packet type carries neither (e.g. Ticker mode)', () => {
    const result = normalizeDhanTick(
      parsedTick({ bestBid: null, bestAsk: null }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isSuccess).toBe(true);
    expect(result.value.bid).toBe(123.45);
    expect(result.value.ask).toBe(123.45);
  });

  it('defaults volume/openInterest to 0 when the packet type carries neither', () => {
    const result = normalizeDhanTick(
      parsedTick({ volume: null, openInterest: null }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isSuccess).toBe(true);
    expect(result.value.volume).toBe(0);
    expect(result.value.openInterest).toBe(0);
  });

  it('rejects a tick whose securityId does not match the subscribed instrument', () => {
    const result = normalizeDhanTick(
      parsedTick({ securityId: '99999' }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isFailure).toBe(true);
    expect(result.error).toContain('does not match subscribed instrument');
  });

  it('rejects a non-finite lastPrice (NaN)', () => {
    const result = normalizeDhanTick(
      parsedTick({ lastPrice: Number.NaN }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isFailure).toBe(true);
    expect(result.error).toContain('lastPrice is not a finite positive number');
  });

  it('rejects an infinite lastPrice', () => {
    const result = normalizeDhanTick(
      parsedTick({ lastPrice: Number.POSITIVE_INFINITY }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isFailure).toBe(true);
  });

  it('rejects a zero or negative lastPrice — never a genuine trade price', () => {
    expect(
      normalizeDhanTick(parsedTick({ lastPrice: 0 }), NIFTY, new Date(), 1)
        .isFailure,
    ).toBe(true);
    expect(
      normalizeDhanTick(parsedTick({ lastPrice: -5 }), NIFTY, new Date(), 1)
        .isFailure,
    ).toBe(true);
  });

  it('rejects an invalid timestamp', () => {
    const result = normalizeDhanTick(
      parsedTick(),
      NIFTY,
      new Date(Number.NaN),
      1,
    );

    expect(result.isFailure).toBe(true);
    expect(result.error).toContain('timestamp is not a valid Date');
  });
});
