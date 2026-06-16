import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { ExternalApiKeysService } from '@/external-api/api-keys/external-api-keys.service';

@Injectable()
export class ExternalApiKeyGuard implements CanActivate {
  constructor(private readonly apiKeysService: ExternalApiKeysService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const apiKey = this.extractApiKey(request);

    if (!apiKey) {
      throw new UnauthorizedException('External API key is required');
    }

    return this.apiKeysService.validateApiKey(apiKey);
  }

  private extractApiKey(request: Request): string | undefined {
    const headerValue = request.headers['x-api-key'];

    if (Array.isArray(headerValue)) {
      return headerValue[0];
    }

    return headerValue;
  }
}
