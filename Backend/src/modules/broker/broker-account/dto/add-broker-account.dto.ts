import {
  IsEnum,
  IsObject,
  IsString,
  MaxLength,
  MinLength,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { BrokerId } from '../../registry/models/broker-id.enum';

/** Every value in the credentials map must be a non-empty string — which specific keys are required is broker-specific and checked separately, in `BrokerAccountService.addAccount`, against that broker's declared `credentialFields`. */
@ValidatorConstraint({ name: 'CredentialsMap', async: false })
class CredentialsMapConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    return Object.values(value as Record<string, unknown>).every(
      (v) => typeof v === 'string' && v.trim().length > 0,
    );
  }

  defaultMessage(): string {
    return 'credentials must be an object of non-empty string values';
  }
}

export class AddBrokerAccountDto {
  @IsEnum(BrokerId)
  brokerId!: BrokerId;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  displayName!: string;

  /**
   * Broker-specific credential values, keyed by the field keys that
   * broker's `BrokerMetadata.credentialFields` declares (e.g. `clientId`/
   * `accessToken` for a given broker) — never hardcoded to a fixed shape, since a
   * future broker may need entirely different fields. Never logged or
   * echoed back; stored encrypted.
   */
  @IsObject()
  @Validate(CredentialsMapConstraint)
  credentials!: Record<string, string>;
}
