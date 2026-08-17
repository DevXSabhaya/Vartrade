/**
 * Angel One's publicly documented, unauthenticated instrument/scrip-master
 * JSON download. Confirmed via the migration audit as the correct current
 * source. This constant lives only inside the Angel One adapter — nothing
 * outside modules/broker/angelone knows it exists.
 */
export const ANGELONE_INSTRUMENT_MASTER_URL =
  'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
