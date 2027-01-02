import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { rewriteDtsImports } from './rewrite-dts-imports.mjs';

import { collectModuleSpecifiers } from './dist-specifiers.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const tscEntry = join(root, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * @param {string} label
 * @param {import('node:child_process').SpawnSyncReturns<string>} result
 * @param {string} [cwd]
 * @returns {void}
 */
function mustSucceed(label, result, cwd) {
  if (result.status !== 0 || result.error !== undefined) {
    const location = cwd === undefined ? '' : ` in ${cwd}`;
    const spawnError = result.error instanceof Error ? ` ${result.error.message}` : '';
    throw new Error(
      `${label} failed${location} (status ${String(result.status)})${spawnError}` +
        `\nstdout:\n${result.stdout ?? ''}\nstderr:\n${result.stderr ?? ''}`,
    );
  }
}

/**
 * Node не запускает .cmd без оболочки, поэтому на Windows pnpm вызывается через cmd.exe.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {import('node:child_process').SpawnSyncReturns<string>}
 */
function runPnpm(args, cwd) {
  if (process.platform === 'win32') {
    const line = ['pnpm', ...args].map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ');
    return spawnSync('cmd.exe', ['/d', '/s', '/c', line], { cwd, encoding: 'utf8' });
  }
  return spawnSync('pnpm', args, { cwd, encoding: 'utf8' });
}

/**
 * На Windows в PATH может стоять GNU tar из Git Bash — он трактует «C:\…» как удалённый хост,
 * поэтому берём встроенный bsdtar из System32; на POSIX достаточно tar из PATH.
 * @returns {string}
 */
function tarBinary() {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
    return join(systemRoot, 'System32', 'tar.exe');
  }
  return 'tar';
}

/** @param {string} tarball @param {string} projectDir */
function installTarball(tarball, projectDir) {
  const target = join(projectDir, 'node_modules', 'shikimori-client');
  mkdirSync(target, { recursive: true });
  mustSucceed(
    'tar -xzf',
    spawnSync(tarBinary(), ['-xzf', tarball, '-C', target, '--strip-components=1'], {
      encoding: 'utf8',
    }),
    target,
  );
  readFileSync(join(target, 'package.json'), 'utf8');
}

/**
 * @param {string} workDir
 * @param {string} name
 * @param {Record<string, string>} files
 * @param {string} tarball
 */
function createProject(workDir, name, files, tarball) {
  const projectDir = join(workDir, name);
  mkdirSync(projectDir, { recursive: true });
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = join(projectDir, relativePath);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content);
  }
  installTarball(tarball, projectDir);
  return projectDir;
}

/** @param {string} tarballPath */
function tarballName(tarballPath) {
  return tarballPath.replaceAll('\\', '/').split('/').at(-1) ?? 'shikimori-client.tgz';
}

/**
 * По dist: в *.js нет bare-спецификаторов, кроме единственного ленивого
 * import('graphql') в graphql/document.js (optional peer); в *.d.ts — ни
 * одного. Спецификаторы собираются AST-ом typescript
 * (scripts/dist-specifiers.mjs), комментарии не вырезаются. Директивы-ссылки
 * подчиняются общему правилу; `<reference lib="…">` — имена стандартной
 * библиотеки TypeScript, не пакеты.
 * @param {string} distDir
 */
export function checkDistSpecifiers(distDir) {
  /** @param {string} dir @param {string[]} acc @returns {string[]} */
  const listFiles = (dir, acc) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        listFiles(path, acc);
      } else {
        acc.push(path);
      }
    }
    return acc;
  };
  /** @param {string} specifier */
  const isBare = (specifier) => !specifier.startsWith('.') && !specifier.startsWith('/');
  const allowedJs = new Set(['graphql/document.js']);
  for (const file of listFiles(distDir, [])) {
    if (!file.endsWith('.js') && !file.endsWith('.d.ts')) {
      continue;
    }
    const isDeclaration = file.endsWith('.d.ts');
    const rel = relative(distDir, file).replaceAll('\\', '/');
    for (const { specifier, line, kind } of collectModuleSpecifiers(
      file,
      readFileSync(file, 'utf8'),
    )) {
      if (kind === 'reference-lib' || !isBare(specifier) || specifier.startsWith('node:')) {
        continue;
      }
      if (!isDeclaration && allowedJs.has(rel) && specifier === 'graphql') {
        allowedJs.delete(rel);
        continue;
      }
      throw new Error(
        `${isDeclaration ? 'P3' : 'P1'}: bare specifier '${specifier}' in ${rel}:${line}`,
      );
    }
  }
  if (allowedJs.size > 0) {
    throw new Error(`P1: expected the lazy import('graphql') in ${[...allowedJs].join(', ')}`);
  }
}

/** @param {string} raw @returns {{ version: string }} */
function parsePackageJson(raw) {
  const value = /** @type {unknown} */ (JSON.parse(raw));
  if (typeof value !== 'object' || value === null) {
    throw new Error('package.json: root is not an object');
  }
  if (!('version' in value) || typeof value.version !== 'string') {
    throw new Error('package.json: "version" is missing or not a string');
  }
  return { version: value.version };
}

function main() {
  const packageJson = parsePackageJson(readFileSync(join(root, 'package.json'), 'utf8'));
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-pack-smoke-'));
  try {
    console.log(`work directory: ${workDir}`);

    mustSucceed(
      'tsc build',
      spawnSync(process.execPath, [tscEntry, '--project', 'tsconfig.build.json'], {
        cwd: root,
        encoding: 'utf8',
      }),
      root,
    );
    // tsc не переписывает «.ts»-спецификаторы в декларациях — чиним dist до упаковки
    rewriteDtsImports(join(root, 'dist'));
    checkDistSpecifiers(join(root, 'dist'));
    console.log('dist specifiers (P1/P3): ok');

    mustSucceed('pnpm pack', runPnpm(['pack', '--pack-destination', workDir], root), root);
    const tarballFiles = readdirSync(workDir).filter((name) => name.endsWith('.tgz'));
    const [firstTarball] = tarballFiles;
    if (tarballFiles.length !== 1 || firstTarball === undefined) {
      throw new Error(`expected exactly one .tgz in ${workDir}, found: ${tarballFiles.join(', ')}`);
    }
    const tarball = join(workDir, firstTarball);
    console.log(`tarball: ${tarballName(tarball)}`);

    // (a) runtime ESM: статический import в "type": "module"-проекте; подпути
    // "./oauth", "./operations", "./schema" и "./snapshots" импортируются явно
    const esmProject = createProject(
      workDir,
      'consumer-esm',
      {
        'package.json': JSON.stringify(
          { name: 'consumer-esm', private: true, type: 'module' },
          null,
          2,
        ),
        'index.js':
          "import { version } from 'shikimori-client';\n" +
          "import { SHIKIMORI_SCOPES, ShikimoriOAuth } from 'shikimori-client/oauth';\n" +
          "import { AnimeByIdsDocument } from 'shikimori-client/operations';\n" +
          "import { SHIKIMORI_SCALARS } from 'shikimori-client/schema';\n" +
          "import { ANIME_PROJECTIONS, ANIME_SNAPSHOT_EXTENSION, ANIME_SNAPSHOT_FORMAT_VERSION, FRANCHISE_SNAPSHOT_FORMAT } from 'shikimori-client/snapshots';\n" +
          'console.log(version);\n' +
          'console.log(SHIKIMORI_SCOPES.topics, typeof ShikimoriOAuth);\n' +
          'console.log(AnimeByIdsDocument instanceof String, Object.keys(SHIKIMORI_SCALARS).length);\n' +
          "console.log(ANIME_PROJECTIONS.join(','), FRANCHISE_SNAPSHOT_FORMAT, ANIME_SNAPSHOT_EXTENSION, ANIME_SNAPSHOT_FORMAT_VERSION);\n",
      },
      tarball,
    );
    const esmRun = spawnSync(process.execPath, ['index.js'], { cwd: esmProject, encoding: 'utf8' });
    mustSucceed('node index.js (esm)', esmRun, esmProject);
    if (
      (esmRun.stdout ?? '').trim() !==
      `${packageJson.version}\ntopics function\ntrue 13\ncard,details,characters shikimori-franchise-snapshot .shiki 1`
    ) {
      throw new Error(`esm consumer printed unexpected output: ${String(esmRun.stdout)}`);
    }
    console.log('esm runtime import: ok');

    // (b) runtime CJS: require(esm) в commonjs-проекте, включая новые подпути
    // и резолв SDL-файла через карту exports
    const cjsProject = createProject(
      workDir,
      'consumer-cjs',
      {
        'package.json': JSON.stringify(
          { name: 'consumer-cjs', private: true, type: 'commonjs' },
          null,
          2,
        ),
        'index.cjs':
          "const { version } = require('shikimori-client');\n" +
          "const { SHIKIMORI_SCOPES, ShikimoriOAuth } = require('shikimori-client/oauth');\n" +
          "const { AnimeByIdsDocument } = require('shikimori-client/operations');\n" +
          "const { SHIKIMORI_SCALARS } = require('shikimori-client/schema');\n" +
          "const { ANIME_PROJECTIONS, ANIME_SNAPSHOT_EXTENSION, ANIME_SNAPSHOT_FORMAT_VERSION, FRANCHISE_SNAPSHOT_FORMAT } = require('shikimori-client/snapshots');\n" +
          "const sdlPath = require.resolve('shikimori-client/shikimori.schema.graphql');\n" +
          'console.log(version);\n' +
          'console.log(SHIKIMORI_SCOPES.topics, typeof ShikimoriOAuth);\n' +
          'console.log(AnimeByIdsDocument instanceof String, Object.keys(SHIKIMORI_SCALARS).length);\n' +
          'console.log(typeof sdlPath);\n' +
          "console.log(ANIME_PROJECTIONS.join(','), FRANCHISE_SNAPSHOT_FORMAT, ANIME_SNAPSHOT_EXTENSION, ANIME_SNAPSHOT_FORMAT_VERSION);\n",
      },
      tarball,
    );
    const cjsRun = spawnSync(process.execPath, ['index.cjs'], {
      cwd: cjsProject,
      encoding: 'utf8',
    });
    mustSucceed('node index.cjs (cjs)', cjsRun, cjsProject);
    if (
      (cjsRun.stdout ?? '').trim() !==
      `${packageJson.version}\ntopics function\ntrue 13\nstring\ncard,details,characters shikimori-franchise-snapshot .shiki 1`
    ) {
      throw new Error(`cjs consumer printed unexpected output: ${String(cjsRun.stdout)}`);
    }
    console.log('cjs runtime require: ok');

    // tsc и @types/node берутся из репозитория библиотеки, сеть не нужна
    const consumerTsconfig = () =>
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2024',
            lib: ['ES2024'],
            module: 'nodenext',
            moduleResolution: 'nodenext',
            strict: true,
            noEmit: true,
            skipLibCheck: false,
            typeRoots: [join(root, 'node_modules', '@types')],
            types: ['node'],
          },
          files: ['main.ts'],
        },
        null,
        2,
      );

    const mainTs =
      "import { ShikimoriClient, version } from 'shikimori-client';\n" +
      "import type { ByIdsResult } from 'shikimori-client';\n" +
      "import { MemoryTokenStore, SHIKIMORI_SCOPES, ShikimoriOAuth } from 'shikimori-client/oauth';\n" +
      "import type { TokenSet } from 'shikimori-client/oauth';\n" +
      "import { AnimeByIdsDocument, animesOrderedById, animeByIds, genres, ownUserRates } from 'shikimori-client/operations';\n" +
      "import type { AnimeByIdsQuery, AnimeCard, GenresQuery, UserRateItem } from 'shikimori-client/operations';\n" +
      "import { SHIKIMORI_SCALARS } from 'shikimori-client/schema';\n" +
      "import type { Anime, Scalars } from 'shikimori-client/schema';\n\n" +
      'export const importedVersion: string = version;\n' +
      'export const store: MemoryTokenStore = new MemoryTokenStore();\n' +
      "export const oauth: ShikimoriOAuth = new ShikimoriOAuth({ userAgent: 'smoke-test/0' });\n" +
      'export const scope: string = SHIKIMORI_SCOPES.userRates;\n' +
      'export function readAccessToken(tokens: TokenSet | null): string | null {\n' +
      '  return tokens?.accessToken ?? null;\n' +
      '}\n' +
      "export const client = new ShikimoriClient({ userAgent: 'smoke-test/0' });\n" +
      '// T4/T6 на новой поверхности: сгенерированный документ и обёртки против request()\n' +
      'export const byIds: Promise<AnimeByIdsQuery> = client.request(AnimeByIdsDocument, {\n' +
      "  ids: '5114',\n" +
      '});\n' +
      'export const cards: Promise<ByIdsResult<AnimeCard>> = animeByIds(client, ["5114"]);\n' +
      'export const pages: AsyncIterable<AnimeCard[]> = animesOrderedById(client, {});\n' +
      'export const ownRates: AsyncIterable<UserRateItem[]> = ownUserRates(client, {});\n' +
      'export const genreList: Promise<GenresQuery> = genres(client, { entryType: "Anime" });\n' +
      'export const scalarCount: number = Object.keys(SHIKIMORI_SCALARS).length;\n' +
      'export type IdOutput = Scalars["ID"]["output"];\n' +
      'export const idScalar: IdOutput = "5114";\n' +
      'export const animeTitle: Anime | null = null;\n' +
      'void [byIds, cards, pages, ownRates, genreList, scalarCount, idScalar, animeTitle];\n';

    // (c) TypeScript-проект с "type": "commonjs": статический import типизируется
    const tsCjsProject = createProject(
      workDir,
      'consumer-ts-cjs',
      {
        'package.json': JSON.stringify(
          { name: 'consumer-ts-cjs', private: true, type: 'commonjs' },
          null,
          2,
        ),
        'tsconfig.json': consumerTsconfig(),
        'main.ts': mainTs,
      },
      tarball,
    );
    mustSucceed(
      'tsc --noEmit (ts, commonjs)',
      spawnSync(process.execPath, [tscEntry, '--project', tsCjsProject], { encoding: 'utf8' }),
      tsCjsProject,
    );
    console.log('typescript static import (commonjs): ok');

    // (d) TypeScript-проект с "type": "module": статический import типизируется
    const tsEsmProject = createProject(
      workDir,
      'consumer-ts-esm',
      {
        'package.json': JSON.stringify(
          { name: 'consumer-ts-esm', private: true, type: 'module' },
          null,
          2,
        ),
        'tsconfig.json': consumerTsconfig(),
        'main.ts': mainTs,
      },
      tarball,
    );
    mustSucceed(
      'tsc --noEmit (ts, module)',
      spawnSync(process.execPath, [tscEntry, '--project', tsEsmProject], { encoding: 'utf8' }),
      tsEsmProject,
    );
    console.log('typescript static import (module): ok');

    // (e) Кодогенерация из тарболла: в проекте потребителя — схема и карта
    // скаляров из пакета, пресеты резолвятся junction-ссылками на репозиторий
    const codegenProject = createProject(
      workDir,
      'consumer-codegen',
      {
        'package.json': JSON.stringify(
          { name: 'consumer-codegen', private: true, type: 'module' },
          null,
          2,
        ),
        'tsconfig.json': JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2024',
              lib: ['ES2024'],
              module: 'nodenext',
              moduleResolution: 'nodenext',
              strict: true,
              noEmit: true,
              skipLibCheck: false,
              typeRoots: [join(root, 'node_modules', '@types')],
              types: ['node'],
            },
            files: ['codegen.ts', 'main.ts'],
          },
          null,
          2,
        ),
        'codegen.ts':
          "import type { CodegenConfig } from '@graphql-codegen/cli';\n" +
          "import { SHIKIMORI_SCALARS } from 'shikimori-client/schema';\n\n" +
          'const config: CodegenConfig = {\n' +
          "  schema: 'node_modules/shikimori-client/schema/shikimori.schema.graphql',\n" +
          "  documents: 'operations/*.graphql',\n" +
          '  config: {\n' +
          '    scalars: SHIKIMORI_SCALARS,\n' +
          "    documentMode: 'string',\n" +
          '    useTypeImports: true,\n' +
          '    strictScalars: true,\n' +
          '  },\n' +
          '  generates: {\n' +
          "    'src/generated/': {\n" +
          "      preset: 'client',\n" +
          "      presetConfig: { gqlTagName: 'graphql', fragmentMasking: false },\n" +
          '    },\n' +
          '  },\n' +
          '};\n' +
          'export default config;\n',
        'operations/anime.graphql':
          'query MyAnimes($ids: String!) {\n  animes(ids: $ids, limit: 50) {\n    id\n    name\n    russian\n  }\n}\n',
        'main.ts':
          "import { ShikimoriClient } from 'shikimori-client';\n" +
          "import { MyAnimesDocument } from './src/generated/graphql.js';\n" +
          "import type { MyAnimesQuery, MyAnimesQueryVariables } from './src/generated/graphql.js';\n\n" +
          "export const client = new ShikimoriClient({ userAgent: 'consumer-codegen/0' });\n" +
          'export const result: Promise<MyAnimesQuery> = client.request(MyAnimesDocument, {\n' +
          "  ids: '5114',\n" +
          '});\n' +
          'export const variables: MyAnimesQueryVariables = { ids: "5114" };\n' +
          'void [result, variables];\n',
      },
      tarball,
    );
    // pnpm-структура изолирует транзитивные пакеты; физические каталоги .pnpm
    // находятся через createRequire от репозитория
    const requireFromRoot = createRequire(join(root, 'package.json'));
    /**
     * @param {string} name
     * @param {string} fromDir каталог, из которого пакет резолвится
     * @returns {string} физический каталог пакета
     */
    const packageDir = (name, fromDir) => {
      const requireFrom = createRequire(join(fromDir, 'package.json'));
      return dirname(requireFrom.resolve(`${name}/package.json`));
    };
    const cliDir = dirname(requireFromRoot.resolve('@graphql-codegen/cli/package.json'));
    const presetDir = packageDir('@graphql-codegen/client-preset', root);
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    /**
     * @param {string} target
     * @param {string} path
     */
    const linkPackage = (target, path) => {
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync(target, path, linkType);
    };
    linkPackage(cliDir, join(codegenProject, 'node_modules', '@graphql-codegen', 'cli'));
    linkPackage(
      presetDir,
      join(codegenProject, 'node_modules', '@graphql-codegen', 'client-preset'),
    );
    linkPackage(
      dirname(requireFromRoot.resolve('graphql')),
      join(codegenProject, 'node_modules', 'graphql'),
    );
    linkPackage(
      packageDir('@graphql-typed-document-node/core', presetDir),
      join(codegenProject, 'node_modules', '@graphql-typed-document-node', 'core'),
    );
    mustSucceed(
      'graphql-codegen (consumer)',
      spawnSync(
        process.execPath,
        [
          join('node_modules', '@graphql-codegen', 'cli', 'esm', 'bin.js'),
          '--config',
          'codegen.ts',
        ],
        { cwd: codegenProject, encoding: 'utf8' },
      ),
      codegenProject,
    );
    console.log('consumer codegen: ok');
    mustSucceed(
      'tsc --noEmit (consumer codegen)',
      spawnSync(process.execPath, [tscEntry, '--project', codegenProject], { encoding: 'utf8' }),
      codegenProject,
    );
    console.log('consumer typed request against generated document: ok');

    console.log('pack-smoke: ok');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

// Сравнение по реальным путям с обеих сторон: скрипт может быть вызван через
// junction/симлинк, а ESM-загрузчик сохраняет регистр буквы диска из argv[1].
function invokedAsScript() {
  if (process.argv[1] === undefined) {
    return false;
  }
  try {
    return (
      realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))
    );
  } catch {
    // argv[1] не читается как путь к файлу — скриптом не является
    return false;
  }
}

if (invokedAsScript()) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.stack : String(error));
    process.exitCode = 1;
  }
}
