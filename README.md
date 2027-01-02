# shikimori-client

GraphQL-клиент для [Shikimori](https://shikimori.one) на Node.js. Берёт на себя то, что
каждый раз приходится решать при прямых запросах к API: лимиты частоты и паузу при 429,
повторные попытки после сбоев, таймауты, типизированные ошибки и типизированные документы.
Только чтение, ESM, ноль runtime-зависимостей.

Shikimori ограничивает частоту по IP — до 5 запросов в секунду и до 90 в минуту — и при
429 советует паузу на срок из заголовка `Retry-After`, а без заголовка — наращивание
интервалов. Клиент делает это сам: каждый запрос проходит через планировщик со скользящими
окнами, и один 429 ставит паузу всем запросам сразу.

## Возможности

- Планировщик лимитов: скользящие окна на 5/с и 90/мин, приоритеты запросов, пауза при 429
  ([docs/rate-limiting.md](./docs/rate-limiting.md));
- ретраи с backoff, таймаут на попытку и дедлайн на весь вызов
  ([docs/client.md](./docs/client.md));
- типизированные ошибки с фиксированными `code` и `retryable`: ошибки распознаются классом,
  не текстом ([docs/errors.md](./docs/errors.md));
- типизированные документы: `defineDocument()` для строк, `DocumentNode` (нужен опциональный
  peer `graphql`), документы из вашей кодогенерации ([docs/codegen.md](./docs/codegen.md));
- пагинация `paginate()` и батч-загрузка по id `byIds()`
  ([docs/helpers.md](./docs/helpers.md));
- 12 встроенных операций с типами и функциями-обёртками
  ([docs/operations.md](./docs/operations.md));
- снапшоты: экспорт каталога аниме в папку в проекциях `card`, `details` и `characters`
  (роли персонажей без описаний) — один файл на тайтл (`<id>.shiki`) и манифест с
  контрольными суммами, выгрузка состава франшизы одним файлом (`franchise-<slug>.shiki`),
  идемпотентные повторные прогоны, архив папки в детерминированный `.tar.gz`
  ([docs/snapshots.md](./docs/snapshots.md));
- OAuth 2.0 с PKCE: обмен кода, обновление и отзыв токена
  ([docs/oauth.md](./docs/oauth.md));
- снимок SDL и полные типы схемы публикуются с пакетом
  ([docs/schema.md](./docs/schema.md)).

## Установка

В npm пакет не публикуется и опубликован не будет: `private: true` в `package.json`
остаётся постоянно как страж от случайного `npm publish`. Артефакт релиза — тарболл
`shikimori-client-<версия>.tgz`, канал дистрибуции — GitHub Release. Установка по URL
ассета релиза:

```sh
npm install https://github.com/AIC-002/shikimori-client/releases/download/v<версия>/shikimori-client-<версия>.tgz
# или pnpm add https://github.com/AIC-002/shikimori-client/releases/download/v<версия>/shikimori-client-<версия>.tgz
```

Адреса конкретных версий — на странице
[Releases](https://github.com/AIC-002/shikimori-client/releases). Обновление — замена
URL на новую версию: диапазонов semver и `npm outdated` при такой установке нет.

Перед установкой целостность тарболла можно сверить: скачайте ассеты релиза (тарболл и
`SHA256SUMS`) и проверьте их.

```sh
sha256sum -c SHA256SUMS
gh attestation verify shikimori-client-<версия>.tgz -R AIC-002/shikimori-client
```

Из git подключать пакет нельзя: скрипта `prepare` в `package.json` нет, `dist/` при
установке из git не соберётся и пакет не заработает. Для разработки пакет собирается
из клона — тарболл ставится так же, по пути файла:

```sh
# в клоне этого репозитория
pnpm install
pnpm build
pnpm pack # в корне появится shikimori-client-<версия>.tgz

# в вашем проекте
npm install ./shikimori-client-<версия>.tgz
```

Требования: Node.js >= 24. Пакет ESM-only; из CommonJS-проекта подключается через `require()`
— Node 24 умеет загружать ESM-модули так. Пакет `graphql` (`^16 || ^17`) — опциональный
peer: нужен только для документов `DocumentNode` и для `parse` в вашем коде, строковые
документы работают без него.

## Быстрый старт

Публичные данные каталога читает анонимный клиент, без токена:

```ts
import { defineDocument, ShikimoriClient } from 'shikimori-client';

const client = new ShikimoriClient({
  userAgent: 'my-app/1.0', // обязателен; маскировка под браузер запрещена правилами API
});

const animesDoc = defineDocument<{ animes: { id: string; name: string }[] }, { ids: string }>(
  'query Animes($ids: String!) { animes(ids: $ids) { id name } }',
);

const data = await client.request(animesDoc, { ids: '5114' });
console.log(data.animes[0]?.name); // 'Fullmetal Alchemist: Brotherhood'

await client.close();
```

`userAgent` обязателен: правила API требуют осмысленного имени приложения. Значение с
префиксом `Mozilla/` не отклоняется, но даёт предупреждение в лог; ответ 403 чаще всего
означает, что `userAgent` отклонён.

`defineDocument()` типизирует документ и результат. Без него строковый документ тоже
работает, но результат приходит как `Record<string, unknown>`. Соответствие строки типам
библиотека не проверяет — это утверждение, а не валидация.

## Авторизация

Публичный каталог читается без токена. Для приватных данных — профиль текущего пользователя,
его оценки — нужен OAuth 2.0. Классы авторизации вынесены в подпуть `shikimori-client/oauth`,
чтобы основной вход оставался без кода авторизации.

```ts
import { ShikimoriClient } from 'shikimori-client';
import { MemoryTokenStore, ShikimoriAuth } from 'shikimori-client/oauth';

const client = new ShikimoriClient({ userAgent: 'my-app/1.0' });

const auth = new ShikimoriAuth({
  oauth: client.oauth, // OAuth-клиент, привязанный к клиенту: общий планировщик и лимиты
  credentials: { clientId: '<client id>' }, // id вашего приложения Shikimori
  // + clientSecret — для конфиденциального клиента
  tokenStore: new MemoryTokenStore(), // или своя реализация TokenStore (диск, БД)
});
client.auth = auth;

// Шаг 1: синхронно, без сети — свежие PKCE и state, URL для браузера
const pending = auth.beginAuthorization({
  redirectUri: 'http://127.0.0.1:8500/login/', // зарегистрируйте его в приложении Shikimori
  scopes: ['user_rates', 'comments'],
});

// Шаг 2: открыть pending.url в браузере, после редиректа отдать сюда URL колбэка —
// ShikimoriAuth обменяет код на токены и сохранит их в tokenStore
await auth.completeAuthorization(pending, {
  callbackUrl: '<колбэк>', // URL, на который Shikimori вернул пользователя
});

// Запрос от имени пользователя: auth: 'required' — без токена отказ до сети
await client.request('{ currentUser { id } }', {}, { auth: 'required' });

await client.close();
```

Токен живёт своей жизнью: `ShikimoriAuth` обновляет его до истечения и после 401, а
`MemoryTokenStore` хранит только в памяти — между перезапусками процесса нужна своя
реализация интерфейса `TokenStore`.

Без OAuth есть простой вариант: `StaticAuthProvider` из основного входа держит постоянный
токен без обновления:

```ts
import { StaticAuthProvider } from 'shikimori-client';

const client = new ShikimoriClient({
  userAgent: 'my-app/1.0',
  auth: new StaticAuthProvider('<токен>'), // access-токен, полученный вне библиотеки
});
```

Поток авторизации, PKCE, окно восстановления конфиденциального клиента и безопасность
токенов — [docs/oauth.md](./docs/oauth.md).

## Встроенные операции

Подпуть `shikimori-client/operations` — 12 готовых запросов с типами (`XxxDocument`,
`XxxQuery`, `XxxQueryVariables`) и функции-обёртки над `request()`, `paginate()` и
`byIds()`. Частые сценарии уже решены: приватные операции сами требуют токен, пагинация
каталога зафиксирована по возрастанию `id` (без стабильного порядка итерация по страницам
теряет элементы), «тяжёлые» детали режутся по 10 id на запрос, чтобы не упираться в бюджет
результата сервера.

```ts
import { animesOrderedById, currentUser } from 'shikimori-client/operations';

// Профиль текущего пользователя: без токена — ShikimoriAuthError до любого запроса
const me = await currentUser(client);
me.currentUser?.nickname;

// Страницы каталога по возрастанию id: страницы по 50 карточек
for await (const page of animesOrderedById(client, { status: 'ongoing' })) {
  page[0]?.name; // page: AnimeCard[]
}
```

Список операций, их переменных и ограничений — [docs/operations.md](./docs/operations.md).

## Снапшоты

`client.snapshots.anime(ids, options)` выгружает тайтлы в выбранную папку: каждый — файл
`<id>.shiki` с данными так, как их отдал API, плюс `manifest.json` с контрольными суммами,
по которому папку можно проверить без библиотеки. Запросы идут через планировщик клиента —
лимиты и пауза при 429 действуют; актуальные файлы при повторном прогоне не переписываются
(сравнение по содержимому), обновляется только манифест.

```ts
const result = await client.snapshots.anime([1, 5114], {
  dir: 'snapshots/anime', // создаётся рекурсивно
  projection: 'details', // 'card' | 'details' | 'characters'
});

result.counts; // { written: 2, unchanged: 0, failed: 0, missing: 0, skipped: 0 }
```

Доступны три проекции: `'card'` (лёгкие карточки), `'details'` (полные карточки, по
умолчанию) и `'characters'` (роли персонажей без описаний и `rolesRu`, чанки по 10 id).

Метод `client.snapshots.franchise(slug, options)` выгружает всех участников франшизы в
один файл `franchise-<slug>.shiki` (вне `manifest.json`, карточки `AnimesOrderedById`
страницами по 50); архив включает файлы франшиз после файлов тайтлов.

В конце прогона папку можно сразу упаковать — опция `archive: true` (или путь строкой);
`client.snapshots.archive(dir)` упаковывает готовую папку повторно, без запросов к
серверу. Архив — детерминированный `.tar.gz`: на Windows 10 открывается встроенным `tar`
или 7-Zip, на Windows 11, macOS и Linux — средствами системы.

Форматы файлов, порядок прогона, архив, идемпотентность и обработка ошибок —
[docs/snapshots.md](./docs/snapshots.md).

## Свои документы и типы

В `request()`, `paginate()` и `byIds()` можно подать документ тремя способами:

- строка — работает сразу, результат `Record<string, unknown>`;
- `defineDocument()` — та же строка с вашими типами результата и переменных;
- кодогенерация в вашем проекте: `@graphql-codegen` по схеме из пакета даёт
  `TypedDocumentString` с типами из схемы — клиент принимает его структурно, без зависимости
  от пакета кодогенерации.

Схема и карта скаляров публикуются с пакетом: файл SDL — экспорт
`shikimori-client/shikimori.schema.graphql` (физически
`node_modules/shikimori-client/schema/shikimori.schema.graphql`), карта `SHIKIMORI_SCALARS`
и полные типы схемы — подпуть `shikimori-client/schema`. Для кодогенерации в вашем проекте
нужны dev-зависимости `@graphql-codegen/cli`, `@graphql-codegen/client-preset` и `graphql`;
конфиг и пример — [docs/codegen.md](./docs/codegen.md). Обновление снимка, когда Shikimori
меняет свою SDL, — [docs/schema-updates.md](./docs/schema-updates.md).

## Документация

- [docs/client.md](./docs/client.md) — справочник клиента: опции, `request()` /
  `requestRaw()`, ретраи, таймауты, события и логгер;
- [docs/oauth.md](./docs/oauth.md) — авторизация: OAuth 2.0 + PKCE, `ShikimoriAuth`,
  хранилища токенов;
- [docs/operations.md](./docs/operations.md) — встроенные операции и обёртки;
- [docs/helpers.md](./docs/helpers.md) — `paginate()`, `byIds()`, скаляры-списки;
- [docs/snapshots.md](./docs/snapshots.md) — снапшоты аниме: прогон
  `client.snapshots.anime()`, файл франшизы `client.snapshots.franchise()`, форматы
  файлов `<id>.shiki`, `manifest.json` и `franchise-<slug>.shiki`, идентификаторы,
  идемпотентность;
- [docs/codegen.md](./docs/codegen.md) — кодогенерация в репозитории и в проекте
  потребителя;
- [docs/schema.md](./docs/schema.md) — карта скаляров `SHIKIMORI_SCALARS` и типы схемы;
- [docs/schema-updates.md](./docs/schema-updates.md) — обновление снимка схемы;
- [docs/errors.md](./docs/errors.md) — иерархия ошибок и наблюдаемость;
- [docs/rate-limiting.md](./docs/rate-limiting.md) — планировщик лимитов;
- [docs/testing.md](./docs/testing.md) — как устроены тесты репозитория;
- [docs/release.md](./docs/release.md) — релиз: как версия готовится и выпускается
  (GitHub Release с тарболлом вместо npm).

## Разработка

Node.js >= 24 и pnpm 12. Corepack не входит в дистрибутив Node >= 25, pnpm ставится напрямую:

```sh
npm install -g pnpm@12.31.0
```

```sh
pnpm install # зависимости (lockfile обязателен)
pnpm verify  # lint, format, typecheck, test, build, codegen:check, knip, pack:check, pack:smoke
```

Остальные команды — в секции `scripts` [package.json](./package.json). Как вносить
изменения — [CONTRIBUTING.md](./CONTRIBUTING.md); правила репозитория для людей и агентов —
[AGENTS.md](./AGENTS.md); безопасность и отчёты об уязвимостях —
[SECURITY.md](./SECURITY.md).

## Статус

Пакет не публикуется в npm. Релизы выходят как GitHub Release с тарболлом, `SHA256SUMS`
и attestation сборки; история версий — в [CHANGELOG.md](./CHANGELOG.md), установка — по
URL из [релиза](https://github.com/AIC-002/shikimori-client/releases) (см. «Установка»).
Чек-лист выпуска — [docs/release.md](./docs/release.md).

Работает: анонимный и авторизованный GraphQL-клиент, планировщик лимитов, встроенные
операции, кодогенерация по снимку схемы, экспорт снапшотов аниме на диск и в архив
`.tar.gz`. Снимок схемы еженедельно сверяется с живым API прямо в CI — при расхождении
заводится issue. Каждая сборка проходит матрицу ubuntu/windows × Node 24/26.

## Лицензия

[MIT](./LICENSE).
