# shikimori-client

GraphQL-клиент для [Shikimori](https://shikimori.one) на Node.js: только чтение, ноль
runtime-зависимостей, ESM.

## Статус

Пройдены стадии 0–5 ([SPEC.md](./SPEC.md) §7): каркас репозитория и toolchain, типизированные
ошибки и наблюдаемость, планировщик лимитов, GraphQL-клиент, helper'ы, авторизация и OAuth,
кодогенерация и встроенные операции. Доступно сейчас:

- `ShikimoriClient` — `request()` / `requestRaw()`, строковые документы, `defineDocument()`
  и `DocumentNode` (для последнего нужен опциональный peer `graphql`), ретраи, таймауты,
  дедлайн вызова, `errorPolicy`, приоритеты;
- helper'ы — пагинация `paginate()`, батч-загрузка `byIds()`, скаляры-списки
  ([docs/helpers.md](./docs/helpers.md));
- встроенные операции — 11 типизированных документов и функции-обёртки
  ([docs/operations.md](./docs/operations.md));
- типы схемы и снимок SDL — `SHIKIMORI_SCALARS` и полные типы
  ([docs/schema.md](./docs/schema.md));
- авторизация — OAuth 2.0 с PKCE: `ShikimoriOAuth`, `ShikimoriAuth`, `TokenStore`
  ([docs/oauth.md](./docs/oauth.md)); без OAuth — `AuthProvider` / `StaticAuthProvider`;
- `ShikimoriScheduler` — лимиты частоты запросов ([docs/rate-limiting.md](./docs/rate-limiting.md));
- типизированные ошибки и события ([docs/errors.md](./docs/errors.md),
  [docs/client.md](./docs/client.md)).

Ещё нет: `CHANGELOG.md` (появится при первом `pnpm version`). Готово, но не активно до
настройки владельцем: еженедельная живая проверка снимка схемы
(`.github/workflows/schema-check.yml` — нужна переменная `SHIKIMORI_USER_AGENT`) и
черновик релизного воркфлоу (`.github/workflows/release.yml` — нужны trusted publishing
на npm и снятие `private`). Публикация в npm ещё не настроена: пакет `private: true`,
потребление — по git или тарболлу; процесс первого релиза —
[docs/release.md](./docs/release.md). CI-матрица ubuntu/windows × Node 24/26 настроена.

## Подключение авторизации

```ts
import { ShikimoriClient } from 'shikimori-client';
import { MemoryTokenStore, ShikimoriAuth } from 'shikimori-client/oauth';

const client = new ShikimoriClient({ userAgent: 'my-app/1.0' });

const auth = new ShikimoriAuth({
  oauth: client.oauth,
  credentials: { clientId: '<client id>' }, // + clientSecret — конфиденциальный клиент
  tokenStore: new MemoryTokenStore(), // или своя реализация TokenStore (диск)
});
client.auth = auth;

// Авторизация: URL для браузера; после редиректа — код из колбэка
const pending = auth.beginAuthorization({
  redirectUri: 'http://127.0.0.1:8500/login/',
  scopes: ['user_rates', 'comments'],
});
const tokens = await auth.completeAuthorization(pending, { callbackUrl: '<колбэк>' });

// Запрос от имени пользователя
await client.request('{ currentUser { id } }', {}, { auth: 'required' });

await client.close();
```

Поток авторизации, PKCE, refresh и безопасность — [docs/oauth.md](./docs/oauth.md).

## Минимальный пример

```ts
import { defineDocument, ShikimoriClient } from 'shikimori-client';

const client = new ShikimoriClient({
  userAgent: 'my-app/1.0', // обязателен; маскировка под браузер запрещена правилами API
});

const animesDoc = defineDocument<{ animes: { id: string; name: string }[] }, { ids: string }>(
  'query Animes($ids: String!) { animes(ids: $ids) { id name } }',
);

const data = await client.request(animesDoc, { ids: '5114' });
// data.animes[0]?.name → 'Fullmetal Alchemist: Brotherhood'

await client.close();
```

Полный справочник — [docs/client.md](./docs/client.md).

## Встроенные операции

Подпуть `shikimori-client/operations` даёт 11 типизированных документов (`XxxDocument`,
`XxxQuery`, `XxxQueryVariables`) и функции-обёртки над `request()` / `paginate()` /
`byIds()`; приватные операции сами требуют токен, пагинация фиксирована по `order = id`,
«тяжёлые» детали режутся по 10 id ([docs/operations.md](./docs/operations.md)):

```ts
import { animesOrderedById, currentUser } from 'shikimori-client/operations';

// Приватная операция: без токена — ShikimoriAuthError до любого запроса
const me = await currentUser(client);
me.currentUser?.nickname;

// Страницы каталога по возрастанию id: order зафиксирован, страницы по 50
for await (const page of animesOrderedById(client, { status: 'ongoing' })) {
  page[0]?.name;
}
```

## Свои документы с кодогенерацией

Схема и карта скаляров публикуются с пакетом: файл SDL —
`shikimori-client/shikimori.schema.graphql` (физически
`node_modules/shikimori-client/schema/shikimori.schema.graphql`), карта `SHIKIMORI_SCALARS`
и полные типы схемы — подпуть `shikimori-client/schema`. Кодогенерация в проекте
потребителя даёт `TypedDocumentString`, который `request()` / `paginate()` / `byIds()`
принимают структурно — конфиг и зависимости потребителя:
[docs/codegen.md](./docs/codegen.md); обновление снимка —
[docs/schema-updates.md](./docs/schema-updates.md); слои тестов и правила времени —
[docs/testing.md](./docs/testing.md).

## Требования

- Node.js >= 24
- pnpm 12. Corepack не входит в дистрибутив Node >= 25, установите pnpm напрямую:

  ```sh
  npm install -g pnpm@12.11.2
  ```

## Разработка

```sh
pnpm install        # зависимости (lockfile обязателен)
pnpm verify         # полный гейт: lint, format, typecheck, test, build, codegen:check, knip, pack:check, pack-smoke
```

Отдельные команды — в `scripts` секции [package.json](./package.json). Правила
репозитория для людей и агентов — [AGENTS.md](./AGENTS.md); как вносить изменения —
[CONTRIBUTING.md](./CONTRIBUTING.md); безопасность и отчёты об уязвимостях —
[SECURITY.md](./SECURITY.md); релиз — [docs/release.md](./docs/release.md).
