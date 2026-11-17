import type { CreateBenchmarkTestDto } from './createBenchmarkTest.dto';

export const BENCHMARK_TEST_CREATE_EXAMPLE: CreateBenchmarkTestDto = {
  'suiteId': '44444444-4444-4444-8444-444444444444',
  'name': 'AIJ: ответы службы поддержки',
  'nameEn': 'AIJ: support answers',
  'description': 'Проверка коротких инструкций по обращениям в службу поддержки.',
  'descriptionEn': 'Evaluate short instructions for support requests.',
  'shortDescription': 'Почта и доступ к сервисам',
  'instructions': 'Дайте короткую безопасную инструкцию. Не запрашивайте пароль.',
  'languageId': null,
  'difficultyId': null,
  'taskTypeId': null,
  'macroGroupId': null,
  'skills': [
    'Следование инструкциям',
  ],
  'abilityTags': [
    'support',
  ],
  'subGroupIds': [],
  'abilityTaxonIds': [],
  'domainIds': [],
  'subdomainIds': [],
  'modalityIds': [],
  'capabilityIds': [],
  'metrics': [
    '55555555-5555-4555-8555-555555555555',
  ],
  'sizeInSamples': 2,
  'medianSampleSizeWords': 10,
  'requestLengthDist': {
    'min': 6,
    'median': 10,
    'max': 14,
  },
  'responseLengthDist': {
    'min': 8,
    'median': 12,
    'max': 16,
  },
  'isGenerated': false,
  'evaluationLogic': 'Сравнить инструкцию с эталонным ответом.',
  'examples': [
    {
      'input': 'Как восстановить доступ к корпоративной почте?',
      'output': 'Используйте корпоративную форму сброса пароля. При ошибке создайте обращение в поддержку.',
    },
  ],
  'datasetSubsamples': [],
  'references': [],
  'links': [],
};
