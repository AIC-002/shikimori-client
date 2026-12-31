// Формат b64token (RFC 6750, 1.2.2) — общая проверка для разбора ответа OAuth
// и построения заголовка Authorization: значение из внешнего хранилища с
// CR/LF/NUL не должно попадать ни в заголовок, ни в диагностику.

const B64TOKEN = /^[A-Za-z0-9._~+/-]+=*$/;

// Верхняя граница длины заголовка undici: токен больше неё рвёт соединения по
// HPE_HEADER_OVERFLOW, попытка вырождается в таймаут и ретраи
const MAX_TOKEN_LENGTH = 8192;

/** true, если значение безопасно как Bearer-токен (без управляющих символов). */
export function isBearerTokenFormat(value: string): boolean {
  return value.length <= MAX_TOKEN_LENGTH && B64TOKEN.test(value);
}
