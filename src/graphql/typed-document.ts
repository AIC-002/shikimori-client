// Структурные типы: вывод @graphql-codegen присваивается без зависимости
// от пакетов кодогенерации.

/** Декорация типов, которую @graphql-codegen добавляет к типизированным документам. */
export interface DocumentTypeDecoration<TResult = unknown, TVariables = unknown> {
  readonly __apiType?: ((variables: TVariables) => TResult) | undefined;
}

/** Структурный тип для TypedDocumentString из @graphql-codegen (класс — наследник String). */
export interface TypedDocumentLike<
  TResult = unknown,
  TVariables = unknown,
> extends DocumentTypeDecoration<TResult, TVariables> {
  toString(): string;
}

/** Структурный тип для DocumentNode / TypedDocumentNode из graphql. Для печати нужен peer-пакет graphql. */
export interface TypedDocumentNodeLike<
  TResult = unknown,
  TVariables = unknown,
> extends DocumentTypeDecoration<TResult, TVariables> {
  readonly kind: 'Document';
}

export type TypedDocument<TResult = unknown, TVariables = unknown> =
  string | TypedDocumentLike<TResult, TVariables> | TypedDocumentNodeLike<TResult, TVariables>;

/** Типизировать строковый документ без кодогенерации. Утверждение, а не проверка. */
export function defineDocument<TResult, TVariables extends object = Record<string, never>>(
  source: string,
): TypedDocumentLike<TResult, TVariables> {
  return {
    toString(): string {
      return source;
    },
  };
}
