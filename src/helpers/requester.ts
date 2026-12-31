import type { TypedDocument } from '../graphql/typed-document.ts';
import type { RequestOptions } from '../types.ts';

/** Минимальная поверхность клиента: то, что умеет request(). */
export interface Requester {
  request<TResult, TVariables extends object>(
    document: TypedDocument<TResult, TVariables>,
    variables: TVariables,
    options?: RequestOptions,
  ): Promise<TResult>;
}
