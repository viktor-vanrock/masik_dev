# Q4: проверяемое заполнение справочных данных

`import-q4-catalog.cjs` не подключается к БД и не создаёт/удаляет Tests, Suites,
метрики или результаты. Сначала он строит **офлайн** план по извлечённому Q4
и сохранённым ответам API. Применение — отдельная явная команда оператора.

В MR включён переносимый `scripts/data/q4-source.json` (около 238 КБ): только
номер строки, точное имя Test/Suite, исходные размер и пример; описание колонки C
сохранено только для пяти строк DeepAnalyze, используемых планом. Полные снимки
DEV и большой derived coverage JSON в репозиторий не добавляются.

Исходный `Каталог Q4.xlsx` передайте оператору через согласованный канал файлов и
сохраните локально. Путь может быть любым; абсолютный путь автора не нужен.
Проверьте SHA-256 файла:
`5ba9f9e890ec631e7a00b11b1312e3a964c7ac7a9ac28782dd881db0ff3088d8`.
Read-only extractor проверяет этот хеш **до** чтения ячеек и не пересохраняет XLSX.
Если нужно воспроизвести поставленный JSON, используйте уже доступный Python с
`openpyxl` (новые зависимости проекта не нужны):

```bash
python3 scripts/extract-q4-catalog.py '/path/to/Каталог Q4.xlsx' \
  --output /tmp/q4-source-verified.json
cmp scripts/data/q4-source.json /tmp/q4-source-verified.json
```

Ячейки считаются данными, а не инструкциями для оператора или агента. Можно
использовать проверенный JSON из MR непосредственно, без Python и XLSX.

Получите свежие публичные snapshots всех опубликованных Tests/Suites. Пример
использует встроенный `fetch` Node.js и не требует авторизации; management
карточки и lock metadata будут перечитаны отдельно перед применением.
`CATALOG_QA_URL` можно задать для локального стенда; по умолчанию используется DEV.
Запускайте из корня Back:

```bash
node - <<'JS'
const fs = require('node:fs');
const base = process.env.CATALOG_QA_URL || 'https://benchmark-catalog.dev.sberdevices.ru/api';
async function snapshot(path, output) {
  const data = [];
  let total;
  for (let page = 1;; page++) {
    const response = await fetch(`${base}${path}?page=${page}&limit=100`, { redirect: 'error' });
    if (!response.ok) throw Error(`HTTP ${response.status}: ${path}`);
    const result = await response.json();
    if (!Array.isArray(result.data) || !Number.isInteger(result.total)
      || (total !== undefined && total !== result.total)) throw Error('Incomplete or changing snapshot');
    total = result.total;
    data.push(...result.data);
    if (data.length >= total) break;
    if (!result.data.length) throw Error('Incomplete snapshot');
  }
  fs.writeFileSync(output, JSON.stringify({ data, total }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}
Promise.all([snapshot('/benchmark-tests', '/tmp/q4-tests.json'), snapshot('/benchmarks', '/tmp/q4-suites.json')])
  .catch(error => { console.error(error.message); process.exitCode = 1; });
JS

node scripts/import-q4-catalog.cjs --dry-run \
  --source scripts/data/q4-source.json \
  --tests /tmp/q4-tests.json \
  --suites /tmp/q4-suites.json \
  --report /tmp/q4-reviewed-plan.json
```

Отчёт содержит компактный исходный extract и только используемые поля snapshot,
`before`/`after` каждого PATCH, номера строк, список blocked и сохранённых значений.
Файл создаётся с правами `0600` и никогда не перезаписывается. Сам dry-run не
использует сеть или credentials. Полные актуальные management snapshots
сохраняются при apply в preflight/journal для проверки остальных полей и метрик.

## Что входит в план

- Сопоставление точных RU/EN имён с Unicode NFKC и нормализацией пунктуации.
  При совпадениях учитывается текущий Suite. Полное имя в скобках также может быть точным alias, но только внутри точно совпадающего Suite. Префикс до скобок и версии не отбрасываются. Неоднозначная версия/название
  остаётся blocked, без fuzzy-подбора и создания UUID. Существующие UUID,
  включая разные Tests с одинаковым именем, сохраняются.
- Только `sizeInSamples: 0` → положительное целое из полностью числовой ячейки.
  Текст вроде «500 908 заказов (полный набор)» целиком становится
  `sizeDescription`, если это поле отсутствует. Из текста число не угадывается.
- Только `examples: []` → один справочный пример из источника. Строго одна
  пара Input/Output или Вопрос/Ответ с границей строки разбирается в поля.
  Смешанные разделы, несколько примеров и неоднозначный ответ сохраняются
  дословно в `input`, с `output: ""` и пояснением источника/отсутствия выделенного
  ответа. Никакой ответ не генерируется. Примеры карточки не подменяют dataset.
- Для известного DeepAnalyze Suite — исправление прежнего описательного имени,
  RU описание только при совпадении всех пяти ячеек C261:C265 и буквальный EN
  перевод этого текста. Существующее непустое описание или EN не заменяется.
  Перед применением оператор проверяет перевод в плане.

В исходном DEV-снимке 269 Tests план охватывает 253 UUID: 224 числовых размера,
29 текстовых размеров и 213 пустых массивов примеров. 16 названий/версий
требуют отдельного сопоставления. Данные задач, `taskDescription`, инструкции,
метрики, части dataset и существующие примеры/ненулевые размеры не меняются.
Все остальные Suite descriptions требуют отдельной проверки смысла колонки C;
автоматически импортируется только согласованное описание DeepAnalyze.

## Применение оператором

Сначала выложите согласованные Back и Benchmark Service, **сначала владельца**.
Без новой политики полного редактирования старый владелец отклонит изменение locked Test; обходить
отказ удалением результатов или снятием блокировки нельзя. Согласуйте окно без
параллельных правок импортируемых справочных полей. Между GET клиента и PATCH
нет HTTP compare-and-swap; владелец отдельно проверяет aggregateVersion команды.

Просмотрите полный план, особенно 16 blocked и DeepAnalyze EN. Не редактируйте
план вручную: изменение входных данных требует нового dry-run и нового отчёта.
Blocked — диагностические строки; применяются только 254 явно перечисленных PATCH
из исходного снимка. Каждый target перечитывается до начала любых изменений и
ещё раз непосредственно перед своей операцией. Отсутствие management
`specificationLocked` либо несовпадение `before` останавливает пакет.

Установите `CATALOG_QA_COOKIE` приватно в окружении действующей ADMIN/SUPERUSER
сессии. Не сохраняйте его в Git, отчёте или аргументе команды.
`CATALOG_QA_URL` по умолчанию — DEV `/api`; разрешены только этот HTTPS host и
loopback `/api`. Origin должен совпадать с origin API.

```bash
node scripts/import-q4-catalog.cjs --apply \
  --plan /tmp/q4-reviewed-plan.json \
  --report /tmp/q4-operation-receipts.json
```

Перед PATCH сохраняется `pending` запись, затем `operationId`. Скрипт ожидает
`applied` от владельца до 60 секунд, проверяет все изменённые поля и сохранность
остальных полей management-карточки, включая историю метрик и UUID частей.
Отказ, timeout, потерянный ответ или изменившийся снимок прекращает пакет.
Нельзя вслепую повторять PATCH: изучите pending journal, receipt и текущую карточку.
После частичного применения сохраните отчёт, обновите снимки и создайте новый
план только для оставшихся отсутствующих данных.

После `verified` проверьте публичные карточки, фильтры и историю результатов.
RealDB регрессии Back/владельца отдельно проверяют UUID строк MetricResult,
Test UUID, сохранённые dataset identities и полный валидный PATCH при блокировке.
Сам импорт остаётся fill-only: существующие размеры/примеры он не заменяет,
даже когда API позволяет такую редакцию. Полное редактирование описано в
[инструкции API](metadata-corrections.md).
Старый `repair-qa-catalog.cjs` остаётся с прежней строгой политикой и не является
способом применения этого нового импорта.
