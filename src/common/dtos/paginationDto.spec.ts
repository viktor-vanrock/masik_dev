import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PaginationDto } from './paginationDto.dto';

describe('pagination query validation', () => {
  it('preserves defaults and converts valid numeric query values', () => {
    expect(plainToInstance(PaginationDto, {})).toMatchObject({ page: 1, limit: 1000 });
    const query = plainToInstance(PaginationDto, { page: '2', limit: '20', sortDirection: 'ASC' });
    expect(query).toMatchObject({ page: 2, limit: 20, sortDirection: 'ASC' });
    expect(validateSync(query)).toEqual([]);
  });

  const invalidValues = ['1.5', '1abc', '', 'NaN', 'Infinity', '0', '-1', ['1'], ['1', '2'], true, { value: '1' }].map(value => ({ value }));
  it.each(invalidValues)('rejects invalid page and limit: $value', ({ value }) => {
    for (const field of ['page', 'limit']) {
      const errors = validateSync(plainToInstance(PaginationDto, { [field]: value }));
      expect(errors.some(error => error.property === field)).toBe(true);
    }
  });

  it('advertises the exact accepted direction values', () => {
    const errors = validateSync(plainToInstance(PaginationDto, { sortDirection: 'asc' }));
    expect(errors[0].constraints?.isEnum).toBe('Sort direction must be either ASC or DESC');
  });
});
