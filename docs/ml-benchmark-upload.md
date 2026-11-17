# Загрузка бенчмарков и результатов через API каталога

Инструкция для ML разработчиков. Используется обычная пользовательская сессия: внешний API ключ и Vault не нужны. Все примеры относятся к API **каталога**, а не к отдельному Benchmark Service.

## Адреса и права

- Dev: `https://benchmark-catalog.dev.sberdevices.ru`.
- Swagger UI: `https://benchmark-catalog.dev.sberdevices.ru/api`.
- OpenAPI JSON: `https://benchmark-catalog.dev.sberdevices.ru/api-json`.
- Для другого стенда замените базовый адрес во всех запросах; UUID объектов и cookie между стендами переносить нельзя.

| Операция | Роль |
| --- | --- |
| Отправить готовую карточку на модерацию, создать метрику/модель/результат | USER, ADMIN или SUPERUSER |
| Создать группу бенчмарков, редактировать карточки, публиковать | ADMIN или SUPERUSER |
| Читать административную историю и удалять MetricResult | ADMIN или SUPERUSER |
| Импортировать завершённый демо чат | SUPERUSER; отдельная [инструкция](ml-demo-chat-import.md) |

**Benchmark** — родительская группа. **BenchmarkTest / Test** — карточка испытания в этой группе. **MetricResult** — численная оценка конкретной модели по метрике, назначенной карточке. Готовые задания в демо чате — другая сущность; загрузка численных оценок их не создаёт.

## Вход

Для curl нужны `curl` и `jq`. В командах ниже переменная `API` содержит адрес без `/api`. Выполняйте их из корня backend репозитория; примеры файлов находятся в `docs/examples/`.

```bash
API='https://benchmark-catalog.dev.sberdevices.ru'
ML_LOGIN='выданный-логин'
read -r -s ML_PASSWORD
# Введите пароль и нажмите Enter.
jq -n --arg username "$ML_LOGIN" --arg password "$ML_PASSWORD" \
  '{username: $username, password: $password}' |
  curl --fail-with-body -sS -c ml-session.cookies \
    -H "Origin: $API" -H 'Content-Type: application/json' \
    --data-binary @- "$API/api/auth/login"
unset ML_PASSWORD
curl --fail-with-body -sS -b ml-session.cookies "$API/api/users/profile" | jq .
```

Cookie файл является секретом: не коммитьте его и не передавайте другим людям. JWT в `Authorization: Bearer` для этих ручек не поддерживается. Для каждого POST/PATCH/DELETE передавайте `Origin` своего стенда. Корпоративный CA должен быть установлен в системе или указан через `curl --cacert /path/to/company-ca.pem`.

В Swagger: раскройте `auth` → `POST /api/auth/login`, введите логин и пароль и нажмите Execute. Браузер сохранит HttpOnly cookie. После этого выполняйте остальные запросы в этом же браузере на том же домене; JWT в Authorize вставлять не надо. При истечении сессии повторите вход.

## Подготовка справочников и группы

```bash
curl --fail-with-body -sS "$API/api/benchmarks/options" | jq .
curl --fail-with-body -sS "$API/api/catalog/settings" > ml-settings.json
jq . ml-settings.json
curl --fail-with-body -sS -b ml-session.cookies "$API/api/metrics" | jq .
```

Берите UUID справочников из `ml-settings.json`, а не из примеров. Неизвестный UUID будет отклонён. Для подгруппы `subGroupIds` нужен соответствующий `macroGroupId`; для `subdomainIds` нужно указать родительский домен в `domainIds`. Классификация необязательна для самого создания; заполните подходящие поля для показа на конференции.

Сохраните UUID существующей группы:

```bash
SUITE_ID='UUID-существующей-группы'
```

Если группы нет, ADMIN/SUPERUSER создаёт её:

```bash
curl --fail-with-body -sS -b ml-session.cookies \
  -H "Origin: $API" -H 'Content-Type: application/json' \
  -d '{"name":"AIJ: поддержка","nameEn":"AIJ: support","description":"Испытания службы поддержки"}' \
  "$API/api/benchmarks" > ml-suite-operation.json
jq . ml-suite-operation.json
```

Запись асинхронная: ответ `202` содержит `aggregateId` — будущий UUID группы, `operationId` и `statusUrl`. **202 означает принятие команды, а не готовую запись.**

```bash
SUITE_ID=$(jq -r .aggregateId ml-suite-operation.json)
STATUS_PATH=$(jq -r .statusUrl ml-suite-operation.json)
curl --fail-with-body -sS -b ml-session.cookies "$API$STATUS_PATH" | jq .
```

Повторяйте GET статуса с паузой 1–2 секунды до `applied` или `rejected`. При `rejected` смотрите `reasonCode` и `message`, исправьте запрос. При `queued/processing` не создавайте дубликат: сначала разберитесь с выполнением команды. После `applied` группа доступна через `GET /api/benchmarks/{SUITE_ID}`. Такой же порядок применяется к созданию и изменению Test.

## Метрика для публикации

Можно использовать существующую метрику. Новую создавайте только при необходимости: имя метрики уникально. Для публикации карточке нужна хотя бы одна назначенная существующая метрика.

```bash
curl --fail-with-body -sS -b ml-session.cookies "$API/api/metrics/lookups/priorities" | jq .
curl --fail-with-body -sS -b ml-session.cookies "$API/api/metrics/lookups/directions" | jq .
PRIORITY_ID='UUID-выбранного-приоритета'
DIRECTION_ID='UUID-выбранного-направления'
jq -n --arg priority "$PRIORITY_ID" --arg direction "$DIRECTION_ID" \
  '{name:"aij-support-accuracy", displayName:"AIJ Support Accuracy", priorityId:$priority, directionId:$direction, minValue:0, maxValue:1}' |
  curl --fail-with-body -sS -b ml-session.cookies -H "Origin: $API" \
    -H 'Content-Type: application/json' --data-binary @- "$API/api/metrics" > ml-metric.json
METRIC_ID=$(jq -r .id ml-metric.json)
```

Если метрика уже есть, вместо её создания просто задайте `METRIC_ID='UUID-существующей-метрики'`.

## Создание карточки

Полный пример: [examples/benchmark-test.json](examples/benchmark-test.json). Замените UUID группы и метрики. Необязательные `languageId`, `difficultyId`, `taskTypeId`, `macroGroupId` в примере равны `null`; замените подходящими UUID из справочников, если они известны.

```bash
jq --arg suite "$SUITE_ID" --arg metric "$METRIC_ID" \
  '.suiteId=$suite | .metrics=[$metric]' \
  docs/examples/benchmark-test.json > ml-test.json
curl --fail-with-body -sS -b ml-session.cookies -H "Origin: $API" \
  -H 'Content-Type: application/json' --data-binary @ml-test.json \
  "$API/api/catalog/submissions" > ml-test-operation.json
jq . ml-test-operation.json
TEST_ID=$(jq -r .aggregateId ml-test-operation.json)
STATUS_PATH=$(jq -r .statusUrl ml-test-operation.json)
curl --fail-with-body -sS -b ml-session.cookies "$API$STATUS_PATH" | jq .
```

Дождитесь `applied`. `POST /api/catalog/submissions` доступен обычному USER: автор берётся из сессии, статус — `validation`. Проходить интервью не требуется. Не передавайте `authorId` или `validationStatus`. `sourceConversationId` нужен только для привязки к своему уже завершённому чату; для самостоятельной загрузки его пропустите.

ADMIN/SUPERUSER также может отправить тот же `ml-test.json` в `POST /api/benchmark-tests`. Это административное создание карточки; оно также не заменяет публикацию.

Основные поля:

| Поля | Формат |
| --- | --- |
| `suiteId`, `name`, `nameEn`, `description` | Обязательны. Группа должна существовать |
| `metrics` | Массив UUID определений метрик, не названия и не численные оценки |
| `examples` | Массив `{input, output, explanation?}` |
| `datasetSubsamples` | Описания частей набора с собственными примерами; классификация наследуется от Test |
| `sizeInSamples`, `medianSampleSizeWords` | Неотрицательные целые |
| `sizeDescription` | Необязательная строка до 2000 символов или null: размер словами, включая «Другое». Также доступна у DatasetSubsample. Числовой размер сохраняется для статистики; неизвестный — 0 |
| `requestLengthDist`, `responseLengthDist` | `{min, median, max}`, неотрицательные целые, `min ≤ median ≤ max` |
| `links` | `{type, title, url}`; типы `obs`, `gitverse`, `github`, `docs`, `dataset`, `score_racoon`, `giga_metrics`, `other` |
| `references` | `{title, url}`; URL HTTP/HTTPS |

API сохраняет описание, ссылки, статистику и примеры. Это не загрузка произвольного бинарного датасета и не запуск оценки модели. Ссылку на полный датасет укажите в `links` с `type: "dataset"`.

## Модерация и проверка сайта

После `applied` автор смотрит заявку через `GET /api/catalog/submissions/{TEST_ID}` и `GET /api/catalog/submissions/mine`. ADMIN/SUPERUSER использует `GET /api/benchmark-tests/management/{TEST_ID}`.

Публикация выполняется ADMIN/SUPERUSER:

```bash
curl --fail-with-body -sS -X PATCH -b ml-session.cookies -H "Origin: $API" \
  -H 'Content-Type: application/json' -d '{"status":"published"}' \
  "$API/api/catalog/entries/$TEST_ID/moderation" | jq .
curl --fail-with-body -sS "$API/api/benchmark-tests/$TEST_ID" | jq .
```

Для отказа используется `{"status":"rejected","rejectionReason":"Причина отказа"}`. До публикации публичный GET карточки возвращает 404 — это ожидаемо. Не пытайтесь менять статус через PATCH Test.

Изменение описания ADMIN/SUPERUSER: `PATCH /api/benchmark-tests/{TEST_ID}` с нужными полями и последующей проверкой operation status. Удаление: `DELETE /api/benchmark-tests/{TEST_ID}`; восстановление: `POST /api/benchmark-tests/{TEST_ID}/restore`. Группу с активными Test удалить нельзя.

## Модель и численные результаты

ADMIN/SUPERUSER может редактировать все поля существующего Test через `PATCH /api/benchmark-tests/{TEST_ID}` и после записи результатов. UUID карточки и MetricResult сохраняются: очищать результаты для редактирования не нужно. Первый результат защищает **удаление Test**; порядок удаления ошибочных результатов описан ниже.

```bash
curl --fail-with-body -sS -b ml-session.cookies -H "Origin: $API" \
  -H 'Content-Type: application/json' \
  -d '{"id":"aij-support-model","name":"AIJ Support Model","provider":"ML team","isOpenSource":false}' \
  "$API/api/metrics/models" | jq .

jq -n --arg test "$TEST_ID" --arg metric "$METRIC_ID" \
  '{testId:$test, metricId:$metric, modelId:"aij-support-model", value:0.92, rawValue:"92%", importSource:"aij-ml-upload", sourceMode:"benchmark"}' |
  curl --fail-with-body -sS -b ml-session.cookies -H "Origin: $API" \
    -H 'Content-Type: application/json' --data-binary @- "$API/api/metrics/results" | jq .
curl --fail-with-body -sS "$API/api/metrics/tests/$TEST_ID/results" | jq .
```

Создание модели — upsert по `id`. Запись MetricResult добавляет историческую запись; повтор того же POST не является идемпотентным. Метрика должна быть назначена Test, модель — существовать. Публичное чтение результатов доступно для опубликованной активной карточки. `runId`, `subsetId`, `subsampleId` сейчас не поддерживаются.

## Удаление ошибочных результатов

Эти операции доступны только ADMIN/SUPERUSER с пользовательской cookie. API-ключ, включая scope `metric-results:write`, не даёт права удалять результаты. Для DELETE нужен активный Test в активной группе. Удаляются выбранные строки MetricResult; UUID Test, метрик и моделей сохраняются. Очистка не нужна для PATCH карточки и не удаляет сам Test.

Сначала проверьте `TEST_ID` и сохраните историю. Административный список включает непубликованные карточки и результаты, скрытые из публичной выдачи:

```bash
curl --fail-with-body -sS -b ml-session.cookies \
  "$API/api/benchmark-tests/management/$TEST_ID" > ml-test-before-cleanup.json
curl --fail-with-body -sS -b ml-session.cookies \
  "$API/api/metrics/admin/tests/$TEST_ID/results?page=1&limit=100&sortColumn=obtainedAt&sortDirection=DESC" \
  > ml-results-before-cleanup.json
jq . ml-results-before-cleanup.json
```

Ответ списка — `{data: [...], total: N}`. Если `total > 100`, прочитайте и сохраните остальные страницы, увеличивая `page`. `id` в строке результата — UUID **MetricResult**, а `testId` — UUID карточки. Не используйте UUID определения метрики вместо UUID результата.

Выберите **один** из двух вариантов. Для удаления одной ошибочной записи возьмите её UUID из проверенного административного списка:

```bash
RESULT_ID='UUID-выбранного-MetricResult'
curl --fail-with-body -sS -X DELETE -b ml-session.cookies \
  -H "Origin: $API" "$API/api/metrics/results/$RESULT_ID" \
  > ml-results-cleanup.json
jq . ml-results-cleanup.json
```

Если подтверждено, что нужно удалить **всю** историю результатов именно этой карточки, вместо предыдущего DELETE выполните:

```bash
curl --fail-with-body -sS -X DELETE -b ml-session.cookies \
  -H "Origin: $API" "$API/api/metrics/tests/$TEST_ID/results" \
  > ml-results-cleanup.json
jq . ml-results-cleanup.json
```

Оба DELETE возвращают `200` и `{deletedCount, remainingResults, unlockOperation}`. `deletedCount` — число удалённых строк, `remainingResults` — число всех оставшихся результатов этого Test. Результаты других Test не затрагиваются. Если результаты ещё остались, `unlockOperation` равен `null`: Test продолжает быть защищён от удаления.

Удаление последнего результата атомарно ставит команду разблокировки в очередь. `200` подтверждает очистку в каталоге, но **не завершение разблокировки в Benchmark Service**. Если `unlockOperation` не равен `null`, дождитесь `applied` по его `statusUrl`. Пример делает не более 60 проверок с паузой две секунды и сетевым таймаутом 10 секунд на запрос; при ошибке останавливается:

```bash
STATUS_PATH=$(jq -r '.unlockOperation.statusUrl // empty' ml-results-cleanup.json)
if [ -n "$STATUS_PATH" ]; then
  UNLOCK_STATUS=''
  for ATTEMPT in $(seq 1 60); do
    if ! curl --fail-with-body --connect-timeout 5 --max-time 10 -sS -b ml-session.cookies \
      "$API$STATUS_PATH" > ml-unlock-status.json; then
      cat ml-unlock-status.json
      exit 1
    fi
    UNLOCK_STATUS=$(jq -r '.status' ml-unlock-status.json)
    case "$UNLOCK_STATUS" in
      applied) break ;;
      rejected) cat ml-unlock-status.json; exit 1 ;;
      queued|processing) sleep 2 ;;
      *) cat ml-unlock-status.json; exit 1 ;;
    esac
  done
  if [ "$UNLOCK_STATUS" != 'applied' ]; then
    echo 'Разблокировка ещё не подтверждена: сохраните statusUrl и проверьте доставку команды.' >&2
    exit 1
  fi
fi
```

После `applied` перечитайте management карточку и административную историю. Для удаления самого Test необходимо отсутствие результатов и подтверждённая разблокировка; это отдельная операция `DELETE /api/benchmark-tests/{TEST_ID}` для SUPERUSER с собственным ответом `202` и проверкой статуса. При появлении нового результата Test снова защищается от удаления.

Если старая блокировка сохранилась при уже пустой истории или unlock завершился `rejected`, после проверки причины можно повторить очистку **по Test**: даже при `deletedCount: 0` она ставит новую команду разблокировки. Повтор удаления уже удалённого отдельного MetricResult вернёт `404`. Пока lock/update/delete/unlock этого Test не завершён, очистка возвращает `409`: дождитесь исхода операции, не запускайте параллельные DELETE. Таймаут ожидания сам по себе не означает `rejected` и не повод дублировать команду.

Пока unlock не завершён, добавление новых результатов и PATCH/DELETE Test также возвращают `409`, чтобы не обойти защиту гонкой. Перед PATCH/DELETE Test нужно дождаться и первой lock-команды: иначе версия владельца может измениться раньше применения правок. Обычная доставка первой lock-команды не запрещает последовательную загрузку нескольких результатов; дожидаться lock после каждого POST результата не требуется.

Для новых ручек и разблокировки обязательна выкладка **обоих** сервисов: сначала Benchmark Service с поддержкой unlock-команды, затем Catalog Back. При старом владельце нельзя считать карточку разблокированной по одному успешному DELETE в каталоге.

## Ошибки

| Код | Действие |
| --- | --- |
| 400 | Исправить поля по `message`; проверить UUID, связи справочников, назначение метрики |
| 401 | Повторить вход; проверить cookie и адрес стенда |
| 403 | Проверить роль и `Origin` |
| 404 | Проверить ID и статус публикации; незавершённую заявку читать своим или management маршрутом |
| 409 | Проверить конфликт имён/версии, незавершённую команду или попытку удалить Test с результатами |
| 202 | Сохранить operation ID и дождаться `applied`; не повторять POST вслепую |

После работы удалите локальный cookie файл. Для массовой загрузки сохраняйте operation ID и Test ID каждой карточки; обычные create/result ручки не имеют общего ключа идемпотентности.


## Банковский признак при загрузке новых тестов

Для ADMIN/SUPERUSER существующий `POST /api/benchmark-tests` принимает дополнительную колонку JSON `isBanking: true` или `isBanking: false` рядом с `suiteId`, `name` и остальными полями. Отсутствие колонки при создании означает false. Строки `"true"`/`"false"`, 0/1 и null API отклоняет с 400: преобразуйте колонку таблицы в настоящий JSON boolean. Поле сохраняется в CatalogEntry атомарно с постановкой команды создания. Оно не попадает в specification Benchmark Service и не меняет состав набора.

```bash
# ml-test.json подготовлен выше; добавляем колонку банковской принадлежности.
jq '.isBanking=true' ml-test.json > ml-banking-test.json
curl --fail-with-body -sS -b ml-session.cookies \
  -H "Origin: $API" -H 'Content-Type: application/json' \
  -X POST "$API/api/benchmark-tests" --data-binary @ml-banking-test.json > ml-banking-operation.json
TEST_ID=$(jq -r .aggregateId ml-banking-operation.json)
STATUS_PATH=$(jq -r .statusUrl ml-banking-operation.json)
# Повторяйте GET до status=applied или rejected; повторный POST создаст дубликат.
curl --fail-with-body -sS -b ml-session.cookies "$API$STATUS_PATH" | jq .
# После applied:
curl --fail-with-body -sS -b ml-session.cookies \
  "$API/api/benchmark-tests/management/$TEST_ID"
# В management/public ответе: isBanking=true.
```

Банковский признак уже загруженной записи, в том числе с результатами, меняйте отдельно:

```bash
curl --fail-with-body -sS -b ml-session.cookies \
  -H "Origin: $API" -H 'Content-Type: application/json' \
  -X PATCH "$API/api/catalog/entries/$TEST_ID/classification" \
  --data '{"isBanking":true}'
```

Обычный USER не может назначать этот редакционный признак через `/catalog/submissions`. В PATCH измеряемого Test поле запрещено: используйте endpoint classification. Такой путь исключает частичное изменение классификации, если асинхронное обновление specification позже отклонено.

Текущий локальный JSON seed `scripts/seed-benchmark-catalog.ts` также принимает `BenchmarkTest[].isBanking`. Для новой строки поле передаётся в POST; для существующей меняется через classification только при явно заданной boolean-колонке, после проверки неизменности owner specification. Отсутствующая/null колонка оставляет существующий признак без изменений. Скрипт проверяет итоговый public isBanking и не сравнивает Catalog metadata с owner specification. Он остаётся локальным стартовым загрузчиком исходного набора, а не универсальным XLSX/CSV import API.

`suiteId` по текущему owner-контракту обязателен. Test без собственного реального набора пока можно хранить в существующей группе; банковский признак независимо фильтрует его. Эта доработка не удаляет текущий банковский контейнер, не придумывает группы и не переносит тесты. Поддержка Test вообще без группы требует отдельного согласования изменения доменной модели.

Все поля существующего Test, включая размер, примеры и инструкции, можно исправлять
через частичный `PATCH /api/benchmark-tests/{id}` после появления результатов.
UUID и MetricResult сохраняются; новая версия карточки не требуется. Полная
история изменений пока не реализована. Примеры: [редактирование карточек](metadata-corrections.md).
