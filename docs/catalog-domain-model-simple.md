# Модель Benchmark Catalogue простыми словами

## Главное различие

В проекте есть две большие части:

1. **Описание испытаний** — что именно можно запустить и чем измерять.
2. **Результаты запусков** — какая модель сколько набрала.

```mermaid
flowchart LR
  B["Benchmark<br/>папка / семейство"] --> T["BenchmarkTest<br/>конкретное испытание"]
  T --> S["DatasetSubset<br/>часть данных"]
  T --> E["BenchmarkExample<br/>пример input / output"]
  T --> TM["BenchmarkTestMetric<br/>разрешённая метрика"]
  MD["MetricDefinition<br/>что измерять"] --> TM

  Model["Model<br/>кого оценивали"] --> R["MetricResult<br/>полученное число"]
  B --> R
  T --> R
  S -. "необязательно" .-> R
  MD --> R
```

Самая важная цепочка:

```text
Benchmark (набор/семейство)
  -> BenchmarkTest (конкретное испытание, карточка каталога)
      -> DatasetSubset (часть данных этого испытания)
      -> MetricDefinition (чем оценивать)
      -> BenchmarkExample (пример input/output)

Model + BenchmarkTest + optional DatasetSubset + MetricDefinition
  -> MetricResult (конкретное числовое значение)
```

## Сущности каталога

### Benchmark

Контейнер или семейство испытаний. Аналог папки.

Пример: `MMLU`. Сам по себе Benchmark почти не описывает конкретную проверку —
он группирует несколько `BenchmarkTest`.

### BenchmarkTest

Главная карточка каталога и конкретное испытание модели.

Пример: `MMLU Russian`, `MMLU Math` или `Russian Dialogue`. Здесь лежат задача,
инструкции, язык, сложность, taxonomy, ссылки и список подсетов.

Именно `BenchmarkTest` сейчас ищет pgvector и рекомендует пользователю. Поле
называется `benchmarkId` только из-за старого API; фактически там
`BenchmarkTest.id`.

### DatasetSubset / subDataset / подсет

Часть данных внутри одного `BenchmarkTest`: split, домен, размер и собственные
примеры. Например, у испытания может быть `easy`, `hard`, `medicine` или `test`.

Отдельной таблицы `Dataset` или `TestDataset` в текущей Prisma-модели нет.
Физический датасет может лежать в S3 или быть доступен по ссылке, а в PostgreSQL
хранятся карточка испытания и метаданные её `DatasetSubset`.

### BenchmarkExample

Наглядный пример `input -> expected output`. Он всегда относится к
`BenchmarkTest` и при необходимости дополнительно к конкретному подсету.

### Taxonomy dictionaries

Справочники для классификации: язык, сложность, тип задачи, домен/поддомен,
модальность, capability, macro group и другие. Они не являются испытаниями — это
ярлыки, по которым карточки фильтруются и ищутся.

## Метрики и результаты

### MetricDefinition

Описание линейки: что измеряем, диапазон и в какую сторону лучше.

Примеры: accuracy, F1, latency. Это ещё не результат, а только определение
метрики.

### BenchmarkTestMetric

Техническая many-to-many связь: какие `MetricDefinition` применимы к какому
`BenchmarkTest`.

### Model

Модель, которую оценивали: например конкретная версия GigaChat или внешней LLM.

### MetricResult

Один полученный факт:

```text
эта Model
на этом Benchmark
в этом BenchmarkTest
на этом DatasetSubset (необязательно)
по этой MetricDefinition
получила value
```

Если `subsetId = null`, это общий результат всего `BenchmarkTest`. Если subset
задан — результат относится только к этой части данных.

### MetricUploadRow

Сырая строка импорта. Она хранит исходные названия и payload, даже если система
не смогла сразу сопоставить их с Model/Test/Subset/Metric. Это staging и
аудит импорта; нормализованный результат — `MetricResult`.

## Чат и рекомендации

### Conversation и Message

Контейнер всего пользовательского пути. Пока пользователь ищет существующую
карточку, `intent = find_existing`, а Interviewer не подключён. Если человек
явно переходит к созданию новой карточки, intent меняется на `create_new` и
только тогда открывается сессия Interviewer. `Message` хранит реплики этой
создающей части диалога и действия принять/отклонить рекомендацию.

### RecommendationRequest

Одна операция поиска: исходный query, снимок кандидатов pgvector/full-text и итоговый
порядок RRF. Сначала создаётся `pending`, после выполнения прямых HTTP
вызовов запись становится `completed` или `failed`.

### Recommendation

Уже готовый вариант, который можно показать и дать пользователю выбрать или
отклонить. Он связывает Conversation с `BenchmarkTest.id`.

### BenchmarkSearchDocument

Собранный текст карточки в статусе published или validation плюс embedding. Это поисковая
проекция, а не новая бизнес-сущность: её всегда можно пересобрать из каталога.

## Как получается рекомендация

```mermaid
sequenceDiagram
  actor User as Пользователь
  participant Front as Frontend
  participant Cat as Catalogue backend
  participant Emb as Embedding provider
  participant DB as PostgreSQL + pgvector
  participant Int as Interviewer

  User->>Front: Нужен бенчмарк для русского диалога
  Front->>Cat: request_recommendations
  Cat->>Emb: Превратить запрос в embedding
  Emb-->>Cat: Вектор запроса
  Cat->>DB: Векторный + полнотекстовый поиск, объединение RRF
  DB-->>Cat: Кандидаты + hybrid score
  Cat->>Int: Запрос и кандидаты для Qwen
  Int-->>Cat: Выбранные ID и объяснения
  Cat->>DB: Сохранить snapshot, итог и Recommendation
  Cat-->>Front: recommendation_result
  Front-->>User: Показать лучшие карточки
  alt Ничего не подошло, пользователь хочет создать новое
    User->>Front: Отклонить / Создать новый
    Front->>Cat: start_benchmark_creation
    Cat->>Int: init create_new + история
    Int-->>User: Интервью на создание бенчмарка
  end
```

Embedding-вектор остаётся внутри Catalogue/PostgreSQL. Backend вызывает GigaChat,
а PostgreSQL объединяет семантические и лексические совпадения. Interviewer
вызывает Qwen для финального выбора и объяснения рекомендаций, а также ведёт
диалог создания нового бенчмарка.
