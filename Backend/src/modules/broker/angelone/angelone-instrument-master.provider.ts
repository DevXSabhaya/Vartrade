import { Inject, Injectable } from '@nestjs/common';
import { HTTP_CLIENT } from '@shared/http/http-client.constants';
import type { IHttpClient } from '@shared/http/http-client.interface';
import type { Instrument } from '@modules/instrument-master/entities/instrument.entity';
import type { IInstrumentMasterProvider } from '@modules/instrument-master/interfaces/instrument-master-provider.interface';
import { InstrumentMasterDownloadException } from '@modules/instrument-master/exceptions/instrument-master-download.exception';
import { ANGELONE_INSTRUMENT_MASTER_URL } from './angelone.constants';
import { isAngelOneRawInstrument } from './angelone-instrument-raw.dto';
import { mapAngelOneInstrument } from './angelone-instrument.mapper';

const DOWNLOAD_TIMEOUT_MS = 30_000;

/**
 * The ONLY class that knows Angel One's instrument-master URL and raw JSON
 * shape. InstrumentMasterService depends solely on IInstrumentMasterProvider
 * — this class is a broker-specific IInstrumentMasterProvider implementation
 * behind that same seam. No auth required — Angel One's scrip master is a
 * public, unauthenticated download.
 */
@Injectable()
export class AngelOneInstrumentMasterProvider implements IInstrumentMasterProvider {
  readonly brokerName = 'angelone';

  constructor(@Inject(HTTP_CLIENT) private readonly httpClient: IHttpClient) {}

  async fetchInstruments(): Promise<Instrument[]> {
    let response;
    try {
      response = await this.httpClient.request<unknown>(
        ANGELONE_INSTRUMENT_MASTER_URL,
        {
          timeoutMs: DOWNLOAD_TIMEOUT_MS,
          responseType: 'json',
        },
      );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Unknown download error';
      throw new InstrumentMasterDownloadException(
        `Failed to download Angel One instrument master: ${message}`,
      );
    }

    if (!Array.isArray(response.body)) {
      throw new InstrumentMasterDownloadException(
        'Angel One instrument master response was not a JSON array',
      );
    }
    if (response.body.length === 0) {
      throw new InstrumentMasterDownloadException(
        'Angel One instrument master response was an empty array',
      );
    }

    const instruments: Instrument[] = [];
    for (const entry of response.body) {
      if (!isAngelOneRawInstrument(entry)) {
        continue;
      }
      const mapped = mapAngelOneInstrument(entry);
      if (mapped) {
        instruments.push(mapped);
      }
    }
    return instruments;
  }
}
