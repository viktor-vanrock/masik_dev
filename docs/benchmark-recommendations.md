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
   объяснения в resultPayload и итоговые `Recommendation`.
   Фронт получает `recommendation_result`. Внешнего reranker нет.

Поиск исключает удалённые и карточки вне статусов `published` и `validation`, удалённые наборы,
устаревшие проекции, чужие embedding spec и несовместимые размерности.
Перед сохранением рекомендации актуальность карточки проверяется повторно.
Если embedding, гибридный поиск или Factory недоступны, backend использует
простой поиск слов запроса в названиях и описаниях карточек и наборов прямо
в исходных таблицах PostgreSQL. Он не требует векторного индекса и не вызывает
Factory. Результаты сортируются по доле совпавших слов и ID, версия поиска —
`postgres-substring-v1`, объяснение — «Найдено по текстовому совпадению в каталоге.».
Каждый выбор рекомендаций без модели сопровождается логом
`Recommendation selection without model` с `requestId` и `reason`:
`embedding_failed`, `hybrid_search_failed`, `hybrid_search_empty`,
`factory_selection_failed`, `agent_mode_mock` или `no_candidates`.
Для ошибок поиска отдельный лог `Hybrid retrieval failed` с тем же `requestId`
содержит причину ошибки в `error`; при ошибке Factory она записывается прямо
в лог перехода на поиск без модели. `no_candidates` означает, что выбирать нечего.
Пустой гибридный результат также запускает простой поиск. Оба способа допускают
`published` и `validation`, исключают удалённые карточки и наборы.
Пустой результат считается успешным; недоступность самой БД завершает запрос
как `failed`. Переход к резервному поиску происходит после ошибки или настроенных
таймаутов и повторов внешнего вызова, а не по предварительной проверке URL.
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
2. Задать GigaChat credentials и адреса из `.env.example`. Провайдер GigaChat,
   модель `Embeddings-2`, размерность 1024, spec ID и параметры запросов/поиска
   заданы в `src/configs/embedding.config.ts` (`GIGACHAT_SEARCH_CONFIG`).
   Старые `EMBEDDING_*`, `RERANKER_*` и `RETRIEVAL_CANDIDATE_LIMIT` не читаются
   и могут быть удалены из Vault. Они не меняют модель, адрес, размерность,
   индекс, таймауты, повторы, размер пакета или число кандидатов.
3. Выполнить `npm run search:reindex:prod` с теми же настройками.
4. Проверить отчёт индексации. `/api/health/ready` проверяет доступность PostgreSQL;
   готовность векторного индекса не блокирует простой поиск и readiness.

Перестройка требует окна обслуживания: во время неё часть карточек может
не попадать в поиск. Старые векторы нельзя использовать с новым запросом.
Историческое поле БД `reranker_version` оставлено для старых записей;
новые запросы записывают `null`, не вызывают reranker и не формируют `rerankScore`.

## Создание нового

Backend открывает `ws://agent-bench-factory:8000/ws/interviewer` с
`Authorization: Bearer <THIRD_PARTY_API_KEY>`. Factory использует тот же секрет
как `SERVICE_AUTH_TOKEN`. По умолчанию используется режим
`CATALOGUE_WORKFLOW=creation`; `legacy` включается явно.
`init/create_new/history` восстанавливает диалог, `message` продолжает его,
`question` уточняет требования, `result` возвращает текстовое ТЗ.
Этот контракт не запускает Inventor и не утверждает, что задания уже созданы.
См. [контракт Interviewer](interviewer-creation-handoff.md).

## Qwen и карточки на валидации

Поиск, индексация и повторная проверка при сохранении одинаково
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

Dev и prod запускают init-контейнер `search-index` после Vault: миграции,
`npm run catalog:sync:prod`, затем `npm run search:sync:prod`.
Импорт добавляет отсутствующие тесты из пакета релиза, сохраняя существующие карточки.
Команда индексации обрабатывает только отсутствующие,
устаревшие или несовместимые документы, не инвалидируя текущие.
Повторный запуск не вызывает embeddings для уже актуальных карточек.
Если GigaChat недоступен, sync останавливается после первого неудачного пакета,
а init пишет предупреждение и допускает запуск с простым поиском. Ошибка миграций
или импорта блокирует запуск. Фоновый worker повторит sync через минуту после ошибки.
Docker без init-контейнера импортирует каталог перед запуском API и запускает
индексацию в фоне. Подробности: [каталог при деплое](catalog-deployment.md).

Factory пишет JSON-события `recommendation_selection.started`, `.completed`,
`.failed`; они содержат request_id, модель и счётчики, без текста запросов
и секретов. Вызовы модели имеют parent_request_id для сопоставления.

## Режим запуска dev/prod

Docker и оба deployment используют `scripts/run-runtime.sh`. После загрузки
Vault скрипт закрепляет `NODE_ENV=production` и `AGENT_MODE=ws`.
Эмбеддер всегда использует GigaChat из конфига, независимо от старых переменных Vault.
`GIGACHAT_CREDENTIALS` и `THIRD_PARTY_API_KEY` загружаются из Vault/окружения.
Встроенных ключей нет. `THIRD_PARTY_API_KEY` обязателен для запуска.
Для GigaChat адреса берутся только из env/Vault, без встроенных значений.
При запуске проверяются заданные HTTPS-адреса `GIGACHAT_BASE_URL` и
`GIGACHAT_AUTH_URL`. Адрес эмбеддингов получается из `GIGACHAT_BASE_URL` добавлением
`/embeddings`; `EMBEDDING_URL` его не переопределяет.
OpenAI-совместимый путь эмбеддингов удалён. `EMBEDDING_URL` не читается и не проверяется.
Отсутствие адресов или credentials GigaChat либо недоступность сервисов включает простой поиск
после ошибки вызова. Проверка формата URL не обращается к сети; TLS при запросе проверяется.
`THIRD_PARTY_API_KEY` должен совпадать с `SERVICE_AUTH_TOKEN` Factory; это отдельный
межсервисный токен, не ключ GigaChat или Qwen. Factory требует `CLASSIFIER_API_KEY`
для Qwen. Обычные настройки backend (БД, JWT и остальные зависимости) сохраняются.

Вне контейнера эмбеддер также использует GigaChat независимо от `NODE_ENV`.
Заглушка эмбеддингов доступна только через внедрение тестового конфига в unit-тестах.
`AGENT_MODE=mock` остаётся для локального тестирования интервьюера.
При старте backend пишет `Recommendation selection mode: ws`, а при обращении
к Factory — `Factory selection started/completed` с идентификатором запроса.
