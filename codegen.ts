// export default — требование загрузчика @graphql-codegen/cli (jiti);
// в src/** экспорт по умолчанию запрещён.
import type { CodegenConfig } from '@graphql-codegen/cli';
import { SHIKIMORI_SCALARS } from './src/public/schema.ts';

const config: CodegenConfig = {
  schema: 'schema/shikimori.schema.graphql',
  documents: 'src/operations/*.graphql',
  config: {
    scalars: SHIKIMORI_SCALARS,
    documentMode: 'string',
    useTypeImports: true,
    strictScalars: true, // непокрытый скаляр валит генерацию вместо молчаливого unknown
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
export default config;
