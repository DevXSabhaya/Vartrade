import { selectInstrumentMasterProvider } from './instrument-master-provider-selection.util';
import type { IInstrumentMasterProvider } from './interfaces/instrument-master-provider.interface';

const mock = { brokerName: 'mock' } as IInstrumentMasterProvider;
const angelOne = { brokerName: 'angelone' } as IInstrumentMasterProvider;

describe('selectInstrumentMasterProvider', () => {
  it('selects the Angel One provider when configured for ANGELONE', () => {
    const selected = selectInstrumentMasterProvider('ANGELONE', mock, angelOne);

    expect(selected).toBe(angelOne);
    expect(selected).not.toBe(mock);
  });

  it('defaults to the Mock provider for MOCK', () => {
    const selected = selectInstrumentMasterProvider('MOCK', mock, angelOne);

    expect(selected).toBe(mock);
  });
});
