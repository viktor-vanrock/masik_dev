import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { DemoChatInterviewStateDto, DemoChatMessageDto, ImportDemoConversationDto } from './import-demo-conversation.dto';

export class EditableDemoChatMessageDto extends OmitType(DemoChatMessageDto, ['kind'] as const) {
  @ApiPropertyOptional({ format: 'uuid', description: 'Existing message ID; omit for a new message. IDs must belong to this chat.' })
  @IsOptional() @IsUUID('4')
  id?: string;

  @ApiProperty({ enum: ['text', 'question', 'option', 'result', 'recommendation_selected', 'recommendation_rejected'],
    description: 'Recommendation kinds can only preserve existing messages of the same kind.' })
  @IsIn(['text', 'question', 'option', 'result', 'recommendation_selected', 'recommendation_rejected'])
  kind: DemoChatMessageDto['kind'] | 'recommendation_selected' | 'recommendation_rejected';
}

export class EditDemoConversationDto extends OmitType(ImportDemoConversationDto, ['targetUserId', 'messages'] as const) {
  @ApiProperty({ format: 'date-time', description: 'updatedAt returned by the editor GET. A stale edit returns 409.' })
  @IsDateString({ strict: true })
  expectedUpdatedAt: string;

  @ApiProperty({ format: 'uuid', description: 'Owner ID returned by the editor GET. A concurrent transfer returns 409.' })
  @IsUUID('4')
  expectedOwnerId: string;

  @ApiProperty({ type: [EditableDemoChatMessageDto], minItems: 2, maxItems: 200 })
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(200)
  @ValidateNested({ each: true }) @Type(() => EditableDemoChatMessageDto)
  messages: EditableDemoChatMessageDto[];
}

class DemoChatEditorOwnerDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() username: string;
  @ApiProperty() role: string;
}

export class DemoConversationEditorDto extends OmitType(ImportDemoConversationDto,
  ['targetUserId', 'messages', 'specification', 'productionRequestedCount'] as const) {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) userId: string;
  @ApiProperty({ type: DemoChatEditorOwnerDto }) owner: DemoChatEditorOwnerDto;
  @ApiProperty({ format: 'date-time', description: 'Exact microsecond version. Preserve this string unchanged for PUT expectedUpdatedAt.' })
  updatedAt: string;
  @ApiProperty({ type: DemoChatInterviewStateDto, description: 'Existing chats can have incomplete specifications. Complete them before saving.' })
  specification: DemoChatInterviewStateDto;
  @ApiProperty({ type: [EditableDemoChatMessageDto] }) messages: EditableDemoChatMessageDto[];
  @ApiProperty({ type: Number, nullable: true }) productionRequestedCount: number | null;
}
