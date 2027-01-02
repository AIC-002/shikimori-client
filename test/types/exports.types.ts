// Типовые тесты публичного барреля (§5.9): коды и роды ошибок экспортируются как
// типы; файл проверяется только `tsc --project test/types/tsconfig.json` и не
// запускается раннером.

import type {
  OAuthErrorKind,
  ShikimoriError,
  ShikimoriErrorCode,
  ShikimoriOAuthError,
  ShikimoriSnapshotError,
  SnapshotErrorKind,
  SnapshotOperation,
} from '../../src/index.ts';

// Тождество типов, а не только присваиваемость: поля code/kind — ровно коды
// библиотеки, а не ослабленные union.
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const codeIsExact: Equals<ShikimoriError['code'], ShikimoriErrorCode> = true;
const kindIsExact: Equals<ShikimoriOAuthError['kind'], OAuthErrorKind> = true;
const snapshotKindIsExact: Equals<ShikimoriSnapshotError['kind'], SnapshotErrorKind> = true;
const snapshotOperationIsExact: Equals<
  ShikimoriSnapshotError['operation'],
  SnapshotOperation | undefined
> = true;
void [codeIsExact, kindIsExact, snapshotKindIsExact, snapshotOperationIsExact];
