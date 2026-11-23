import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { Equals, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { CONTACT_CONSENT_OUTDATED_MESSAGE, CONTACT_CONSENT_VERSION } from '../consent-version';

const emailAtom = String.raw`[\p{L}\p{N}!#$%&'*+/=?^_\x60{|}~-]+`;
const emailLocalPart = `${emailAtom}(?:${String.raw`\.`}${emailAtom})*`;
const emailDomain = String.raw`(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}]{2,63}`;
export const CONTACT_EMAIL_PATTERN = new RegExp(`^${emailLocalPart}@${emailDomain}$`, 'u');

export class CreateContactRequestDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('4')
  chatId: string;

  @ApiProperty({ minLength: 2, maxLength: 100 })
  @Transform(({ value }) => 'string' === typeof value ? value.trim() : value)
  @IsString()
  @Length(2, 100)
  fullName: string;

  @ApiPropertyOptional({ type: String, maxLength: 200, nullable: true, description: 'Компания посетителя; пустое значение сохраняется как null.' })
  @Transform(({ value }) => 'string' === typeof value ? value.trim() || null : value)
  @IsOptional()
  @IsString()
  @MaxLength(200)
  company?: string | null;

  @ApiProperty({ type: String, maxLength: 254, description: 'Email получателя; поддерживаются международные адреса.' })
  @Transform(({ value }) => 'string' === typeof value ? value.trim() : value)
  @IsString()
  @MaxLength(254)
  @Matches(CONTACT_EMAIL_PATTERN)
  email: string;

  @ApiProperty({ type: Boolean, enum: [true] })
  @Equals(true)
  consent: boolean;

  @ApiProperty({ type: String, enum: [CONTACT_CONSENT_VERSION], description: 'Точная версия принятого текста согласия.' })
  @Equals(CONTACT_CONSENT_VERSION, { message: CONTACT_CONSENT_OUTDATED_MESSAGE })
  consentVersion: string;
}
