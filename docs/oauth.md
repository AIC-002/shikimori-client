# Авторизация и OAuth

Справочник по стадии 4: OAuth 2.0 (`ShikimoriOAuth`), провайдер токена `ShikimoriAuth`,
хранилище `TokenStore`/`MemoryTokenStore`, PKCE и разбор колбэка. Написан по коду
`src/oauth/client.ts`, `src/oauth/authorize.ts`, `src/oauth/errors.ts`, `src/oauth/pkce.ts`,
`src/auth/oauth-auth.ts`, `src/auth/token-store.ts`, `src/public/oauth.ts`,
`src/internal/bearer-token.ts`, привязки в `src/client.ts` и транспорта
`src/transport/attempt.ts`; примеры и поведение сверены с `test/contract/oauth.test.ts`
(C26–C28, B1, B2, e2e) и юнит-тестами `test/unit/oauth-*.test.ts` (U16–U21, U32, U34,
B3–B6, A1–A3).

Ошибки OAuth (`ShikimoriOAuthError`) и таблица соответствий — [errors.md](./errors.md);
транспортный цикл GraphQL-запросов — [client.md](./client.md).

Границы: кодогенерация и встроенные операции — стадия 5, здесь не описываются. Хранение
токенов на диске — на потребителе: библиотека даёт интерфейс `TokenStore` и реализацию
в памяти.

## Импорт: подпуть `shikimori-client/oauth`

Классы авторизации вынесены в подпуть `shikimori-client/oauth` (D-0023): авторизация
opt-in на уровне импорта, у аудитора — чистая граница кода. Основной вход `.` классов
авторизации не экспортирует — из авторизационного мира в нём только `AuthProvider` и
`StaticAuthProvider` (нужны для `client.auth`) и классы ошибок, которые бросает и
GraphQL-цикл.

```ts
import { ShikimoriClient } from 'shikimori-client';
import { MemoryTokenStore, ShikimoriAuth, SHIKIMORI_SCOPES } from 'shikimori-client/oauth';

const client = new ShikimoriClient({ userAgent: 'my-app/1.0' });

const auth = new ShikimoriAuth({
  oauth: client.oauth,
  credentials: { clientId: '<client id>' }, // + clientSecret — конфиденциальный клиент
  tokenStore: new MemoryTokenStore(), // или своя реализация TokenStore (диск, БД)
});
client.auth = auth;
```

| Из `shikimori-client/oauth`                                                                                                                                                                                         | Из основного входа `shikimori-client`                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| значения: `ShikimoriOAuth`, `ShikimoriAuth`, `MemoryTokenStore`, `SHIKIMORI_SCOPES`                                                                                                                                 | значения: классы ошибок `ShikimoriOAuthError`, `ShikimoriAuthError` и остальные |
| типы: `TokenSet`, `TokenStore`, `AuthStatus`, `ShikimoriAuthOptions`, `OAuthCallOptions`, `OAuthClientCredentials`, `ShikimoriOAuthOptions`, `AuthorizationCallbackInput`, `PendingAuthorization`, `ShikimoriScope` | типы: `AuthProvider`, `OAuthErrorKind`, `ShikimoriEvent` и остальные            |

## client.oauth

`client.oauth` — readonly-свойство, создаётся в конструкторе клиента и привязано к нему:

- тот же планировщик, `fetch` и `userAgent`, что у клиента; без своего планировщика
  OAuth-вызов не создаёт ничего нового — очередь, бюджеты и пауза при 429 общие;
- `baseUrl` читается на каждом вызове: сеттер `client.baseUrl` виден следующему OAuth-вызову;
- события `oauth_call` и `rate_limited` (при 429) идут через приёмник клиента
  (`client.onEvent`/`logger`).

Альтернатива — отдельный `new ShikimoriOAuth({ userAgent, baseUrl, ... })`: свой `baseUrl`
(валидация в конструкторе), без инъектированного планировщика создаётся собственный, его
закрывает собственный `close()` — как API-10 у клиента.

## Поток авторизации (authorization_code + PKCE)

```ts
// 1. Начать: синхронно, без I/O; PKCE-пара и state генерируются заново на каждую авторизацию
const pending = auth.beginAuthorization({
  redirectUri: 'http://127.0.0.1:8500/login/',
  scopes: ['user_rates', 'comments'],
});

// 2. pending.url — открыть в браузере:
// GET {base}/oauth/authorize?response_type=code&client_id=…&redirect_uri=…
//   &scope=user_rates%20comments&state=…&code_challenge=…&code_challenge_method=S256

// 3. Завершить: URL колбэка или код, введённый вручную
const tokens = await auth.completeAuthorization(pending, { callbackUrl: '<колбэк>' });
```

Что делает библиотека:

- **PKCE S256 всегда** (в том числе для конфиденциального клиента): верификатор —
  `randomBytes(32)` в base64url (43 символа), challenge — `base64url(sha256(verifier))`;
  `state` — `randomBytes(16)` в base64url (128 бит); пара и state — свежие на каждую
  авторизацию. В URL авторизации попадают `client_id`, `state` и `code_challenge` —
  но не верификатор и не `client_secret`.
- **`redirect_uri` передаётся точно** — байт-в-байт, без нормализации: та же строка уходит
  и в URL авторизации, и в форму обмена кода (параметр `redirect_uri` там обязателен).
- **Разбор колбэка** (`completeAuthorization` с `{ callbackUrl }`): сначала сверяется
  `state` — сравнение постоянного времени по code units; несовпадение или отсутствие
  `state` — `state_mismatch`, причём любой другой параметр (включая `error=…`) чужого
  колбэка не разбирается: до сверки параметры недоверены. Затем `error=access_denied` →
  ошибка `access_denied`; затем извлекается `code`. Ошибки разбора колбэка не несут `url`.
- **Ввод `{ code }` (OOB)** — код, введённый пользователем вручную, проходит без сверки
  state.
- Обмен кода: `POST {base}/oauth/token`, `application/x-www-form-urlencoded`;
  `grant_type=authorization_code`, `client_id`, `redirect_uri` (из `pending`), `code`,
  `code_verifier` (из `pending`), `client_secret` — для конфиденциального клиента.
  2xx-ответ разбирается в `TokenSet`: `expiresAt = created_at × 1000 + expires_in × 1000`
  по часам сервера; без `expires_in` — `expiresAt: null`.

Разбор 2xx-тела в `TokenSet` общий для обмена кода и refresh; тело не той формы —
`invalid_response`: `access_token` — `b64token` RFC 6750 до 8192 символов; `expires_in`,
если пришёл, — целое положительное; `refresh_token`, если пришёл, — непустая строка без
управляющих символов (C0/C1/DEL) и непарных суррогатов — `b64token` для него не требуется,
токен непрозрачный.

**Риск OOB-пути (`{ code }`).** Ручной ввод кода открывает phishing и login-CSRF
(RFC 8252 §8.5): пользователя можно склонить вставить в ваше приложение код из чужой
авторизационной сессии. Для приложений с браузером используйте loopback-редирект или
custom scheme; ввод `{ code }` оставлен для сценариев без браузерного редиректа.
Shikimori OOB не принимает: `/oauth/authorize` с `urn:ietf:wg:oauth:2.0:oob` отвечает
`400 {"error":"invalid_request"}`, а актуальное руководство такой адрес не описывает
(проверено живьём 2026-12-31) — для Shikimori используйте `{ callbackUrl }` с
зарегистрированным loopback-адресом или custom scheme. Адрес должен совпадать с
зарегистрированным точно; без сессии `/oauth/authorize` отвечает `401` на любой запрос,
поэтому проверить регистрацию адреса без входа нельзя.

**Обращение с `pending`.** `PendingAuthorization` содержит `codeVerifier` — держите его
только в памяти: не логируйте, не сериализуйте, не кладите в хранилище.

**URL колбэка не сверяется с `redirect_uri`.** Библиека сверяет только `state`; совпадение
колбэка с зарегистрированным `redirect_uri` не проверяется (D-0025 — сознательно:
защита по state). Точное совпадение `redirect_uri` проверяет сам Шикимори на этапе
авторизации — зарегистрируйте URI в настройках приложения.

## ShikimoriOAuth: token и revoke

Опции конструктора: `userAgent` (обязателен), `baseUrl` (`https://shikimori.io`; `http:` —
только loopback, опции `allowInsecureHttp` нет), `fetch`, `scheduler` (общий; иначе
собственный), `unrefTimers` (для собственного), `timeoutMs` (`15_000`), `logger`,
`onEvent`.

Методы — `beginAuthorization`, `completeAuthorization` (над `exchangeCode`),
`exchangeCode`, `refreshToken`, `revoke`; у сетевых методов третий/последний аргумент —
`{ timeoutMs?, signal? }` на одну попытку. `exchangeCode` без `codeVerifier` подставляет
свежесгенерированный — форма никогда не уходит без `code_verifier`.

`revoke({ clientId, clientSecret?, token })` — `POST {base}/oauth/revoke`, форма
`token` + аутентификация клиента; успех — любой 2xx (Doorkeeper возвращает `200 {}`).
Отзыв `refresh_token` аннулирует весь grant (RFC 7009); без refresh-токена отзывается
`access_token`.

Транспорт и безопасность OAuth-вызовов:

- ровно одна HTTP-попытка, без ретраев (AUTH-1; проверено подсчётом запросов в
  контрактных тестах);
- слот планировщика `user`; 429 ставит глобальную паузу планировщику (сырое значение
  `Retry-After`, запас добавляет планировщик — D-0018) и публикует событие `rate_limited`,
  любой другой ответ — `noteResponseOk()`;
- `redirect: 'manual'`: 3xx не проследуются → `unexpected_status`;
- таймаут на попытку: по умолчанию 15 000 мс, переопределяется на вызов;
- тело ответа ограничено 64 КиБ — и по `content-length`, и при чтении; больше — ошибка
  лимита с сохранёнными `status` и `retryAfterMs`: для 429 это `rate_limited`
  (`temporary: true`, классификация по статусу — D-0019/D-0027) с глобальной паузой и
  событием `rate_limited` даже при непрочитанном теле (HTML-заглушка посредника), для
  прочих статусов — `invalid_response`; ответ получен, поэтому счётчик подряд идущих 429
  сбрасывается, как у любого ответа кроме 429;
- **OAuth по `http:` вне loopback отклоняется всегда** (D-0025), до любого I/O — в том
  числе для привязанного `client.oauth`, когда сам клиент работает по `allowInsecureHttp`:
  `client_secret` и `refresh_token` не ходят по открытому каналу. Поведение GraphQL-запросов
  клиента при этом не меняется; loopback `http:` для OAuth разрешён. Правило покрывает всю
  OAuth-поверхность: `beginAuthorization` отклоняет не-loopback `http:` синхронно,
  до построения URL и открытия браузера;
- прерывание сигналом вызывающего пробрасывается как есть (`signal.reason`) — даже когда
  `reason` — экземпляр ошибки библиотеки: переклассификации в `ShikimoriOAuthError` нет;
  уже прерванный сигнал при занятии слота планировщика проверяется раньше `client_closed`.

## Ответ сервера → ShikimoriOAuthError

Каждый неудачный вызов даёт одну `ShikimoriOAuthError` с полями `kind`, `temporary`,
`oauthError?`, `errorDescription?` (плюс контекстные `url`, `attempts`, `status`,
`retryAfterMs`, `cause`):

| Ответ / сбой                                                | `kind`              | `temporary` |
| ----------------------------------------------------------- | ------------------- | ----------- |
| 400 `invalid_grant` при refresh                             | `reauth_required`   | нет         |
| 400 `invalid_grant` при обмене кода                         | `invalid_grant`     | нет         |
| 401                                                         | `invalid_client`    | нет         |
| 400 прочий (`invalid_request`, `unsupported_grant_type`, …) | `rejected`          | нет         |
| 429                                                         | `rate_limited`      | да          |
| 5xx                                                         | `server_error`      | да          |
| Сбой без ответа (fetch отверг)                              | `network_error`     | да          |
| Таймаут попытки                                             | `timeout`           | да          |
| 2xx с телом не той формы (включая > 64 КиБ)                 | `invalid_response`  | нет         |
| 3xx (не проследован) и прочие статусы                       | `unexpected_status` | нет         |
| Колбэк с `error=access_denied`                              | `access_denied`     | нет         |
| Колбэк с чужим или отсутствующим `state`                    | `state_mismatch`    | нет         |
| Колбэк с другим `error=` без `code`                         | `rejected`          | нет         |

Детали из ответа: `oauthError` и `errorDescription` берутся из JSON-тела, при отсутствии
полей — из параметров заголовка `WWW-Authenticate` (Doorkeeper; экранированные кавычки
RFC 7235 разворачиваются). Серверные тексты фильтруются: `oauthError` — только
`/^[a-z_]{1,64}$/`, `errorDescription` — без символов категорий Unicode `Cc`/`Cf`/`Zl`/`Zp`
и до 512 code points; непарные суррогаты исходного текста заменяются на U+FFFD
(`toWellFormed`), невидимые «филлеры» вне этих категорий (вариационные селекторы,
хангыльские филлеры) остаются — они легитимны в живом тексте. В обоих полях затираются
известные секреты вызова (код, верификатор, `client_secret`, токен): затирание выполняется
до обрезки до 512 — иначе фрагмент секрета на границе обрезки оставался бы в тексте;
покрываемые преобразования перечислены в разделе «Секреты».

## ShikimoriAuth

Провайдер токена поверх `ShikimoriOAuth`:

```ts
const auth = new ShikimoriAuth({
  oauth: client.oauth,
  credentials: { clientId: '<client id>', clientSecret: '<client secret>' },
  tokenStore: new MemoryTokenStore(),
  onEvent: (event) => {
    /* auth_refresh_*, reauth_required */
  },
});
client.auth = auth;
```

| Опция               | По умолчанию                                        | Смысл                                                                                   |
| ------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `oauth`             | — (обязательна)                                     | `ShikimoriOAuth`, обычно привязанный `client.oauth`                                     |
| `credentials`       | — (обязательна)                                     | `clientId`; `clientSecret` — для конфиденциального клиента                              |
| `tokenStore`        | — (обязательна)                                     | `TokenStore`; реализации потребителя могут писать на диск                               |
| `refreshSkewMs`     | `60_000`                                            | Запас до истечения: обновление, если `expiresAt − now < refreshSkewMs`                  |
| `refreshRecovery`   | `'confidential'` при `clientSecret`, иначе `'none'` | Окно восстановления (см. ниже); `'confidential'` без секрета — `ShikimoriArgumentError` |
| `logger`, `onEvent` | молчаливый / —                                      | Свои приёмники событий `auth_refresh_*` и `reauth_required`                             |

Конструктор валидирует опции синхронными `ShikimoriArgumentError`: не-строковый или пустой
`clientId`; `clientSecret` пустой, с управляющими символами (C0/C1/DEL) или непарным
суррогатом; не-конечный или отрицательный `refreshSkewMs`; значение `refreshRecovery` вне
`'none' | 'confidential'` и `'confidential'` без секрета. Объект `credentials` сохраняется
копией: мутация исходного объекта после конструирования не меняет ни форму запросов, ни
признак конфиденциального клиента.

### Состояния

`anonymous → authorized` — после `completeAuthorization` или загрузки непустого хранилища;
`authorized → reauth_required` — по `invalid_grant` при refresh (хранилище очищается,
событие `reauth_required` — один раз на переход); `reauth_required → authorized` — после
новой авторизации; любое → `anonymous` — по `revoke()`. Геттеры: `status`, `tokens`,
`currentAccessToken`. Геттер `tokens` и результат `completeAuthorization` — замороженная
копия `TokenSet` (`Object.freeze`), не внутренний объект: мутация возвращённого не
рассинхронизирует состояние с хранилищем. В статусе `reauth_required` `getAccessToken()`
возвращает `null`.

### Поведение

- `beginAuthorization({ redirectUri, scopes })` — как у OAuth, но с `clientId` из
  `credentials`; `completeAuthorization(pending, input)` — через общую очередь операций,
  `TokenSet` сохраняется в хранилище до резолва промиса.
- `getAccessToken({ signal? })` — `null`, когда токенов нет или статус `reauth_required`
  (публичные запросы в режиме `auto` продолжают анонимно); хранилище загружается один раз
  за жизнь провайдера (single-flight); при `expiresAt − now < refreshSkewMs` запускается
  проактивный refresh; `invalid_grant` во время проактивного обновления возвращает `null` —
  запрос продолжается анонимно.
- `refresh({ signal? })` — single-flight (AUTH-2): параллельные вызовы ждут один и тот же
  общий промис. Refresh без `refresh_token` в хранилище — `ShikimoriAuthError`
  (`reauthRequired: true`) до любого I/O. Сервер может не вернуть новый `refresh_token` —
  сохраняется прежний. Временная ошибка refresh токены не трогает (AUTH-3).
- Все операции с токенами — загрузка хранилища, `completeAuthorization`, `refresh`,
  `revoke` — проходят через одну внутреннюю очередь (AUTH-10); сохранение «до резолва»
  означает, что параллельный запрос начинает повтор уже с новым токеном.
- Сигналы: `refresh()` и загрузка хранилища выполняются без сигнала одного запроса —
  `getAccessToken({ signal })` прерывает только ожидающего, общая операция продолжается
  (AUTH-11); завершившиеся операции снимают слушатель `abort`.

### Окно восстановления (конфиденциальный клиент)

Правило руководства Шикимори «в течение 30 секунд повторить запрос с тем же секретом
клиента» реализовано как `refreshRecovery: 'confidential'` (по умолчанию при наличии
`clientSecret`; `'none'` отключает; валидируется в конструкторе). Повтор разрешён, только
если запрос refresh завершился **без ответа сервера** (`network_error` или `timeout`) и с
момента его старта прошло не более 30 с; повтор — ровно один, с тем же `refresh_token`.
После ответа сервера с ошибкой повтор запрещён; для публичного клиента окно отключено.

### revoke(): fail-closed

При сетевом сбое или ошибочном ответе сервера `revoke()` всё равно удаляет токены из
хранилища и переводит статус в `anonymous`, а ошибку (`ShikimoriOAuthError`,
`temporary: true` для временных сбоев — сети, таймаута, 429, 5xx) пробрасывает
вызывающему. Grant на сервере при этом остаётся активным до истечения токенов (запись
видна в настройках приложений Шикимори) — при компрометации устройства отзовите доступ
вручную. `revoke()` ждёт завершения прочих операций с токенами; при наличии
`refresh_token` отзывается он (иначе — `access_token`); повторный вызов на пустом
хранилище — no-op без сетевого вызова.

## Граница доверия TokenStore

`TokenStore` — код потребителя в том же процессе, и защитных копий на границе нет:
`save()` получает внутренний `TokenSet` по ссылке — объект не мутировать; `load()` должен
возвращать свежий объект — переданный становится внутренним состоянием `ShikimoriAuth`
как есть. Мутация сохранённого объекта или повторный возврат закешированного
рассинхронизирует провайдер с хранилищем. `MemoryTokenStore` изолирует копиями в обе
стороны; хранилище на диске сериализует `TokenSet` как обычный объект — своего `toJSON()`
у него нет (AUTH-7).

## Маршрут событий (D-0023)

- `oauth_call` (`grant`, `ok`, `durationMs`, `status?`, `kind?`) — через `logger`/`onEvent`
  объекта `ShikimoriOAuth`; для привязанного `client.oauth` — через приёмник клиента.
  Публикуется при любом исходе: сбой отправки (прерывание сигналом, `client_closed`
  планировщика, ошибка валидации опций вызова) даёт `ok: false` без `kind`, ошибка идёт
  наружу как есть.
- `rate_limited` при 429 — тот же маршрут: приёмник `ShikimoriOAuth`, для привязанного
  `client.oauth` — приёмник клиента; поля те же, что у клиента, `retryAfterMs` — когда
  известен.
- `auth_refresh_start`, `auth_refresh_end` (`ok`, `kind?`), `reauth_required` — через
  собственные `logger`/`onEvent` объекта `ShikimoriAuth` (`auth_refresh_end` публикуется
  и при отказе сохранения в хранилище).
- Единого потока нет без явной передачи: потребителю, которому нужна одна лента событий,
  достаточно передать одну функцию в оба места — и в `ShikimoriClient`, и в `ShikimoriAuth`.

Исключение в слушателе `onEvent` не роняет операцию — оно уходит в `logger.error`, как и у
клиента. В логи `ShikimoriAuth` пишет `debug` об старте/завершении refresh и `warn` при
переходе в `reauth_required`.

## Секреты

- Верификатор и `client_secret` не покидают процесс: в URL авторизации — только challenge
  и `state`; в событиях и логах секретных значений нет (проверено тестами
  `test/unit/oauth-secrets.test.ts`).
- Секретные поля `ShikimoriAuth` — настоящие приватные поля `#`: перечислимой поверхности
  у экземпляра нет, и `console.log(auth)`, `inspect(auth)`, `JSON.stringify(auth)` и spread
  токены и `client_secret` не выносят.
- Серверные тексты ошибок (`oauthError`/`errorDescription`) затираются на известные
  секреты вызова. Покрытие — известные преобразования: сырой вид, вид после фильтра
  форматных символов, `encodeURIComponent`, form-кодирование, JSON-escaping — каждый и в
  нижнем регистре hex. Эхо в ином преобразовании не распознаётся: сервер и так знает
  отправленные значения, затирание защищает от случайного эха, не от злонамеренного
  сервера за TLS.
- Формат access-токена проверяется по `b64token` (RFC 6750) и длине до 8192 символов —
  верхней границы заголовка undici (длиннее соединение рвётся по HPE_HEADER_OVERFLOW):
  при разборе 2xx-ответа (`invalid_response`) и перед построением заголовка
  `Authorization` для токена из хранилища потребителя — `ShikimoriAuthError`
  (`reauthRequired: true`), до I/O, без `cause`: CR/LF в токене не доходят ни до
  заголовка, ни до диагностики транспорта.

## Осознанные ограничения

- 429, прерванный сигналом вызывающего во время чтения тела, не ставит глобальную паузу:
  статус уже получен, но ошибка прерывания пробрасывается раньше разбора статуса (API-9).
  Окно — время чтения тела; цена колбэка планировщику по заголовкам до чтения тела выше
  риска — один пропущенный 429 при отменённом запросе (D-0027).
- Прямой `ShikimoriOAuth` (минуя `ShikimoriAuth`) не валидирует форму `clientSecret`:
  в форму запроса значение уходит закодированным, сервер его отвергает. Синхронная
  валидация секрета — в конструкторе `ShikimoriAuth`.
