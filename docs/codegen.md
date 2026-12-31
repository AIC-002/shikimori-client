# Кодогенерация

Две части: кодогенерация в репозитории библиотеки (`pnpm codegen` / `pnpm codegen:check`)
и кодогенерация в проекте потребителя на схеме и карте скаляров из пакета. Написан по коду
`codegen.ts`, `scripts/codegen.mjs`, `scripts/post-codegen.mjs`, `scripts/pack-smoke.mjs`;
поведение сверено с `test/unit/codegen.test.ts` (P5), `test/unit/schema.test.ts` (S1) и
сценарием `consumer-codegen` в `pack-smoke` (T4). Решения — D-0028.

## В репозитории

### Конфиг

`codegen.ts` (типизируется как `CodegenConfig`; `export default` — требование загрузчика
CLI, jiti: исключение из правила «только именованные экспорты»):

```ts
const config: CodegenConfig = {
  schema: 'schema/shikimori.schema.graphql', // снимок, не живой эндпоинт
  documents: 'src/operations/*.graphql',
  config: {
    scalars: SHIKIMORI_SCALARS, // та же карта, что в ./schema (S1 — по идентичности)
    documentMode: 'string', // документы — TypedDocumentString без AST в runtime
    useTypeImports: true,
    strictScalars: true, // непокрытый скаляр валит генерацию вместо unknown
  },
  generates: {
    'src/generated/': {
      preset: 'client',
      presetConfig: { gqlTagName: 'graphql', fragmentMasking: false },
    },
    'src/generated/schema-types.ts': {
      plugins: ['typescript'],
      config: { enumsAsTypes: true, skipTypename: true },
    },
  },
};
```

`scalars`, `documentMode`, `useTypeImports`, `strictScalars` стоят на уровне plugin config
(`config`): в `presetConfig` такие опции молча игнорируются. Источник схемы — только снимок
`schema/shikimori.schema.graphql`.

### pnpm codegen

`node scripts/codegen.mjs` — драйвер: программный `generate(context, false)` (в память), та
же пост-обработка, что и при проверке, затем запись. Перезаписывает только изменившиеся
файлы; лишние файлы удаляет только внутри `src/generated/`, после любого удаления вычищает
опустевшие каталоги. Сообщение: `codegen: N file(s) written to src/generated`.

### pnpm codegen:check

`node scripts/codegen.mjs --check` — повторная генерация в память, ничего не пишет,
побайтовое сравнение с `src/generated/**`. Встроенный `--check` CLI непригоден: после
пост-обработки он всегда считает удалённый `gql.ts` устаревшим; сравнение через git не
работает без истории и не сравнивает содержимое. Коды выхода:

| Код | Значение                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0` | деревья совпали                                                                                                                                    |
| `1` | есть отличия — список `missing:` (ожидается, отсутствует), `stale:` (лишний), `modified:` (отличается содержимое) и подсказка `run "pnpm codegen"` |
| `2` | ошибка генерации (со стеком; ничего не записано)                                                                                                   |

CI гоняет `codegen:check` в матрице ubuntu/windows × Node 24/26 после `build` (§4.9).

### Пост-обработка

`scripts/post-codegen.mjs` — чистый модуль, который импортирует драйвер (а не цепочка
после CLI): режимы записи и проверки считают одно и то же ожидаемое дерево, сырой `gql.ts`
на диск не попадает. Шаги:

1. `fixRelativeImports` — в относительных импортах без расширения ставит `.js` (в
   `from './x'` и `import('./x')`); спецификаторы уже с расширением не трогаются, поэтому
   проход идемпотентен, а `.ts`-импорт декорации из шага 2 не ломается;
2. `localizeDecorationImport` — импорт `DocumentTypeDecoration` из
   `@graphql-typed-document-node/core` заменяется на локальный тип из
   `../graphql/typed-document.ts`: публикуемые `.d.ts` не ссылаются на внешние пакеты.
   Любая другая ссылка на `@graphql-typed-document-node` — ошибка;
3. `gql.ts` выбрасывается (overloads для `graphql()` в TS не нужны — документы лежат в
   `.graphql`), `index.ts` заменяется на единственную строку
   `export * from './graphql.js';` — единственный санкционированный `.js`-спецификатор
   (исключение из D-0006), в runtime его никто не грузит: рукописный код импортирует
   `../generated/graphql.ts` напрямую.

После обработки драйвер останавливается с ошибкой (код 2, ничего не написано), если:

- остался bare-спецификатор (`import … from 'zod'`) — в коммит не должны попадать ссылки
  на внешние пакеты;
- в JSDoc сгенерированного файла в начале строки стоит директива `@ts-*` / `@eslint-*` —
  описания из SDL попадают в JSDoc вывода как есть, и враждебная схема подавила бы
  проверку типов потребителя или сломала сборку. Экранирование `*/` внутри комментариев —
  поведение самой кодогенерации; регрессионный тест гоняет фикстуру
  `test/fixtures/hostile-schema.graphql` (`*/`, `${…}`, `` ` ``, `<script>`), чтобы
  обновление зависимости не регрессировало незамеченным.

### Состав и ограничения

- `src/generated/**` коммитится; правится только генератором — ручные правки перезатрутся
  следующим `pnpm codegen` и уйдут из `codegen:check` с кодом 1 (`modified:`);
- каталог исключён из ESLint (`eslint.config.js`), Prettier (`.prettierignore`) и порогов
  покрытия (`scripts/check-coverage.mjs`); knip через встроенный плагин codegen считает
  файлы точками входа;
- вывод детерминирован: только LF, без путей и времени — повторные прогоны на одной и той
  же схеме дают побайтово одинаковое дерево.

## У потребителя

### Конфиг

Схема и карта скаляров берутся из установленного пакета; настройки — те же, что в
библиотечном конфиге (§4.8). Пример — сценарий `consumer-codegen` из
`scripts/pack-smoke.mjs`, он компилируется и выполняется против тарболла:

```ts
import type { CodegenConfig } from '@graphql-codegen/cli';
import { SHIKIMORI_SCALARS } from 'shikimori-client/schema';

const config: CodegenConfig = {
  schema: 'node_modules/shikimori-client/schema/shikimori.schema.graphql',
  documents: 'operations/*.graphql',
  config: {
    scalars: SHIKIMORI_SCALARS,
    documentMode: 'string',
    useTypeImports: true,
    strictScalars: true,
  },
  generates: {
    'src/generated/': {
      preset: 'client',
      presetConfig: { gqlTagName: 'graphql', fragmentMasking: false },
    },
  },
};
export default config;
```

Физический путь — `node_modules/shikimori-client/schema/shikimori.schema.graphql` (файл
лежит в каталоге `schema/` по карте `exports`; путь с файлом в корне пакета не существует).
Независимо от раскладки пакетного менеджера файл резолвится через карту `exports`:

```ts
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sdlPath: string = require.resolve('shikimori-client/shikimori.schema.graphql');
```

### Зависимости потребителя

Пресеты `@graphql-codegen` резолвятся от каталога проекта (cwd), а не от схемы, поэтому
`@graphql-codegen/cli` и `@graphql-codegen/client-preset` ставятся прямыми dev-зависимостями
потребителя; `graphql` нужен на этапе генерации. Сам пакет `shikimori-client` остаётся без
runtime-зависимостей — кодогенерация при его установке не запускается.

### Результат

Вывод — `TypedDocumentString<TResult, TVariables>` (наследник `String` с `__apiType`):
потребитель импортирует его из своего `src/generated/graphql.js` и передаёт в `request()` /
`paginate()` / `byIds()` — все три принимают документ структурно (по `__apiType` и
`toString()`, без зависимости от пакета кодогенерации; см. [client.md](./client.md),
«Документы»). Пример `main.ts` из `pack-smoke`:

```ts
import { ShikimoriClient } from 'shikimori-client';
import { MyAnimesDocument } from './src/generated/graphql.js';
import type { MyAnimesQuery, MyAnimesQueryVariables } from './src/generated/graphql.js';

export const client = new ShikimoriClient({ userAgent: 'my-app/1.0' });
export const result: Promise<MyAnimesQuery> = client.request(MyAnimesDocument, {
  ids: '5114',
});
export const variables: MyAnimesQueryVariables = { ids: '5114' };
```

Пост-обработка библиотеки потребителя не касается — она часть библиотечного пайплайна
публикации. Встроенные операции уже сгенерированы и типизированы —
[operations.md](./operations.md); кодогенерация потребителя нужна для своих документов
(например, по `contests`, которых во встроенном минимуме нет).
