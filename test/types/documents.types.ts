// Типовые тесты T1–T5 (§6.3): ассерты присваивания, файл проверяется только
// `tsc --project test/types/tsconfig.json` и не запускается раннером.

import type { DocumentNode } from 'graphql';

import type { ShikimoriClient } from '../../src/index.ts';
import { defineDocument } from '../../src/index.ts';

declare const client: ShikimoriClient;

// Тождество типов, а не только присваиваемость: Promise<unknown> не должен
// проходить там, где ожидается Promise<Record<string, unknown>>.
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

interface AnimesResult {
  animes: { id: string; name: string }[];
}
interface AnimesVariables {
  ids: string;
  limit?: number | undefined;
}

const doc = defineDocument<AnimesResult, AnimesVariables>(
  'query Animes($ids: String!) { animes(ids: $ids) { id name } }',
);

// T1: тип результата выводится из документа
const t1: Promise<AnimesResult> = client.request(doc, { ids: '5114' });
void t1;

// T2: обязательные переменные обязательны, опциональные можно опустить
const t2a: Promise<AnimesResult> = client.request(doc, { ids: '5114', limit: 5 });
const t2b: Promise<AnimesResult> = client.request(doc, { ids: '5114' });
// @ts-expect-error обязательная переменная ids не передана
const t2c: Promise<AnimesResult> = client.request(doc, {});
// @ts-expect-error обязательные переменные нельзя опустить целиком
const t2d: Promise<AnimesResult> = client.request(doc);
void [t2a, t2b, t2c, t2d];

// T3: строковый документ даёт Record<string, unknown> (тип — из аннотации)
const t3: Promise<Record<string, unknown>> = client.request('{ animes { id } }');
void t3;

// T3a: неаннотированный строковый вызов — строковая перегрузка, не универсальная
const t3a = client.request('{ animes { id } }');
const t3aIsStringOverload: Equals<typeof t3a, Promise<Record<string, unknown>>> = true;
void [t3a, t3aIsStringOverload];

// T4: TypedDocumentString из @graphql-codegen присваивается структурно
class TypedDocumentString<TResult, TVariables> extends String {
  readonly __apiType?: ((variables: TVariables) => TResult) | undefined;
}
const codegen = new TypedDocumentString<AnimesResult, AnimesVariables>(
  'query Animes($ids: String!) { animes(ids: $ids) { id name } }',
);
const t4: Promise<AnimesResult> = client.request(codegen, { ids: '5114' });
void t4;

// T5: DocumentNode принимается; документ без переменных вызывается без них
declare const node: DocumentNode;
const t5: Promise<unknown> = client.request(node);
const t5raw: Promise<unknown> = client.requestRaw<unknown, Record<string, never>>(node, {});
const noVars = defineDocument<{ genres: { id: string }[] }>('query Genres { genres { id } }');
const t5none: Promise<{ genres: { id: string }[] }> = client.request(noVars);
void [t5, t5raw, t5none];
