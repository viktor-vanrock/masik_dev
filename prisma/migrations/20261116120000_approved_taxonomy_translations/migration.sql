-- Approved taxonomy labels; preserve dictionary UUIDs and all Test/MetricResult links.
-- Keep both identities when another row owns the Russian target name; inspect collisions using docs/api-guide.md.
-- Match the same English identity as the UNIQUE index; whitespace-distinct custom rows remain unchanged.
BEGIN;

UPDATE "taxonomy_macro_groups" AS dictionary
SET "name" = approved.ru, "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('Agentic & Tool-Mediated Reasoning', 'Агентное рассуждение и работа с инструментами'),
  ('Memory, Extended Context & Long-Horizon Understanding', 'Память, расширенный контекст и понимание на длинном горизонте'),
  ('Multimodal & Extended Modalities', 'Мультимодальность и расширенные модальности'),
  ('Operational & Production Readiness', 'Эксплуатационная готовность'),
  ('Soft Intelligence (Trustworthiness & Responsible AI)', 'Надёжность и ответственный ИИ'),
  ('Text Foundational Capabilities', 'Базовые текстовые способности')
) AS approved(en, ru)
WHERE lower(dictionary."name_en") = lower(approved.en)
  AND dictionary."name" IS DISTINCT FROM approved.ru
  AND NOT EXISTS (
    SELECT 1 FROM "taxonomy_macro_groups" conflict
    WHERE conflict."id" <> dictionary."id" AND lower(conflict."name") = lower(approved.ru)
  );

UPDATE "taxonomy_sub_groups" AS dictionary
SET "name" = approved.ru, "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('Adaptability & robustness', 'Адаптивность и устойчивость'),
  ('Audio & Speech processing', 'Обработка аудио и речи'),
  ('Code Generation & Technical Skills', 'Генерация кода и технические навыки'),
  ('Conversational tool use', 'Работа с инструментами в диалоге'),
  ('Creativity / open end generation', 'Креативность и генерация ответов на открытые запросы'),
  ('Document-level reasoning', 'Рассуждение на уровне документа'),
  ('Domain-specific expertise', 'Предметная экспертиза'),
  ('Embodied reasoning', 'Рассуждение о действиях в физической среде'),
  ('Empathic AI / Human Centric', 'Эмпатия и ориентация на человека'),
  ('Fairness & Bias Mitigation', 'Справедливость и снижение предвзятости'),
  ('Generation across modalities', 'Генерация в разных модальностях'),
  ('GUI & Computer use', 'Работа с графическими интерфейсами и компьютером'),
  ('Human preference', 'Предпочтения людей'),
  ('Integration & Compatibility', 'Интеграция и совместимость'),
  ('Knowledge & Comprehension', 'Знания и понимание'),
  ('Long-context retrieval', 'Поиск информации в длинном контексте'),
  ('Multi-step task execution', 'Выполнение многошаговых задач'),
  ('Multilinguality & Cross-lingual Transfer', 'Многоязычность и межъязыковой перенос'),
  ('Performance & Efficiency', 'Производительность и эффективность'),
  ('Privacy, Security & Alignment', 'Конфиденциальность, защищённость и согласованность с человеческими намерениями и ценностями'),
  ('Reasoning & Problem-Solving', 'Рассуждение и решение задач'),
  ('Retrieval-Augmented Generation (RAG) capabilities', 'Генерация с дополнением из поиска (RAG)'),
  ('Safety & Robustness', 'Безопасность и устойчивость'),
  ('Self-reflection', 'Саморефлексия'),
  ('State tracking', 'Отслеживание состояния'),
  ('Summarization at scale', 'Обобщение больших объёмов информации'),
  ('Tool calling correctness', 'Корректность вызова инструментов'),
  ('Tool discovery & selection', 'Поиск и выбор инструментов'),
  ('Video understanding', 'Понимание видео'),
  ('Vision-language', 'Работа с изображениями и текстом')
) AS approved(en, ru)
WHERE lower(dictionary."name_en") = lower(approved.en)
  AND dictionary."name" IS DISTINCT FROM approved.ru
  AND NOT EXISTS (
    SELECT 1 FROM "taxonomy_sub_groups" conflict
    WHERE conflict."id" <> dictionary."id"
      AND conflict."macro_group_id" = dictionary."macro_group_id"
      AND lower(conflict."name") = lower(approved.ru)
  );

UPDATE "taxonomy_ability_taxons" AS dictionary
SET "name" = approved.ru, "updated_at" = CURRENT_TIMESTAMP
FROM (VALUES
  ('3D & spatial sensing', 'Трёхмерное и пространственное восприятие'),
  ('3D & XR generation', 'Генерация 3D-объектов и сцен расширенной реальности (XR)'),
  ('Accessibility adaptation', 'Адаптация для обеспечения доступности'),
  ('Adversarial safety', 'Устойчивость к состязательным воздействиям'),
  ('Affective/cultural perception', 'Понимание эмоциональных и культурных сигналов'),
  ('Agentic execution', 'Выполнение задач агентом'),
  ('API compliance', 'Соответствие спецификации API'),
  ('Audio generation & editing', 'Генерация и редактирование аудио'),
  ('Behavior modeling', 'Моделирование поведения'),
  ('Benchmark coverage', 'Покрытие бенчмарками'),
  ('Code completion', 'Дополнение кода'),
  ('Code diagnostics', 'Диагностика ошибок в коде'),
  ('Code documentation', 'Документирование кода'),
  ('Code editing', 'Редактирование кода'),
  ('Code quality', 'Качество кода'),
  ('Code review', 'Ревью кода'),
  ('Code security/ops', 'Безопасность кода и технические операции'),
  ('Code synthesis', 'Написание кода'),
  ('Code testing', 'Тестирование кода'),
  ('Code understanding', 'Понимание кода'),
  ('Commonsense', 'Здравый смысл'),
  ('Conflict resolution', 'Разрешение конфликтов'),
  ('Constraint tracking', 'Отслеживание ограничений'),
  ('Conversational generation', 'Генерация ответов в диалоге'),
  ('Data analysis', 'Анализ данных'),
  ('Databases', 'Базы данных'),
  ('Decision support', 'Поддержка принятия решений'),
  ('Deployment', 'Развёртывание'),
  ('Diagnostics', 'Диагностика сбоев модели'),
  ('Dialogue state', 'Состояние диалога'),
  ('Dialogue/persona', 'Диалог и ролевой образ'),
  ('Document processing', 'Обработка документов'),
  ('Education', 'Образование'),
  ('Efficiency', 'Эффективность'),
  ('Embodied reasoning', 'Рассуждение о действиях в физической среде'),
  ('Embodied/UI commands', 'Выполнение команд в интерфейсах и интерактивных средах'),
  ('Ethics/alignment', 'Этика и согласованность с человеческими намерениями и ценностями'),
  ('Evaluation', 'Оценивание'),
  ('Evidence grounding', 'Опора на источники и доказательства'),
  ('Explainability', 'Объяснимость'),
  ('Factual knowledge', 'Знание фактов'),
  ('Fairness', 'Справедливость'),
  ('Finance', 'Финансы'),
  ('Format & schema compliance', 'Соблюдение формата и схемы'),
  ('Framework support', 'Поддержка фреймворков'),
  ('Graph data', 'Графовые данные'),
  ('Grounding', 'Привязка к данным и контексту'),
  ('High-risk safety', 'Безопасность в ситуациях повышенного риска'),
  ('Human preference evaluation', 'Оценка по предпочтениям людей'),
  ('Image generation & editing', 'Генерация и редактирование изображений'),
  ('Inclusivity', 'Инклюзивность'),
  ('Information extraction', 'Извлечение информации'),
  ('Interoperability', 'Совместимость систем'),
  ('Latency', 'Задержка'),
  ('Legal', 'Право'),
  ('Lexical semantics', 'Лексическая семантика'),
  ('Linguistic quality', 'Языковое качество'),
  ('Logical inference', 'Логический вывод'),
  ('Long context', 'Длинный контекст'),
  ('Mathematical reasoning', 'Математическое рассуждение'),
  ('Medicine', 'Медицина'),
  ('Multi-agent coordination', 'Координация нескольких агентов'),
  ('Multilingual text', 'Многоязычный текст'),
  ('Multimedia perception', 'Восприятие мультимедиа'),
  ('Multimodal instructions', 'Мультимодальные инструкции'),
  ('Music understanding', 'Понимание музыки'),
  ('NLU', 'Понимание естественного языка (NLU)'),
  ('Open-ended generation', 'Генерация ответов на открытые запросы'),
  ('Original generation', 'Создание оригинальных текстов'),
  ('Pedagogical adaptation', 'Педагогическая адаптация'),
  ('Planning', 'Планирование'),
  ('Preference learning', 'Выявление предпочтений'),
  ('Privacy', 'Конфиденциальность'),
  ('Public sector & policy', 'Государственный сектор и публичная политика'),
  ('Reading comprehension', 'Понимание прочитанного'),
  ('Reasoning depth', 'Глубина рассуждения'),
  ('Recognition', 'Распознавание'),
  ('Reliability & calibration', 'Надёжность и калибровка уверенности'),
  ('Retrieval', 'Поиск информации'),
  ('Safe agentic execution', 'Безопасное выполнение действий агентом'),
  ('Scalability', 'Масштабируемость'),
  ('Scientific literature', 'Научная литература'),
  ('Security', 'Информационная безопасность'),
  ('Software engineering workflows', 'Рабочие процессы разработки ПО'),
  ('Spatial understanding', 'Пространственное понимание'),
  ('Spatial/geographic data', 'Пространственные и географические данные'),
  ('Speech synthesis', 'Синтез речи'),
  ('Speech understanding', 'Понимание речи'),
  ('Statistical reasoning', 'Статистическое рассуждение'),
  ('STEM domains', 'Естественно-научные, технические и математические дисциплины (STEM)'),
  ('Structured formats', 'Структурированные форматы'),
  ('Structured text output', 'Структурированный текстовый вывод'),
  ('Tables and spreadsheets', 'Таблицы и электронные таблицы'),
  ('Temporal understanding', 'Понимание времени и хронологии'),
  ('Text transformation', 'Преобразование текста'),
  ('Throughput', 'Пропускная способность'),
  ('Time series', 'Временны́е ряды'),
  ('Tool use', 'Работа с инструментами'),
  ('Toxicity', 'Токсичность'),
  ('UI and screen understanding', 'Понимание интерфейсов и содержимого экрана'),
  ('Video generation & editing', 'Генерация и редактирование видео'),
  ('Visual data', 'Визуальные данные'),
  ('Visual temporal understanding', 'Понимание последовательности событий в видео'),
  ('Visual/formal reasoning', 'Визуальное и формальное рассуждение'),
  ('VQA', 'Ответы на вопросы по визуальным данным (VQA)'),
  ('Workflow execution', 'Выполнение рабочих процессов')
) AS approved(en, ru)
WHERE lower(dictionary."name_en") = lower(approved.en)
  AND dictionary."name" IS DISTINCT FROM approved.ru
  AND NOT EXISTS (
    SELECT 1 FROM "taxonomy_ability_taxons" conflict
    WHERE conflict."id" <> dictionary."id" AND lower(conflict."name") = lower(approved.ru)
  );

COMMIT;
