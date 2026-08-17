import { mapAngelOneInstrument } from './angelone-instrument.mapper';
import { OptionType } from '@modules/instrument-master/option-type.enum';
import type { AngelOneRawInstrument } from './angelone-instrument-raw.dto';

function rawRow(
  overrides: Partial<AngelOneRawInstrument> = {},
): AngelOneRawInstrument {
  return {
    token: '99926000',
    symbol: 'SENSEX28MAR2477200CE',
    name: 'SENSEX',
    expiry: '28MAR2024',
    strike: '7720000',
    lotsize: '10',
    instrumenttype: 'OPTIDX',
    exch_seg: 'BFO',
    tick_size: '0.05',
    ...overrides,
  };
}

describe('mapAngelOneInstrument', () => {
  it('maps a valid option row', () => {
    const instrument = mapAngelOneInstrument(rawRow());

    expect(instrument).not.toBeNull();
    expect(instrument?.token).toBe('99926000');
    expect(instrument?.exchange).toBe('BFO');
    expect(instrument?.segment).toBe('OPTIDX');
    expect(instrument?.tradingSymbol).toBe('SENSEX28MAR2477200CE');
    expect(instrument?.name).toBe('SENSEX');
    expect(instrument?.optionType).toBe(OptionType.CE);
    expect(instrument?.strike).toBeCloseTo(77200, 2);
    expect(instrument?.lotSize).toBe(10);
    expect(instrument?.tickSize).toBeCloseTo(0.05, 5);
  });

  it('parses the DDMMMYYYY expiry format', () => {
    const instrument = mapAngelOneInstrument(rawRow({ expiry: '25JUL2024' }));

    expect(instrument?.expiry?.getUTCFullYear()).toBe(2024);
    expect(instrument?.expiry?.getUTCMonth()).toBe(6); // JUL = index 6
    expect(instrument?.expiry?.getUTCDate()).toBe(25);
  });

  it('treats a missing expiry as null (equities/indices without a contract)', () => {
    const instrument = mapAngelOneInstrument(rawRow({ expiry: '' }));

    expect(instrument?.expiry).toBeNull();
  });

  it('treats a -1 strike as null (non-option instrument)', () => {
    const instrument = mapAngelOneInstrument(
      rawRow({ strike: '-1.000000', symbol: 'INFY', name: 'INFY' }),
    );

    expect(instrument?.strike).toBeNull();
    expect(instrument?.optionType).toBeNull();
  });

  it('derives PE from a symbol ending in PE', () => {
    const instrument = mapAngelOneInstrument(
      rawRow({ symbol: 'SENSEX28MAR2477200PE' }),
    );

    expect(instrument?.optionType).toBe(OptionType.PE);
  });

  it('returns null for a row missing a required field', () => {
    const instrument = mapAngelOneInstrument(
      rawRow({ token: '', exch_seg: 'BFO' }),
    );

    expect(instrument).toBeNull();
  });

  it('returns null for a non-finite lot size', () => {
    const instrument = mapAngelOneInstrument(
      rawRow({ lotsize: 'not-a-number' }),
    );

    expect(instrument).toBeNull();
  });

  it('normalizes an empty instrumenttype (equity/cash rows) to EQUITY', () => {
    const instrument = mapAngelOneInstrument(
      rawRow({
        instrumenttype: '',
        symbol: 'INFY-EQ',
        name: 'INFY',
        expiry: '',
        strike: '-1.000000',
        exch_seg: 'NSE',
      }),
    );

    expect(instrument?.exchange).toBe('NSE');
    expect(instrument?.segment).toBe('EQUITY');
  });
});
