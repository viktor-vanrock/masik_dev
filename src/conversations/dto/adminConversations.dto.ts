import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export class ListAdminConversationsDto {
  @IsOptional()
  @Transform(({ value }) => 'string' === typeof value || 'number' === typeof value ? Number(value) : NaN)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Transform(({ value }) => 'string' === typeof value || 'number' === typeof value ? Number(value) : NaN)
  @IsInt()
  @Min(1)
  @Max(100)
  limit: number = 20;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  search?: string;
}

export class TransferConversationDto {
  @IsUUID('4')
  expectedOwnerId: string;

  @IsUUID('4')
  targetUserId: string;
}
