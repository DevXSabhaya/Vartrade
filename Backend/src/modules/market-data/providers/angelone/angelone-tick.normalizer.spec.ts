import { normalizeAngelOneTick } from './angelone-tick.normalizer';
import { MarketDataInstrument } from '../../models/market-data-instrument.model';
import type { AngelOneParsedTick } from './angelone-tick-binary.parser';

const NIFTY = new MarketDataInstrument('NSE', 'NIFTY24500CE', '99926000');

function parsedTick(
  overrides: Partial<AngelOneParsedTick> = {},
): AngelOneParsedTick {
  return {
    subscriptionMode: 1,
    exchangeType: 1,
    token: '99926000',
    sequenceNumber: 1,
    exchangeTimestampMs: Date.now(),
    lastTradedPrice: 123.45,
    ...overrides,
  };
}

describe('normalizeAngelOneTick', () => {
  it('maps a valid parsed tick to a normalized Tick', () => {
    const result = normalizeAngelOneTick(parsedTick(), NIFTY, new Date(), 1);

    expect(result.isSuccess).toBe(true);
    expect(result.value.instrumentToken).toBe('99926000');
    expect(result.value.tradingSymbol).toBe('NIFTY24500CE');
    expect(result.value.exchange).toBe('NSE');
    expect(result.value.lastPrice).toBeCloseTo(123.45, 2);
    expect(result.value.bid).toBeCloseTo(123.45, 2);
    expect(result.value.ask).toBeCloseTo(123.45, 2);
    expect(result.value.volume).toBe(0);
    expect(result.value.openInterest).toBe(0);
  });

  it('fails when the token does not match the subscribed instrument', () => {
    const result = normalizeAngelOneTick(
      parsedTick({ token: 'wrong-token' }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isFailure).toBe(true);
  });

  it('fails on a non-positive lastTradedPrice rather than fabricating a tick', () => {
    const result = normalizeAngelOneTick(
      parsedTick({ lastTradedPrice: 0 }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isFailure).toBe(true);
  });

  it('fails on a non-finite lastTradedPrice', () => {
    const result = normalizeAngelOneTick(
      parsedTick({ lastTradedPrice: NaN }),
      NIFTY,
      new Date(),
      1,
    );

    expect(result.isFailure).toBe(true);
  });

  it('fails on an invalid timestamp', () => {
    const result = normalizeAngelOneTick(parsedTick(), NIFTY, new Date(NaN), 1);

    expect(result.isFailure).toBe(true);
  });
});
