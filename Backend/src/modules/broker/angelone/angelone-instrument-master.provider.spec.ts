import { AngelOneInstrumentMasterProvider } from './angelone-instrument-master.provider';
import type { IHttpClient } from '@shared/http/http-client.interface';
import { InstrumentMasterDownloadException } from '@modules/instrument-master/exceptions/instrument-master-download.exception';

function rawEntry(
  overrides: Record<string, string> = {},
): Record<string, string> {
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

describe('AngelOneInstrumentMasterProvider', () => {
  let httpClient: jest.Mocked<IHttpClient>;
  let provider: AngelOneInstrumentMasterProvider;

  beforeEach(() => {
    httpClient = { request: jest.fn() };
    provider = new AngelOneInstrumentMasterProvider(httpClient);
  });

  it('reports its broker name', () => {
    expect(provider.brokerName).toBe('angelone');
  });

  it('downloads and maps valid entries, skipping malformed ones', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: [rawEntry(), { token: '', symbol: 'BROKEN' }],
    });

    const instruments = await provider.fetchInstruments();

    expect(instruments).toHaveLength(1);
    expect(instruments[0]?.token).toBe('99926000');
    expect(instruments[0]?.exchange).toBe('BFO');
  });

  it('requests the scrip master as JSON', async () => {
    httpClient.request.mockResolvedValue({ status: 200, body: [rawEntry()] });

    await provider.fetchInstruments();

    expect(httpClient.request).toHaveBeenCalledWith(
      expect.stringContaining('OpenAPIScripMaster.json'),
      expect.objectContaining({ responseType: 'json' }),
    );
  });

  it('throws InstrumentMasterDownloadException when the response is not an array', async () => {
    httpClient.request.mockResolvedValue({
      status: 200,
      body: { unexpected: 'shape' },
    });

    await expect(provider.fetchInstruments()).rejects.toThrow(
      InstrumentMasterDownloadException,
    );
  });

  it('throws InstrumentMasterDownloadException on an empty array', async () => {
    httpClient.request.mockResolvedValue({ status: 200, body: [] });

    await expect(provider.fetchInstruments()).rejects.toThrow(
      InstrumentMasterDownloadException,
    );
  });

  it('throws InstrumentMasterDownloadException when the HTTP call itself fails', async () => {
    httpClient.request.mockRejectedValue(new TypeError('fetch failed'));

    await expect(provider.fetchInstruments()).rejects.toThrow(
      InstrumentMasterDownloadException,
    );
  });

  it('never touches the real network — the mocked client is the only call site', async () => {
    httpClient.request.mockResolvedValue({ status: 200, body: [rawEntry()] });
    await provider.fetchInstruments();
    expect(httpClient.request).toHaveBeenCalledTimes(1);
  });
});
