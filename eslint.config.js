import eslint from '@eslint/js';
import importX from 'eslint-plugin-import-x';
import pluginN from 'eslint-plugin-n';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

// Запреты erasable syntax; блок src/** повторяет их, потому что плоский конфиг
// заменяет значение правила целиком (см. ниже).
const noErasableSyntax = [
  {
    selector: 'TSEnumDeclaration',
    message: 'enum запрещён (erasableSyntaxOnly): объект as const + union типов.',
  },
  {
    selector: 'TSModuleDeclaration[declare=false][global=false]',
    message: 'namespace запрещён (erasableSyntaxOnly).',
  },
  {
    selector: 'TSParameterProperty',
    message: 'Parameter properties запрещены (erasableSyntaxOnly): присваивание в конструкторе.',
  },
];

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'src/generated/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    // no-undef несовместим с типизированным линтингом: undefined-переменные ловит tsc (typescript-eslint это документирует)
    rules: {
      'no-undef': 'off',
    },
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    plugins: { n: pluginN },
    rules: {
      // В eslint-plugin-n 18 правило nodejs разделено на node-builtins и es-syntax;
      // allowExperimental по умолчанию false — экспериментальные API запрещены.
      'n/no-unsupported-features/node-builtins': ['error', { version: '>=24.0.0' }],
      'n/no-unsupported-features/es-syntax': ['error', { version: '>=24.0.0' }],
      'n/prefer-node-protocol': 'error',
      // Относительные импорты пишутся с расширением .ts: резолверы
      // находят исходники напрямую, подмена расширений не нужна. eslint-plugin-n
      // видит allowImportingTsExtensions в tsconfig.json и сам отключает
      // typescriptExtensionMap; import-x резолвит точный путь «.ts».
      'n/no-missing-import': 'error',
      'n/no-unpublished-import': 'error',
      'n/no-unpublished-require': 'error',
    },
  },
  {
    plugins: { 'import-x': importX },
    rules: {
      'import-x/no-unresolved': 'error',
      'import-x/export': 'error',
    },
  },
  {
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error', ...noErasableSyntax],
    },
  },
  {
    files: ['src/**'],
    rules: {
      'n/no-process-env': 'error',
      'import-x/no-cycle': 'error',
      'no-restricted-syntax': [
        'error',
        ...noErasableSyntax,
        {
          // Только import.meta: plain MetaProperty задел бы и new.target (src/errors.ts)
          selector: 'MetaProperty[property.name="meta"]',
          message:
            '`import.meta` запрещён в runtime-коде: ломает нейтральность к сборщикам и `require(esm)`',
        },
      ],
    },
  },
  {
    // node:test: test()/describe() возвращают Promise, который ожидает сам раннер
    files: ['test/**'],
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['test', 'describe', 'it', 'suite'] },
          ],
        },
      ],
    },
  },
  prettier,
);
