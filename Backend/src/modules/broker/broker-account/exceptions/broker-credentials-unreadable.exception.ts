import { HttpStatus } from '@nestjs/common';
import { BaseException } from '@common/exceptions/base.exception';

/**
 * Thrown when a saved account's encrypted credentials cannot be decrypted
 * (e.g. `TOKEN_ENCRYPTION_KEY` differs from the one the credentials were
 * encrypted with, or the stored payload is malformed) — never a raw 500,
 * since this is a distinct, actionable failure: the user must remove and
 * re-add the account rather than simply retrying activation.
 */
export class BrokerCredentialsUnreadableException extends BaseException {
  readonly code = 'BROKER_CREDENTIALS_UNREADABLE';
  readonly httpStatus = HttpStatus.CONFLICT;

  constructor(accountId: string) {
    super(
      `Stored credentials for broker account ${accountId} could not be read. Please remove and re-add this account.`,
    );
  }
}
