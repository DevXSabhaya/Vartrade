import { HttpStatus } from '@nestjs/common';
import { BaseException } from '@common/exceptions/base.exception';

/**
 * Thrown when broker authentication itself succeeded (a real session was
 * established) but persisting that outcome — marking the account active in
 * the database — failed. Distinct from every other activation failure: the
 * broker credentials are fine, so retrying is reasonable, but this is a
 * genuine unexpected server-side failure (e.g. a transient database error),
 * not a client/configuration problem — kept at 500, but with a specific
 * code/message instead of the bare generic fallback, and always logged with
 * a correlation ID server-side.
 */
export class BrokerActivationPersistenceException extends BaseException {
  readonly code = 'BROKER_ACTIVATION_PERSISTENCE_FAILED';
  readonly httpStatus = HttpStatus.INTERNAL_SERVER_ERROR;

  constructor(accountId: string) {
    super(
      `Broker authentication succeeded for account ${accountId}, but saving the connection status failed. Please try again.`,
    );
  }
}
