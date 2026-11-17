import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateBenchmarkTestDto, CreateDatasetSubsampleDto } from '../dto/createBenchmarkTest.dto';

describe('Text size input validation', () => {
  it.each([undefined, null, 'Другое: зависит от конфигурации', 'x'.repeat(2000)])('accepts text or explicit clearing: %j', (sizeDescription) => {
    for (const dto of [
      plainToInstance(CreateBenchmarkTestDto, { sizeDescription }),
      plainToInstance(CreateDatasetSubsampleDto, { sizeDescription }),
    ]) {
      const errors = validateSync(dto, { skipMissingProperties: true });
      expect(errors.filter(({ property }) => 'sizeDescription' === property)).toEqual([]);
    }
  });

  it.each([123, {}, 'x'.repeat(2001)])('rejects malformed or overlong text: %j', (sizeDescription) => {
    for (const dto of [
      plainToInstance(CreateBenchmarkTestDto, { sizeDescription }),
      plainToInstance(CreateDatasetSubsampleDto, { sizeDescription }),
    ]) {
      expect(validateSync(dto, { skipMissingProperties: true }).map(({ property }) => property)).toContain('sizeDescription');
    }
  });
});
