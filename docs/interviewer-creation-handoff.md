# Interviewer: контракт создания нового бенчмарка

## Граница ответственности

Interviewer не участвует в поиске рекомендаций, embeddings, pgvector или
reranking. Catalogue подключает его только после явного действия пользователя:

- `reject_recommendation` — найденная карточка не подошла;
- `start_benchmark_creation` — пользователь сразу выбрал создание нового.

На один conversation Catalogue открывает отдельное WebSocket-соединение.
URL и Bearer-ключ задаются через `THIRD_PARTY_WS_URL` и
`THIRD_PARTY_API_KEY`.

## Catalogue -> Interviewer

Первое сообщение на новом соединении и повторно после reconnect:

```json
{
  "type": "init",
  "intent": "create_new",
  "history": [
    {
      "role": "user",
      "content": {
        "kind": "text",
        "label": "Нужен бенчмарк для генерации кода"
      }
    },
    {
      "role": "user",
      "content": {
        "kind": "recommendation_rejected",
        "benchmarkId": "real-catalogue-benchmark-test-id"
      }
    }
  ]
}
```

Обычный текст пользователя:

```json
{
  "type": "message",
  "content": {
    "kind": "text",
    "label": "Нужен мультимодальный датасет"
  }
}
```

Выбор варианта:

```json
{
  "type": "message",
  "content": {
    "kind": "option",
    "id": "multimodal",
    "label": "Multimodal"
  }
}
```

`history` может также содержать предыдущие agent `question/result` и ответы
пользователя. После сетевого reconnect Catalogue сначала повторно отправляет
актуальный `init`, а затем накопленные сообщения.

## Interviewer -> Catalogue

Вопрос со свободным вводом:

```json
{
  "type": "question",
  "isFinal": false,
  "content": {
    "kind": "question",
    "label": "Опишите формат входных данных",
    "options": null
  }
}
```

Вопрос с вариантами:

```json
{
  "type": "question",
  "isFinal": false,
  "content": {
    "kind": "question",
    "label": "Какой домен вас интересует?",
    "options": [
      { "id": "nlp", "label": "NLP" },
      { "id": "cv", "label": "CV" }
    ]
  }
}
```

Финальный текст/ТЗ:

```json
{
  "type": "result",
  "isFinal": true,
  "content": {
    "kind": "result",
    "label": "Сформирован черновик нового бенчмарка: ...",
    "status": "done"
  }
}
```

`content.benchmarkId` опционален. Его можно передавать только если Interviewer
действительно создал сущность в Catalogue и возвращает её настоящий ID. Для
текстового ТЗ поле нужно опустить. Catalogue сохраняет result, завершает
conversation и показывает `label` обычным сообщением, не карточкой найденного
бенчмарка.

## Транспорт

- JSON text frames;
- стандартные WebSocket ping/pong должны поддерживаться;
- Bearer header передаётся, только если задан ключ;
- `result` завершает диалог; `question` с `isFinal=true` также закрывает WS;
- `error` передаётся на фронт без завершения conversation;
- повторные/невалидные payload не должны приводить к созданию дубликатов на
  стороне Interviewer.

## Что не нужно реализовывать в Interviewer

- вызов embedder;
- работу с pgvector;
- reranking кандидатов;
- выбор существующих BenchmarkTest;
- Kafka-контракты рекомендаций.

## Режим Factory и восстановление

По умолчанию Factory использует `CATALOGUE_WORKFLOW=creation`. В этом режиме
не создаются клиенты эмбеддингов/каталога и не запускается опрос старых Inventor
endpoint'ов. При `init.intent=create_new` WebSocket ведёт сценарий создания
бенчмарка.
Режим `CATALOGUE_WORKFLOW=legacy` включается явно и сохраняет старые
REST-маршруты рекомендаций. Внутренний текстовый поиск только для этого режима
принимает `POST /api/internal/v1/interviewer/benchmark-tests/search`
с тем же межсервисным Bearer-токеном. Запрос содержит `query` и `top_k`, ответ —
`retrieval_version` и `candidates`. `benchmark_id` обозначает ID теста;
`dataset_id` содержит ID первого набора данных теста, а для теста без набора —
явный служебный идентификатор `benchmark-test:<ID теста>`.
`THIRD_PARTY_API_KEY` backend должен совпадать с `SERVICE_AUTH_TOKEN` Factory.

При reconnect backend отправляет историю с уже отправленными user messages
и полученными вопросами. Если история заканчивается вопросом агента, Factory
ждёт новый ответ, не генерируя повторный вопрос. Результат без `benchmarkId`
валиден. Ошибка передаётся как `type=error`, `isFinal=true`,
`content={"message":"..."}`; backend показывает её, но не завершает conversation.
