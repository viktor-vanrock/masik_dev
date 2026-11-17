import { ApiProperty, OmitType } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { CreateContactRequestDto } from './create-contact-request.dto';

export class CreateDemoContactDto extends OmitType(CreateContactRequestDto, ['chatId']) {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('4')
  conversationId: string;
}
