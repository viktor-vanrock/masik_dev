import { createHash, randomUUID } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EmbeddingEnvType } from '@/configs/types';
import { EmbeddingVector } from './types';

type EmbeddingResponseItem = Readonly<{
  index?: unknown;
  embedding?: unknown;
}>;

type EmbeddingInputKind = 'query' | 'document';

@Injectable()
export class EmbeddingService {
  private readonly config: EmbeddingEnvType;
  private token: { value: string; expiresAt: number } | null = null;
  private tokenRequest: Promise<string> | null = null;

  constructor(configService: ConfigService) {
    this.config = configService.getOrThrow<EmbeddingEnvType>('embedding');
  }

  get specId(): string {
    return this.config.specId;
  }

  get batchSize(): number {
    return this.config.batchSize;
  }

  async embedQuery(input: string): Promise<EmbeddingVector> {
    const [result] = await this.embedMany([input], 'query');
    if (!result) {
      throw new ServiceUnavailableException(
        'Embedding provider returned no query embedding'
      );
    }
    return result;
  }

  async embedDocument(input: string): Promise<EmbeddingVector> {
    const [result] = await this.embedDocuments([input]);
    if (!result) {
      throw new ServiceUnavailableException(
        'Embedding provider returned no document embedding'
      );
    }
    return result;
  }

  embedDocuments(
    inputs: readonly string[]
  ): Promise<readonly EmbeddingVector[]> {
    return this.embedMany(inputs, 'document');
  }

  private async embedMany(
    inputs: readonly string[],
    kind: EmbeddingInputKind
  ): Promise<readonly EmbeddingVector[]> {
    if (0 === inputs.length) return [];

    const normalizedInputs = inputs.map((input, index) => {
      const normalized = input.trim();
      if (!normalized) {
        throw new Error(`Embedding input[${index}] must not be empty`);
      }
      return normalized;
    });

    if ('mock' === this.config.provider) {
      return normalizedInputs.map((input) => ({
        values: this.mockVector(input, this.config.dimensions),
        dimensions: this.config.dimensions,
        model: this.config.model,
      }));
    }

    const providerInputs = 'query' === kind && 'openai-compatible' === this.config.provider
      ? normalizedInputs.map((input) => this.formatQuery(input))
      : normalizedInputs;

    let lastError: unknown;

    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      try {
        return 'gigachat' === this.config.provider
          ? await this.embedGigaChatInputs(providerInputs)
          : await this.fetchEmbeddings(providerInputs);
      } catch (error: unknown) {
        lastError = error;
        if (attempt === this.config.maxRetries || !this.isRetryable(error)) {
          break;
        }
        await this.delay(this.config.retryDelayMs * 2 ** attempt);
      }
    }

    const message = lastError instanceof Error
      ? lastError.message
      : String(lastError);
    throw new ServiceUnavailableException(
      `Embedding provider is unavailable: ${message}`
    );
  }

  private async fetchEmbeddings(
    inputs: readonly string[],
    refreshUnauthorized = true
  ): Promise<readonly EmbeddingVector[]> {
    const accessToken = 'gigachat' === this.config.provider
      ? await this.getAccessToken()
      : this.config.apiKey;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await fetch(this.config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken
            ? { Authorization: `Bearer ${accessToken}` }
            : {}),
        },
        body: JSON.stringify({
          model: this.config.model,
          input: inputs,
        }),
        signal: controller.signal,
      });

      if (401 === response.status && 'gigachat' === this.config.provider && refreshUnauthorized) {
        // A concurrent call may already have refreshed the rejected token.
        if (this.token?.value === accessToken) this.token = null;
        clearTimeout(timeout);
        return await this.fetchEmbeddings(inputs, false);
      }
      if (!response.ok) {
        throw new EmbeddingHttpError(response.status);
      }

      const payload = await response.json() as Record<string, unknown>;
      if (!Array.isArray(payload.data) || payload.data.length !== inputs.length) {
        throw new Error('response.data has unexpected length');
      }

      const ordered = (payload.data as EmbeddingResponseItem[])
        .map((item, fallbackIndex) => ({
          item,
          index: 'number' === typeof item.index ? item.index : fallbackIndex,
        }))
        .sort((left, right) => left.index - right.index);

      if (
        ordered.some(
          ({ index }, position) =>
            !Number.isInteger(index) || index !== position
        )
      ) {
        throw new Error('response.data contains invalid or duplicate indexes');
      }

      return ordered.map(({ item }, index) => {
        const values = this.prepareVector(item.embedding, index);
        return {
          values,
          dimensions: values.length,
          model:
            'string' === typeof payload.model && payload.model.trim()
              ? payload.model
              : this.config.model,
        };
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async embedGigaChatInputs(inputs: readonly string[]): Promise<readonly EmbeddingVector[]> {
    // Embeddings-2 has a 512-token window. A conservative UTF-8 byte bound
    // stays below that window without truncating multilingual documents.
    const groups = inputs.map((input) => {
      const chunks: string[] = [];
      let chunk = '';
      let bytes = 0;
      for (const character of input) {
        const size = Buffer.byteLength(character, 'utf8');
        if (bytes + size > 400) {
          if (chunk.trim()) chunks.push(chunk);
          chunk = '';
          bytes = 0;
        }
        chunk += character;
        bytes += size;
      }
      if (chunk.trim()) chunks.push(chunk);
      return chunks;
    });
    const chunks = groups.flat();
    const embedded: EmbeddingVector[] = [];
    for (let offset = 0; offset < chunks.length; offset += this.config.batchSize) {
      embedded.push(...await this.fetchEmbeddings(chunks.slice(offset, offset + this.config.batchSize)));
    }
    let offset = 0;
    return groups.map((group, index) => {
      const values = Array<number>(this.config.dimensions).fill(0);
      for (const chunk of group) {
        const vector = embedded[offset++];
        if (!vector) throw new Error('Incomplete GigaChat chunk embeddings');
        const weight = Buffer.byteLength(chunk, 'utf8');
        vector.values.forEach((value, axis) => { values[axis] += value * weight; });
      }
      return {
        values: this.prepareVector(values, index),
        dimensions: this.config.dimensions,
        model: this.config.model,
      };
    });
  }

  private prepareVector(value: unknown, index: number): readonly number[] {
    if (!Array.isArray(value) || 0 === value.length) {
      throw new Error(`embedding[${index}] is empty or invalid`);
    }

    const received = value as number[];
    if (received.some((item) => typeof item !== 'number' || !Number.isFinite(item))) {
      throw new Error(`embedding[${index}] contains a non-finite value`);
    }

    let values: number[];
    if (received.length === this.config.dimensions) {
      values = received;
    } else if ('openai-compatible' === this.config.provider && received.length === this.config.sourceDimensions) {
      values = received.slice(0, this.config.dimensions);
    } else {
      throw new Error(
        `embedding[${index}] has ${received.length} dimensions; ` +
        `expected ${this.config.dimensions} or ${this.config.sourceDimensions}`
      );
    }

    const norm = Math.sqrt(
      values.reduce((sum, item) => sum + item * item, 0)
    );
    if (!Number.isFinite(norm) || 0 === norm) {
      throw new Error(`embedding[${index}] has zero norm`);
    }

    return values.map((item) => item / norm);
  }

  private formatQuery(query: string): string {
    return `Instruct: ${this.config.queryInstruction}\nQuery: ${query}`;
  }

  private async getAccessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 60_000) {
      return this.token.value;
    }
    if (!this.tokenRequest) {
      this.tokenRequest = this.requestAccessToken().finally(() => {
        this.tokenRequest = null;
      });
    }
    return this.tokenRequest;
  }

  private async requestAccessToken(): Promise<string> {
    if (!this.config.credentials || !this.config.authUrl || !this.config.scope) {
      throw new Error('GigaChat credentials, auth URL and scope are required');
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const response = await fetch(this.config.authUrl, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${this.config.credentials}`,
          RqUID: randomUUID(),
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ scope: this.config.scope }).toString(),
        signal: controller.signal,
      });
      if (!response.ok) throw new EmbeddingHttpError(response.status);
      const payload = await response.json() as Record<string, unknown>;
      if (typeof payload.access_token !== 'string' || !payload.access_token.trim() ||
          typeof payload.expires_at !== 'number' || !Number.isFinite(payload.expires_at) ||
          payload.expires_at <= Date.now() + 60_000) {
        throw new Error('GigaChat returned an invalid access token or expiration');
      }
      this.token = { value: payload.access_token, expiresAt: payload.expires_at };
      return this.token.value;
    } finally {
      clearTimeout(timeout);
    }
  }

  private isRetryable(error: unknown): boolean {
    if (error instanceof EmbeddingHttpError) {
      return 408 === error.status ||
        429 === error.status ||
        error.status >= 500;
    }

    return error instanceof TypeError ||
      (error instanceof Error && 'AbortError' === error.name);
  }

  private mockVector(input: string, dimensions: number): readonly number[] {
    const values = Array<number>(dimensions).fill(0);
    const tokens = input
      .toLocaleLowerCase('ru-RU')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    for (const token of tokens) {
      const digest = createHash('sha256').update(token).digest();
      for (let offset = 0; offset < 8; offset += 2) {
        const index = digest.readUInt16BE(offset) % dimensions;
        const sign = 0 === (digest[offset + 8] ?? 0) % 2 ? 1 : -1;
        values[index] = (values[index] ?? 0) + sign;
      }
    }

    const norm = Math.sqrt(
      values.reduce((sum, item) => sum + item * item, 0)
    );
    if (0 === norm) {
      throw new Error('Cannot create a mock embedding for empty input');
    }
    return values.map((item) => item / norm);
  }

  private async delay(milliseconds: number): Promise<void> {
    if (milliseconds <= 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  }
}

class EmbeddingHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
    this.name = EmbeddingHttpError.name;
  }
}
