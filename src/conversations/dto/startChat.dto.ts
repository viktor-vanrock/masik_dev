import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class StartChatDto {
  @IsOptional()
  @IsString()
  @IsUUID('4')
  conversationId?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  sourceTestId?: string;

  @IsOptional()
  @IsUUID('4')
  requestId?: string;
}
