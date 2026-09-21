# Проверка гибридного поиска

## Автоматические проверки

```sh
npm install
npm run prisma:generate
npm test -- --runInBand
npm run build
```

`hybrid-search.integration.spec.ts` запускает настоящий PostgreSQL/pgvector
в PGlite без Docker: применяет SQL-миграции и выполняет production-запросы.
Проверяются русская/английская морфология, объединение выдач, актуальность,
размерности, удаления, параметры запроса и стабильный порядок.
OAuth и GigaChat проверяются с подменой HTTP; реальные секреты не нужны.

## Полный локальный сценарий

Нужна PostgreSQL с pgvector и применёнными миграциями. Для автономной проверки:

```dotenv
EMBEDDING_PROVIDER=mock
EMBEDDING_MODEL=mock-hashed-bow-v1
EMBEDDING_DIMENSIONS=1024
EMBEDDING_SOURCE_DIMENSIONS=1024
AGENT_MODE=mock
```

Оставьте `EMBEDDING_SPEC_ID` незаданным. Выполните `npm run search:reindex`,
затем `npm run recommendations:smoke`. Последняя команда создаёт временные
карточки, проверяет путь embedder -> pgvector + full-text -> RRF и удаляет их.

Для проверки реального GigaChat используйте `.env.example` и секреты из
защищённого окружения. Перед запуском поиска обязательно перестройте индекс.
Порядок внедрения описан в [рекомендациях](benchmark-recommendations.md).
