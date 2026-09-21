# Рекомендации: GigaChat + PostgreSQL

Backend каталога отвечает за индексацию и поиск. Bench Factory подключается
для финального выбора рекомендаций через Qwen и для создания нового бенчмарка.

## Поиск

1. `request_recommendations` создаёт `RecommendationRequest` со статусом `pending`.
2. Backend получает embedding запроса через GigaChat `Embeddings-2`.
3. PostgreSQL ищет кандидатов двумя способами: cosine distance pgvector (`<=>`)
   и встроенный full-text (`websearch_to_tsquery`, `ts_rank_cd`).
4. Для русского и английского используются отдельные generated `tsvector`
   (`search_ru`, `search_en`) и GIN-индексы. Полный текст карточки сохраняется.
5. Два top-N списка объединяются reciprocal rank fusion: сумма `1/(60+rank)`
   умножается на 30.5. `score` — гибридная оценка от 0 до 1, не вероятность
   и не cosine similarity. Равные оценки упорядочиваются по ID.
6. Backend передаёт запрос, top-K и документы кандидатов в Factory
   (`POST /api/v1/recommendations/select`). Qwen выбирает подходящие карточки
   и объясняет выбор. Backend проверяет ID и сохраняет снимок кандидатов,
   объяснения в resultPayload и итоговые `Recommendation`. Ошибка Factory
   завершает запрос как failed; подмены LLM-выбора порядком поиска нет.
   Фронт получает `recommendation_result`. Внешнего reranker нет.

Поиск исключает удалённые и карточки вне статусов `published` и `validation`, удалённые наборы,
устаревшие проекции, чужие embedding spec и несовместимые размерности.
Перед сохранением рекомендации актуальность карточки проверяется повторно.
Пустой результат считается успешным; ошибка embedder/БД переводит запрос в `failed`.
Kafka в этом процессе не участвует.

## GigaChat

`GIGACHAT_CREDENTIALS` используется только для OAuth Basic-auth; API получает
Bearer access token. Токен кешируется до истечения срока, параллельные запросы
используют одно обновление. После 401 токен обновляется один раз; 429/5xx и
сетевые ошибки имеют ограниченные повторы. Ответы OAuth и секреты не логируются.
TLS проверяется; корпоративный CA задаётся через `NODE_EXTRA_CA_CERTS`.

Модель `Embeddings-2` возвращает 1024 координаты. Backend проверяет размерность,
числовой тип, конечность и ненулевую норму. GigaChat-векторы не обрезаются.
Запрос отправляется без Qwen-инструкции. Длинные тексты делятся на части
не более 400 UTF-8 байт; нормализованные embeddings частей усредняются с весом
по размеру части и снова нормализуются. Эта обработка включена в embedding spec.

## Переход с Qwen

1. Применить миграции: `npm run prisma:migrate:deploy`.
2. Задать переменные из `.env.example`: `EMBEDDING_PROVIDER=gigachat`,
   `EMBEDDING_MODEL=Embeddings-2`, обе размерности 1024 и GigaChat credentials.
   Удалить прежние `EMBEDDING_URL`, `EMBEDDING_SPEC_ID` и `RERANKER_*` из окружения
   либо задать корректные значения для нового провайдера.
3. Выполнить `npm run search:reindex:prod` с теми же настройками.
4. Проверить `/api/health/ready`: все карточки в статусах `published` и `validation` должны быть
   проиндексированы новым провайдером.

Перестройка требует окна обслуживания: во время неё часть карточек может
не попадать в поиск. Старые векторы нельзя использовать с новым запросом.
Историческое поле БД `reranker_version` оставлено для старых записей;
новые запросы записывают `null`, не вызывают reranker и не формируют `rerankScore`.

## Создание нового

Backend открывает `ws://agent-bench-factory:8000/ws/interviewer` с
`Authorization: Bearer <THIRD_PARTY_API_KEY>`. Factory использует тот же секрет
как `SERVICE_AUTH_TOKEN` и режим `CATALOGUE_WORKFLOW=creation`.
`init/create_new/history` восстанавливает диалог, `message` продолжает его,
`question` уточняет требования, `result` возвращает текстовое ТЗ.
Этот контракт не запускает Inventor и не утверждает, что задания уже созданы.
См. [контракт Interviewer](interviewer-creation-handoff.md).

## Qwen и карточки на валидации

Поиск, индексация, повторная проверка при сохранении и readiness одинаково
допускают `published` и `validation`. Статусы карточек при этом не меняются;
черновики, удалённые записи и устаревшие векторы исключаются.

Сначала обновите Factory, затем backend, затем frontend для показа объяснений.
Factory использует текущую Qwen-модель и `CLASSIFIER_API_KEY`.
Backend использует `THIRD_PARTY_API_KEY` как межсервисный Bearer-токен,
совпадающий с `SERVICE_AUTH_TOKEN` Factory. Адрес selection получается из
`THIRD_PARTY_WS_URL` заменой схемы на HTTP(S) и пути на
`/api/v1/recommendations/select`; `FACTORY_SELECTION_URL` переопределяет его.
Таймаут backend — 195 секунд (`FACTORY_SELECTION_TIMEOUT_MS`), Factory —
180 секунд (`RECOMMENDATION_SELECTION_TIMEOUT`).

Dev deploy запускает init-контейнер `search-index` после Vault: миграции и
`npm run search:sync:prod`. Команда индексирует только отсутствующие,
устаревшие или несовместимые документы, не инвалидируя текущие.
Повторный запуск не вызывает embeddings для уже актуальных карточек.
Если GigaChat недоступен, init завершается с ошибкой и новый pod не становится ready.
Для остальных окружений sync нужно выполнить отдельно перед обновлением backend.

Factory пишет JSON-события `recommendation_selection.started`, `.completed`,
`.failed`; они содержат request_id, модель и счётчики, без текста запросов
и секретов. Вызовы модели имеют parent_request_id для сопоставления.

## Режим запуска dev/prod

Docker и оба deployment используют `scripts/run-runtime.sh`. После загрузки
Vault скрипт закрепляет `NODE_ENV=production`, `AGENT_MODE=ws` и
`EMBEDDING_PROVIDER=gigachat`: старые smoke-настройки в Vault не включат mock.
`GIGACHAT_CREDENTIALS` и `THIRD_PARTY_API_KEY` обязательны и загружаются
из Vault/окружения. Встроенных ключей нет; отсутствующие или пустые значения
блокируют запуск.
`THIRD_PARTY_API_KEY` должен совпадать с `SERVICE_AUTH_TOKEN` Factory; это отдельный
межсервисный токен, не ключ GigaChat или Qwen. Factory требует `CLASSIFIER_API_KEY`
для Qwen. Обычные настройки backend (БД, JWT и остальные зависимости) сохраняются.

Вне контейнера реальные провайдеры также выбраны по умолчанию независимо от
`NODE_ENV`. Заглушки доступны только явно для локальных тестов:
`AGENT_MODE=mock`, `EMBEDDING_PROVIDER=mock`, `NODE_ENV=development`.
При старте backend пишет `Recommendation selection mode: ws`, а при обращении
к Factory — `Factory selection started/completed` с идентификатором запроса.
