# API каталога: ориентиры и примеры

Актуальность: 17.11.2026. Все пути ниже начинаются с `/api`. Локальная база адреса: `http://127.0.0.1:3000/api`. Swagger находится по этому же адресу.

Это руководство объясняет основные маршруты и смысл запросов. Полный набор DTO и конкретный формат карточки смотрите в Swagger и контроллерах: их не следует заменять догадками по названиям таблиц.

## 1. Три разных способа доступа

| Клиент | Авторизация | Для чего |
| --- | --- | --- |
| UI, внутренний Postman/curl | JWT в HttpOnly cookie `access_token` | Вход, личные заявки, административные действия |
| Внешняя система → API каталога | `x-api-key` со scopes | Получение карточек, метрик, моделей и работа с результатами |
| Другой клиент → Benchmark Service | `x-benchmark-service-token` для записи | Самостоятельное управление исходными описаниями |

Последняя строка — API **другого сервиса**, `/api/v1` на порту 3100. Это не токен пользователя и не API-ключ каталога.

Для внутренних маршрутов Bearer JWT вместо cookie не является поддерживаемым способом входа. У внешнего API заголовок Authorization может содержать API-ключ, не пользовательский JWT.

Роли: `USER`, `DEMO`, `ADMIN`, `SUPERUSER`. В таблицах ниже «админ» означает ADMIN или SUPERUSER; «SuperUser» — только SUPERUSER. DEMO — обычная непривилегированная роль демонстрационной учётной записи. Назначить её может только SUPERUSER через создание или изменение пользователя; публичная регистрация всегда создаёт USER. После назначения роли нужен повторный вход: JWT хранит роль до истечения сессии.

## 2. Вход и Origin

`POST /auth/login` принимает:

```json
{
  "username": "your-local-user",
  "password": "your-local-password"
}
```

Успешный ответ: HTTP 200, `{"success":true}` и Set-Cookie. Postman должен сохранить cookie и отправлять её в следующих запросах.

Для изменяющих внутренних запросов нужен допустимый `Origin`, например `http://127.0.0.1:5173` при соответствующей локальной настройке. Это относится и к login/register/logout, несмотря на отсутствие требования предварительного входа. Referer может использоваться как запасной источник origin.

Пример с curl (пароль замените локальным, файл cookie не публикуйте):

```bash
curl -i -c /tmp/catalog-doc-session.cookies \
  -H 'Origin: http://127.0.0.1:5173' \
  -H 'Content-Type: application/json' \
  -d '{"username":"your-local-user","password":"your-local-password"}' \
  http://127.0.0.1:3000/api/auth/login
```

Для последующих запросов добавляйте `-b /tmp/catalog-doc-session.cookies`. Если сначала вошли через localhost, а затем обращаетесь к 127.0.0.1, cookie может не подойти: используйте один hostname.

`POST /auth/register`: username, email, сильный password; ответ 201 и cookie. `POST /auth/logout`: 200, очищает cookie. Logout не отзывает уже скопированный stateless JWT до истечения его срока.

### Профиль и управление пользователями

GET `/users/profile` возвращает профиль текущего пользователя после входа. POST/GET `/users`, GET/PATCH/DELETE `/users/{id}` доступны только SuperUser. Создание принимает username, email, сильный password и необязательную role. Обычная регистрация не позволяет назначить себе административную роль.

## 3. Публичное чтение

| Метод и путь | Смысл |
| --- | --- |
| GET `/catalog` | Test, сгруппированные по Benchmark |
| GET `/benchmarks` | Активные группы Benchmark |
| GET `/benchmarks/options` | Варианты групп для выбора |
| GET `/benchmarks/{id}` | Активная группа |
| GET `/benchmark-tests` | Опубликованные активные карточки |
| GET `/benchmark-tests/filters/options` | Значения для фильтров |
| GET `/benchmark-tests/{id}` | Одна публичная карточка |
| GET `/catalog/settings` | Все активные справочники в объединённом формате |
| GET `/metrics/models` | Модели |
| GET `/metrics/tests/{testId}/results` | История результатов публичного Test |

Скрытая карточка даёт 404. Активная группа сама по себе не означает, что все её Test опубликованы.

Обычные списки карточек/групп/результатов используют ответ `{data: [...], total: N}`. У `/catalog` элемент data — группа с `benchmark` и `tests`, а не плоская карточка.

### Пагинация и фильтры

Для карточек: целые `page` от 1 и `limit` от 1, `search`, `sortDirection=ASC|DESC`. Общий PaginationDto по умолчанию имеет page=1 и limit=1000; для живых клиентов лучше задавать разумный limit явно.

Сортировка карточек: `createdAt`, `name`, `sizeInSamples`, `difficulty`, `language`.

Группы в `/benchmarks` и `/catalog` сортируются по `name` или `createdAt`. В `/catalog` карточки внутри каждой группы используют выбранную сортировку карточек; при сортировке по размеру, сложности или языку сами группы упорядочены по дате создания.

UUID-фильтры:

- suiteIds, macroGroupIds, subGroupIds, abilityTaxonIds.
- domainIds, subdomainIds, languageIds, difficultyIds.
- taskTypeIds, modalityIds, capabilityIds.

Массивы UUID можно передать повторяющимися параметрами или через запятую. Текстовые skills/abilityTags лучше передавать повторяющимися параметрами. Размеры: `sizeMin`, `sizeMax`, неотрицательные значения.

### Русские и английские названия таксономии

Утверждённые названия из `Переводы таксономии.xlsx` отображаются как `name` (RU) и `nameEn` (EN). UUID справочников остаются прежними. Миграция обновляет только русские названия существующих макрогрупп, подгрупп и таксонов; новые записи и связи с замерами не создаются. Пользовательские значения вне таблицы сохраняются.

Если целевое русское имя уже занято другим UUID, миграция сохраняет обе записи и пропускает только этот перевод. Для подгрупп совпадение учитывается внутри одной макрогруппы. Явное пользовательское `nameEn` также остаётся прежним в ответах API. Проверьте такую пару перед ручной редакцией справочника, например:

```sql
SELECT source.id AS approved_id, source.name, source.name_en,
       custom.id AS custom_id, custom.name AS custom_name, custom.name_en AS custom_name_en
FROM taxonomy_macro_groups source
JOIN taxonomy_macro_groups custom ON custom.id <> source.id
  AND lower(custom.name) = lower('Базовые текстовые способности')
WHERE lower(btrim(source.name_en)) = lower('Text Foundational Capabilities');
```

Для остальных пар используйте EN/RU из `20261116120000_approved_taxonomy_translations/migration.sql` и нужную таблицу (`taxonomy_ability_taxons` или `taxonomy_sub_groups`; у подгрупп добавьте `custom.macro_group_id = source.macro_group_id`). Не удаляйте и не объединяйте UUID автоматически: если нужен перевод в хранилище, сначала согласуйте и исправьте конфликтующее название через API справочника.

При POST/PATCH `/api/benchmark-tests` вместо UUID можно передать `macroGroup`, `subGroups`, `abilityTaxons` с названиями на любом из двух языков, в том числе смешанными. Например:

```json
{
  "macroGroup": "Базовые текстовые способности",
  "subGroups": ["Knowledge & Comprehension"],
  "abilityTaxons": ["Ревью кода"],
  "abilityTags": ["Анализировать юридические положения и обязательства"]
}
```

Это фрагмент PATCH; для создания также нужны обязательные поля карточки. Подгруппы разрешаются внутри выбранной макрогруппы; при PATCH без новой макрогруппы используется текущая. `[]` очищает массив, `macroGroup: null` очищает макрогруппу, пропуск поля сохраняет значение. Одновременная передача названия и UUID допускается только при совпадении; неизвестные, неоднозначные или противоречивые значения возвращают 400 до постановки команды в очередь. API сохраняет прежний контракт UUID-полей и ответы 202 с проверкой статуса операции.

Валидные UUID при POST/PATCH приводятся к нижнему регистру; одинаковые UUID в массивах с разным регистром считаются одним значением. Регистр пользовательских `skills`, `abilityTags` и имён Metric сохраняется.

Теги навыков (`abilityTags`) принимают утверждённый русский или английский текст; в команде и ответе используется стабильное английское значение, интерфейс показывает выбранный язык. Фильтры принимают обе формы, включая прежние русские переводы. Внешний поиск сравнивает также `nameEn` справочников. Свободные теги вне утверждённой таблицы не переводятся.

Пример:

```text
GET /api/benchmark-tests?page=1&limit=20&search=math&sortColumn=name&sortDirection=ASC
GET /api/benchmark-tests?suiteIds=UUID1&suiteIds=UUID2
```

Не все списки используют полный набор фильтров Test. Источник Benchmark Service имеет собственный более узкий QueryDto.

## 4. Изменения Benchmark/Test: сначала 202, потом итог

| Метод и путь | Доступ | Успешная постановка |
| --- | --- | --- |
| POST `/benchmarks` | Админ | 202 |
| PATCH `/benchmarks/{id}` | Админ | 202 |
| DELETE `/benchmarks/{id}` | SuperUser | 202 |
| POST `/benchmarks/{id}/restore` | Админ | 202 |
| POST `/benchmark-tests` | Админ | 202 |
| PATCH `/benchmark-tests/{id}` | Админ | 202 |
| DELETE `/benchmark-tests/{id}` | SuperUser | 202 |
| POST `/benchmark-tests/{id}/restore` | Админ | 202 |

Локальная проверка может вернуть 400/404/409 ещё до постановки. После 202 источник тоже может отклонить команду.

Создание группы:

```json
{
  "name": "Локальная проверка — уникальный суффикс",
  "nameEn": "Local check — unique suffix",
  "description": "Временная группа для проверки API"
}
```

Пример ответа:

```json
{
  "operationId": "52da7b7a-5b8b-4ccf-a32c-1549f8c70c50",
  "aggregateId": "4442ee17-dd60-43f0-9421-ccceba3b1d13",
  "aggregateType": "benchmark",
  "status": "queued",
  "statusUrl": "/api/benchmark-operations/52da7b7a-5b8b-4ccf-a32c-1549f8c70c50"
}
```

**aggregateId — ID создаваемой группы/Test, operationId — ID команды.** Для следующего изменения нужен aggregateId, для проверки завершения — operationId.

`GET /benchmark-operations/{operationId}` возвращает объект с `commandEventId`, `commandEventType`, `aggregateId`, `aggregateType`, временными полями и status:

| status | Значение |
| --- | --- |
| queued | Команда ещё не отмечена отправленной в Kafka |
| processing | Отмечена отправка; итоговое событие ещё не применено каталогом |
| applied | Источник подтвердил, копия и итог операции сохранены каталогом |
| rejected | Бизнес-отказ; смотрите reasonCode, message, statusCode, при наличии deletedId |

Regular User читает свои операции; админ — любые. Чужая операция для обычного пользователя даёт 404.

HTTP 200 самого запроса статуса не означает успешную команду: нужно проверить `status === "applied"`. Для `rejected` HTTP-эквивалент причины находится внутри `statusCode`.

## 5. Форма Test в каталоге

Минимальный черновик:

```json
{
  "suiteId": "4442ee17-dd60-43f0-9421-ccceba3b1d13",
  "name": "Проверка точных ответов — уникальный суффикс",
  "nameEn": "Exact answers — unique suffix",
  "description": "Модель должна ответить на короткий вопрос заданным значением.",
  "evaluationLogic": "Сравнить ответ с эталоном.",
  "metrics": ["ExactMatch"],
  "examples": [
    {"input": "Сколько будет 2 + 2?", "output": "4"}
  ]
}
```

ID в примере условный: замените его активной группой из своего ответа. `metrics` — **имена**, не UUID. Каталог использует существующие определения по имени; если имени ещё нет, текущая реализация создаёт определение с настройками по умолчанию primary / higher_is_better. Поэтому опечатка в имени может создать лишнюю Metric. Для метрик со специальной шкалой сначала создайте корректное определение через `/metrics`.

Внутри источника сохраняется `metricIds`. При записи результата уже нужен UUID Metric, а не её имя.

Дополнительные блоки формы:

| Блок | Поля |
| --- | --- |
| Описание | descriptionEn, shortDescription, taskDescription, instructions, instructionsEn |
| Классификация | macroGroupId, subGroupIds, abilityTaxonIds, taskTypeId, modalityIds, languageId, difficultyId, capabilityIds, domainIds, subdomainIds |
| Свободные метки | skills, abilityTags |
| Размеры | sizeInSamples, sizeDescription, medianSampleSizeWords, requestLengthDist, responseLengthDist |
| Материалы | codebase, examples, references, links, datasetSubsamples |
| Проверка | evaluationLogic, humanBaseline, humanBaselineNotes, recommendedMetricsDescription, requiredGigaChatQualityLevel |
| GigaMetrics | gigaMetricAdapterName, gigaMetricSetUrl, gigaMetricLaunchCommand, gigaMetricsCodebaseUrl |
| Дополнительные сведения | confidenceScore, confidentialityLevel, knowledgeLevel, importance, importanceComment, contextFieldFormat, answerFieldFormat |
| Происхождение | isGenerated, jiraTicketId |

Распределение длины: `{"min":1,"median":5,"max":10}`, целые неотрицательные числа, min ≤ median ≤ max.

У справочного `examples[]` поле `input` непустое, `output` может быть пустой строкой, если эталонный ответ в источнике отсутствует или неоднозначен. В этом случае сохраните исходный пример дословно и явно поясните отсутствие выделенного ответа в `explanation`. ADMIN/SUPERUSER может заменить или очистить примеры и изменить размер даже после измерений, сохраняя UUID Test и результатов. Полные правила: [metadata-corrections.md](metadata-corrections.md).

`sizeDescription` — текстовый размер до 2000 символов или null, например «Другое: зависит от конфигурации». Он доступен и у Test, и у DatasetSubsample. UI показывает его вместо числа при наличии. `sizeInSamples` остаётся неотрицательным целым для фильтров, сортировки и статистики; у новых карточек с неизвестным числом используется 0. При PATCH отсутствие текста сохраняет его, явный null очищает. Изменение одного пояснения не сбрасывает известное число. Переданный массив частей, как и прежде, заменяет части целиком: для сохранения их пояснений верните их вместе с ID.

Пример части данных:

```json
{
  "name": "Проверочные примеры",
  "nameEn": "Validation examples",
  "split": "validation",
  "sizeInSamples": 100,
  "examples": [
    {"input": "Вопрос", "output": "Эталон", "explanation": "Пояснение"}
  ]
}
```

На создании ID части генерирует каталог. На обновлении верните прежний ID, чтобы сохранить идентичность. Самостоятельный HTTP API источника устроен иначе: там ID части обязателен в полном описании.

PATCH каталога **частичный**: `{"description":"Новое описание"}` сохраняет все неуказанные поля. Переданный массив заменяет прежний целиком.

Не передавайте `validationStatus`, авторство, собственную классификацию DatasetSubsample, старые субдатасетные имена или поля Run.

## 6. Заявки и модерация

| Метод и путь | Доступ |
| --- | --- |
| POST `/catalog/submissions` | Вошедший пользователь; форма Test + необязательный sourceConversationId; 202 |
| GET `/catalog/submissions/mine` | Свои заявки; page/limit/search/status |
| GET `/catalog/submissions/{testId}` | Собственная активная заявка |
| POST `/catalog/submissions/{testId}/restore` | Автор собственной заявки; 202 |
| GET `/benchmark-tests/management` | Админ, без публичного ограничения published |
| GET `/benchmark-tests/management/{id}` | Админ |
| PATCH `/catalog/entries/{testId}/moderation` | Админ; 200 |

Management Test list/detail содержат `specificationLocked: boolean`: сохранённая
отметка первого результата или любые MetricResult, включая human, скрытые из
`scores`. Публичные DTO не содержат этого поля. Полное валидное редактирование
через `PATCH /benchmark-tests/{id}` разрешено и при `true`; отметка защищает
удаление Test. UUID и существующие результаты сохраняются. Пользовательской
истории спецификаций пока нет. Примеры частичного обновления и порядок выкладки:
[редактирование карточек](metadata-corrections.md).

Публикация:

```json
{"status": "published"}
```

Отклонение:

```json
{"status": "rejected", "rejectionReason": "Нужны понятные инструкции и пример ответа"}
```

Для публикации нужна назначенная Metric. Через этот маршрут нельзя произвольно назначить автора или менять спецификацию Test.

## 7. Справочники

Общий публичный GET `/catalog/settings` возвращает три раздела: `taxonomy`, `parameters`, `domains`.

Маршруты отдельных справочников:

```text
/catalog/settings/taxonomy/macro-groups
/catalog/settings/taxonomy/sub-groups
/catalog/settings/taxonomy/ability-taxons
/catalog/settings/parameters/task-types
/catalog/settings/parameters/modalities
/catalog/settings/parameters/languages
/catalog/settings/parameters/difficulties
/catalog/settings/parameters/capabilities
/catalog/settings/domains/domains
/catalog/settings/domains/subdomains
```

Для каждого доступны GET списка / GET по ID после входа; POST/PATCH/DELETE — админу. DELETE 204 — мягкое удаление, использованные значения защищены.

Корневые значения имеют name/nameEn. Создание SubGroup требует macroGroupId; Subdomain — domainId. В объединённом GET родитель так и называется, а в ответах отдельных административных списков дочерних значений используется `parentId`. Не перепутайте форматы при импорте.

## 8. Метрики, модели, результаты

| Метод и путь | Доступ |
| --- | --- |
| POST `/metrics`, GET `/metrics`, GET `/metrics/{id}` | Вошедший пользователь |
| GET `/metrics/lookups/priorities`, `/directions` | Вошедший пользователь |
| PATCH/DELETE `/metrics/{id}` | Админ |
| POST `/metrics/models` | Вошедший пользователь |
| POST `/metrics/results` | Вошедший пользователь |
| GET `/metrics/models`, GET `/metrics/tests/{testId}/results` | Публично, результаты только опубликованного активного Test |
| GET `/metrics/admin/tests/{testId}/results` | Админ; история, включая непубликованные карточки и скрытые результаты |
| DELETE `/metrics/results/{id}` | Админ; удалить один MetricResult, ответ 200 |
| DELETE `/metrics/tests/{testId}/results` | Админ; удалить все MetricResult указанного активного Test, ответ 200 |

Metric: name, необязательный displayName, обязательные UUID priorityId/directionId из lookups, необязательные minValue/maxValue/targetValue/metadata. Проверяется minValue ≤ maxValue. Текущий API не превращает targetValue в автоматический порог приёмки результата.

Model:

```json
{"id":"local-check-model","name":"Модель для локальной проверки","provider":"local","isOpenSource":false}
```

Результат:

```json
{
  "testId": "UUID вашего Test",
  "metricId": "UUID назначенной Metric",
  "modelId": "local-check-model",
  "value": 0.75,
  "rawValue": "75%",
  "obtainedAt": "2026-09-16T09:00:00.000Z",
  "importSource": "manual-local-check"
}
```

Поля с текстом «UUID вашего…» здесь обозначают подстановку, а не буквально валидное значение. Test должен иметь активную копию и активную группу; запись результата не требует, чтобы CatalogEntry уже был published. **Публичное чтение** результата требует published.

Metric обязана быть назначена Test, Model — существовать. Число должно быть конечным и помещаться в формат БД. Текущая запись результата не проверяет value на попадание между minValue/maxValue: эти настройки не следует принимать за универсальную автоматическую валидацию качества.

API результатов возвращает страницу истории записей; поле scores карточки представляет последние значения по Model–Metric. Непустые runId/subsetId/subsampleId отвергаются.

Наличие результата не запрещает ADMIN/SUPERUSER редактировать поля Test через
частичный `PATCH /api/benchmark-tests/{id}`. UUID карточки и MetricResult сохраняются.
Удаление Test с результатами по-прежнему защищено. Примеры исправления полей:
[редактирование карточек](metadata-corrections.md).
Для редактирования не нужно удалять результаты или пересоздавать Test.

Административная история использует `PaginationDto` и ответ `{data, total}`. DELETE доступны только с cookie ADMIN/SUPERUSER и доверенным Origin; внешний API-ключ не заменяет сессию. Оба DELETE возвращают `{deletedCount, remainingResults, unlockOperation}`. Удаление последнего результата атомарно ставит команду разблокировки Test; перед удалением самой карточки дождитесь `unlockOperation.statusUrl` со статусом `applied`. Пока есть незавершённая lock/update/delete/unlock-команда этого Test, DELETE возвращает 409. Очистка по Test допускает ноль строк, чтобы повторить отклонённую разблокировку или снять прежнюю блокировку при уже пустой истории. Удаление отсутствующего отдельного результата возвращает 404.

Полные curl-примеры, проверка UUID, сохранение истории и ограниченное ожидание статуса: [удаление ошибочных результатов](ml-benchmark-upload.md#удаление-ошибочных-результатов). Для поддержки разблокировки сначала выкладывается Benchmark Service, затем Catalog Back.

## 9. Внешнее API каталога

Ключ создаёт администратор через `POST /external-api/api-keys`. Доступны список ключей, список scopes `GET /external-api/api-keys/scopes` и отзыв через DELETE по ID. Отзыв не является удалением истории.

Открытый ключ выдаётся только при создании. В БД сохраняется HMAC и префикс, а не исходный секрет; вычисление HMAC требует Vault Transit. Ключ храните как пароль.

| Scope | Маршруты / действия |
| --- | --- |
| benchmark-tests:read | POST `/external/v1/benchmark-tests/search`, GET `/fields`, GET `/fields/{field}/values`, GET `/{id}` |
| metric-definitions:read | GET `/external/v1/metrics`, GET по ID и lookups |
| metric-definitions:write | POST `/external/v1/metrics` |
| models:read / models:write | GET / POST `/external/v1/models` |
| metric-results:read | GET `/external/v1/benchmark-tests/{testId}/metric-results` |
| metric-results:write | POST `/external/v1/metric-results` |

По умолчанию ключ имеет только benchmark-tests:read. Права записи нужно назначить явно. Эти маршруты не требуют cookie/Origin, но **обязательно требуют действующий API-ключ и scope**. Декоратор Public в коде означает обход пользовательского JWT, не отсутствие защиты.

Scope `metric-results:write` разрешает создание результатов, а не их удаление. Административное удаление MetricResult доступно только через внутренние cookie-маршруты из раздела 8.

Внешний POST search — фильтрация карточек по структурированным полям, не запуск интервьюера. Используйте `fields` и DTO внешнего API; его формат отличается от внутренней формы создания.

## 10. Диалоги, Socket.IO, аналитика

HTTP GET `/conversations` и `/conversations/{id}` требуют входа и возвращают только диалоги текущего пользователя, включая роли ADMIN и SUPERUSER. Запрос чужого диалога по ID возвращает 404.

Списки `/conversations`, `/conversations/sidebar` и `/conversations/sidebar/archive`
возвращают `generationStatus` и `productionStatus`: `none`, `queued`, `running`,
`succeeded`, `failed` или `cancelled`. Это сохранённые состояния заданий,
включая чаты, которые ещё не открывались в текущем браузере. Producer относится
только к текущему Inventor заданию; история и внутренний Brief в списки не попадают.

Владелец может остановить конкретное задание:

- `POST /conversations/{id}/generation/{jobId}/cancel` — Inventor;
- `POST /conversations/{id}/production/{jobId}/cancel` — Producer.

Нужны cookie и допустимый Origin. Ответ — обычный DTO соответствующего этапа.
Очередь или работающий job переходит в `cancelled`, lease отзывается, поздний
heartbeat/complete отклоняется. Повтор безопасен; если завершение уже победило
гонку, готовый результат сохраняется. Старый jobId после перезапуска даёт 409.
Отменённый Producer не публикует частичную партию как результат и сохраняет
исходные Inventor примеры. Повторный `POST /conversations/{id}/production` с
выборкой и количеством запускает новое задание с новым UUID.

Интервьюер использует service-token маршруты
`POST /internal/v1/benchmark-jobs/session/{id}/{jobId}/cancel` и
`POST /internal/v1/production-jobs/session/{id}/{jobId}/cancel` с тем же DTO.
Session ID берётся из доверенной WS-сессии, jobId — из актуального состояния
задания; модель не выбирает владельца или чужой ID. Backend проверяет текущего
владельца, принадлежность job, удаление и ограничения DEMO/замороженного чата.
Воркер останавливается при ближайшем heartbeat, а не продолжает публиковать результат.

Только detail `/conversations/{id}` дополнительно возвращает `specification` —
частичный объект из собранных агентом сведений. Неизвестные значения отсутствуют;
при отсутствии контекста возвращается `{}`.

| Поле specification | Источник в сохранённом контексте агента |
| --- | --- |
| `goal` | `requirements.goal` |
| `domain` | `requirements.scope` |
| `language` | `requirements.language` |
| `metric` | `requirements.evaluation` |
| `taskFormat` | `requirements.output_format` |
| `name` | `benchmark_name` |
| `scenario: "create"` | Только при `creation_requested: true` |

Строковые значения обрезаются по краям; пустые строки, объекты, массивы и другие
типы пропускаются. Для имени строки `null`, `none`, `undefined` без учёта регистра
считаются отсутствующим значением. В сценарии создания (`creation_requested: true`)
или улучшения отсутствующее имя заменяется на `Новый бенчмарк`; отсутствие имени
не блокирует подготовку брифа и генерацию. Уникальность имени проверяется при
финальной публикации Test в исходном наборе. Название чата и Markdown сообщений не используются как
источник спецификации. Сырой `agentContext`, история модели, вызовы инструментов
и служебные поля остаются закрыты; в списках диалогов спецификации нет.
После следующего сохранения агентом detail возвращает актуальный снимок,
включая исправления и снятие ранее заданных значений. Схема БД не меняется.

Для владельца с актуальной ролью `DEMO` detail дополнительно содержит
`demoRequest: { status: "ready", revision: "..." }`, когда Interviewer сохранил
готовый структурированный Brief и все восемь требований для незавершённого живого запроса.
У завершённых и импортированных чатов поле отсутствует. До готовности, после
исправления требований и для остальных ролей поле отсутствует. Полный Brief
остаётся внутри `agentContext.prepared_brief`; публичный API его не возвращает.
Отдельный флаг `contactRequestAvailable: true` разрешает показать форму контактов
текущему DEMO владельцу сохранённого материала. Он доступен для готового Brief,
в том числе после завершения, и для завершённого импортированного или собранного
в конструкторе чата с сохранённой спецификацией. Старые такие чаты поддерживаются
без повторного импорта. Флаг не разрешает продолжение интервью или генерацию;
у завершённого чата `demoRequest` по-прежнему отсутствует, `readOnly` остаётся `true`.
Interviewer получает из защищённого GET `internal/v1/interviewer/conversations/{id}/agent-context`
`{ context, executionMode: "execute" | "prepare_only" }`. Режим вычисляется по
текущей роли владельца в БД и не принимается из контекста или JWT. Для DEMO
Interviewer только сохраняет Brief, без исполняемого задания. Финальное событие
`result` имеет `status: "brief_ready"`, `isFinal: true` и не содержит job/test ID.

Защищённый `PUT` того же `agent-context` принимает прежнее тело `{ context }`.
Для отслеживаемого ответа контекст содержит `request_id`, `attempt` и целочисленную
`revision`. Под блокировкой диалога Backend сверяет их с последним пользовательским
запросом и сохранённой revision: предыдущая попытка, предыдущий запрос, ответ в
`failed`, меньшая revision или другая запись с той же revision дают
`409 stale_agent_context`. Совпадающий снимок текущей попытки можно повторить;
после `responded` разрешено подтвердить доставку с новой revision. Устаревший
снимок не меняет БД. Factory должен считать 409 окончательным конфликтом и не
продолжать вызовы моделей/инструментов или сохранять его через запасной Redis.
Старые контексты без revision остаются совместимы до начала отслеживаемых
запросов; они не могут заменить версионированный снимок. Единственное начальное
исключение — первый пустой greeting без результата/Brief/заданий, когда контекст
ещё отсутствует: init может прийти до уже поставленного в очередь сообщения.

Backend также запрещает для DEMO создание/повтор Inventor и запуск Producer
через внутренние и пользовательские API (`403 demo_execution_forbidden`).
Выдача задания воркеру, heartbeat и сохранение результата проверяют актуальную
роль, поэтому изменение роли после запуска отзывает возможность продолжать
работу/публиковать результат. Просмотр ранее готовых результатов разрешён.

`POST /demo/contacts` принимает `{ conversationId, fullName, company?, email, consent: true,
consentVersion: "aij-benchfactory-personal-data-2026-11-14" }`
и возвращает `201 { publicNumber }`. Нужны cookie, допустимый Origin, текущая
роль владельца `DEMO` в БД и принадлежащий ему готовый Brief либо завершённый
импортированный/собранный в конструкторе чат с сохранённой сервером спецификацией.
При передаче такого чата форма доступна новому DEMO владельцу. Незавершённый
импорт или завершённый чат без сохранённого материала не принимают контакты (409).
Чужой/отсутствующий чат даёт 404, другая роль — 403,
неготовый запрос — 409, некорректные контакты/согласие — 400. Отсутствующая или
устаревшая версия согласия даёт 400 с сообщением «Текст согласия обновился,
обновите страницу.»; так старая форма не записывает принятие нового текста.
Совместимый `POST /contact-requests` принимает `{ chatId, fullName, company?, email,
consent: true, consentVersion: "aij-benchfactory-personal-data-2026-11-14" }`
и использует те же проверки. Каждая отправка
создаёт самостоятельное обращение; совпадение email и чата не объединяет людей.
`fullName` (ФИО) обязателен: 2–100 символов после удаления пробелов по краям.
`company` (Компания) необязателен: строка до 200 символов после удаления пробелов
по краям. Пропущенное, `null` и пустое значение сохраняются как `null`; типы,
отличные от строки и `null`, отклоняются с 400. Поле возвращается в реестре
`GET /contact-requests`, доступном только ADMIN/SUPERUSER; старые заявки получают
`company: null`. Текст и версия согласия в этой доработке не меняются.
Оба маршрута требуют заголовок `Idempotency-Key` с UUID v4. Ключ относится к
одной отправке и уникален в пределах текущей учётной записи, включая её разные
чаты. Повтор того же ключа и нормализованного тела возвращает прежний
`publicNumber`; другое тело с тем же ключом даёт 409 без раскрытия данных первой
заявки. Новый ключ создаёт отдельное обращение даже при том же чате и email.
Компания участвует в сравнении нормализованного тела: изменение компании
с тем же ключом даёт 409. Повторы старых заявок без компании совместимы;
пустая, отсутствующая и `null` компания считаются одинаковыми.
Ключ и SHA-256 тела сохраняются в БД; повтор после рестарта и конкурентная
доставка не создают дублей. Проверки владельца, текущей роли и готовности
выполняются также для повтора. Отсутствующий/неверный заголовок даёт 400.
Сохраняются версия согласия и снимок готового Brief с revision либо сохранённых
требований завершённого демонстрационного чата. Позднейшее редактирование чата
не меняет снимок уже отправленной заявки. Исторические
контакты завершённых чатов сохраняются. Контакты и снимки не
возвращаются в пользовательской истории или detail.

Готовый запрос и завершённый DEMO-чат доступны только для чтения; контакты можно
отправлять для сохранённого Brief и завершённого демонстрационного материала,
для которого detail возвращает `contactRequestAvailable: true`.
Изменение текста/требований, поиск и выбор рекомендаций, повтор ответа,
инициализация Interviewer и регенерация запрещены сервером. Заголовок и архив
не меняются; pin/unpin разрешены. Транзакционная проверка блокирует конкурентные
изменения. Доставка уже сохранённого финального `brief_ready` и подтверждение
его outbox разрешены, последующие произвольные кадры агента не сохраняются.

`DELETE /conversations/{id}` скрывает принадлежащий пользователю чат:
сохраняет `isDeleted: true` и `deletedAt`, возвращает 204. Повтор владельцем
также даёт 204; неизвестный или чужой ID — 404. Удалённый чат исключается из
обычного списка, истории, закреплённых, архива и detail (404). Сообщения, Brief,
контакты и результаты сохраняются в БД. В той же транзакции отзываются lease
активных Inventor/Producer заданий; воркер больше не может продлить работу или
сохранить результат. Изменения чата, новые контакты, внутренний контекст и
поздние результаты поиска для удалённого ID запрещены. Открытие удалённого ID
не создаёт новый диалог автоматически.

Диалоговые команды отправляются по Socket.IO с path `/api/socket.io`. Это **не обычный REST** и не raw WebSocket: клиент должен поддерживать протокол Socket.IO. Авторизация — cookie и допустимый origin.

Описание событий и процессов: [рекомендации и интервьюер](recommendations-and-interviewer.md).

Аналитика:

- POST `/analytics/benchmark-views`, `/analytics/catalog-events` — публичные события с проверкой DTO/Origin для изменяющих HTTP-запросов.
- GET `/analytics/overview`, `/benchmarks/views`, `/benchmark-tests/views`, `/events` — админ.

## 11. Ошибки и проверка в Postman

| Код / симптом | Сначала проверьте |
| --- | --- |
| 400 UUID expected | Подставился ли действительный aggregateId, а не пустая переменная или operationId |
| 400 входные данные | UUID справочников, URL, распределение длин, forbidden поля |
| 401 | Есть ли правильная cookie или внешний ключ / токен нужного сервиса |
| 403 | Роль, Origin, scope; не путайте три способа авторизации |
| 404 карточки | Публикация, удаление Test/Benchmark, полнота копии, права автора |
| 409 | Дубликат, результаты на Test, занятый справочник, незавершённая команда |
| 202, но карточки нет | Проверьте operationId до applied; затем отдельно проверьте модерацию |
| Статус processing долго | Outbox, потребители Kafka, failures/DLQ обоих сервисов |

Коллекции находятся в `postman/`. Используйте коллекцию checkpoint вместе с local environment; внешний набор — отдельно с API-ключом. Lifecycle-запросы выполняйте по порядку, имя на новый прогон делайте уникальным. Коллекция для checkpoint — вспомогательная проверка, не полный паспорт всех маршрутов.


### Banking classification (editorial Catalog metadata)

Every public/management Test response includes `isBanking: boolean` (existing entries default to false). It is independent of suite membership and taxonomy; no values are inferred from names or domains. `GET /api/benchmark-tests?isBanking=true|false` and `GET /api/catalog?isBanking=true|false` filter before pagination/counting/grouping. Omit the query to include both values. External search supports `filters.isBanking` and returns the same flag.

Admin/SuperUser can `PATCH /api/catalog/entries/{testId}/classification` with exactly `{ "isBanking": true }` (or false), using the usual session cookie and trusted Origin. The response is the updated management Test (200); inactive/missing entries return 404. The flag can change after MetricResults because it belongs to Catalog rather than the owner specification. This endpoint creates no owner command and preserves suite, specification, results, publication status and author. The owner specification also supports full validated edits after MetricResults; the lock still protects Test deletion. Classification updates refresh the semantic search document.

Deployment requires migration `20261113090000_add_catalog_banking_classification`. Apply the flag explicitly using approved Test UUIDs; this migration does not guess membership or move tests between suites.


Admin `POST /api/benchmark-tests` also accepts optional `isBanking` as a strict JSON boolean and saves it in CatalogEntry with the create outbox transaction. It is omitted from the owner specification/Kafka payload. Missing on create defaults to false. USER `/catalog/submissions` cannot assign it, and specification `PATCH /benchmark-tests/{id}` rejects it with a pointer to the classification endpoint. The local JSON seed preserves `BenchmarkTest[].isBanking`, handles explicit false, and leaves existing metadata unchanged when the column is missing. See `docs/ml-benchmark-upload.md` for upload and curl examples.
