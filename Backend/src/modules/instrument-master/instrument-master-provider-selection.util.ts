import type { EnvironmentVariables } from '@core/config/env.validation';
import type { IInstrumentMasterProvider } from './interfaces/instrument-master-provider.interface';

/**
 * Pure selection logic behind `PRIMARY_INSTRUMENT_MASTER_PROVIDER`'s
 * useFactory — extracted so the "ANGELONE must never silently fall back to
 * MOCK" guarantee is directly unit-testable without spinning up the whole
 * Nest module (Mongo/Schedule imports and all).
 */
export function selectInstrumentMasterProvider(
  instrumentMasterProvider: EnvironmentVariables['INSTRUMENT_MASTER_PROVIDER'],
  mock: IInstrumentMasterProvider,
  angelOne: IInstrumentMasterProvider,
): IInstrumentMasterProvider {
  return instrumentMasterProvider === 'ANGELONE' ? angelOne : mock;
}
