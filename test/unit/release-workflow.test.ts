// Текстовые стражи воркфлоу: пиннинг действий полным SHA с комментарием версии,
// минимальные permissions и отсутствие публикации в npm. Регулярки по тексту:
// prettier нормализует YAML в гейте, парсер и новые зависимости не нужны.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
const release = readFileSync(join(root, '.github', 'workflows', 'release.yml'), 'utf8');
const schemaCheck = readFileSync(join(root, '.github', 'workflows', 'schema-check.yml'), 'utf8');

// Политика GitHub sha_pinning_required отклоняет пиннинг по тегу
const USES_LINE = /^\s*(?:-\s+)?uses:\s+[\w.-]+\/[\w.-]+@[0-9a-f]{40}\s+#\s*v\d+(?:\.\d+)*\s*$/;

function usesLines(text: string): string[] {
  return text.split('\n').filter((line) => /^\s*(?:-\s+)?uses:/.test(line));
}

function permissionEntries(text: string): string[] {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === 'permissions:');
  assert.notEqual(start, -1, 'permissions: block is missing');
  const entries: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!/^ {2}\S/.test(line)) {
      break;
    }
    if (line.trimStart().startsWith('#')) {
      continue;
    }
    entries.push(line.trim());
  }
  return entries;
}

type BlockLine = { indent: number; text: string };

/** Строки блока «key:» глубже его отступа; пустые строки пропускаются. */
function blockLines(text: string, key: string): BlockLine[] {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === key);
  assert.notEqual(start, -1, `${key} block is missing`);
  const keyLine = lines[start] ?? '';
  const baseIndent = keyLine.length - keyLine.trimStart().length;
  const result: BlockLine[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent <= baseIndent) {
      break;
    }
    result.push({ indent, text: line.trim() });
  }
  return result;
}

/** Текст блока шага от «- name:» до следующего элемента списка того же уровня. */
function stepBlock(text: string, stepName: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  assert.notEqual(start, -1, `step "${stepName}" is missing`);
  const keyLine = lines[start] ?? '';
  const baseIndent = keyLine.length - keyLine.trimStart().length;
  const block: string[] = [];
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (
      index > start &&
      /^[ \t]*-[ \t]/.test(line) &&
      line.length - line.trimStart().length <= baseIndent
    ) {
      break;
    }
    block.push(line);
  }
  return block.join('\n');
}

test('every action in every workflow is pinned by a full SHA with a version comment', () => {
  for (const [name, text] of Object.entries({ ci, release, schemaCheck })) {
    const lines = usesLines(text);
    assert.ok(lines.length > 0, `${name}: no uses: lines found`);
    for (const line of lines) {
      assert.match(line, USES_LINE, `${name}: action is not pinned by SHA: ${line.trim()}`);
    }
  }
});

test('release.yml requests exactly the scopes the release needs', () => {
  assert.deepEqual(permissionEntries(release), [
    'contents: write',
    'id-token: write',
    'attestations: write',
  ]);
});

test('ci.yml and schema-check.yml do not request release scopes', () => {
  for (const text of [ci, schemaCheck]) {
    assert.doesNotMatch(text, /contents: write/);
    assert.doesNotMatch(text, /id-token/);
    assert.doesNotMatch(text, /attestations/);
    assert.doesNotMatch(text, /packages: write/);
  }
});

test('release.yml guards the branch, uses the release environment and the attest action', () => {
  assert.match(release, /^\s+environment: release$/m);
  assert.match(release, /cancel-in-progress: false/);
  assert.match(release, /persist-credentials: false/);
  assert.match(release, /GITHUB_REF/);
  assert.match(release, /refs\/heads\/main/);
  assert.match(release, /--target "\$GITHUB_SHA"/);
  assert.match(release, /actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6/);
});

test('no workflow uses pull_request_target', () => {
  for (const text of [ci, release, schemaCheck]) {
    assert.doesNotMatch(text, /pull_request_target/);
  }
});

test('release.yml does not publish to npm', () => {
  assert.doesNotMatch(release, /pnpm publish/);
  assert.doesNotMatch(release, /npm publish/);
});

test('release.yml triggers only on workflow_dispatch with a dry-run default of true', () => {
  const onEntries = blockLines(release, 'on:').filter((line) => line.indent === 2);
  assert.deepEqual(
    onEntries.map((line) => line.text),
    ['workflow_dispatch:'],
  );
  const dryRunProps = blockLines(release, 'dry_run:').map((line) => line.text);
  assert.ok(dryRunProps.includes('type: boolean'), `dry_run props: ${dryRunProps.join(', ')}`);
  assert.ok(dryRunProps.includes('default: true'), `dry_run props: ${dryRunProps.join(', ')}`);
});

test('both publish steps run only on workflow_dispatch with dry_run explicitly false', () => {
  const guard = "if: ${{ github.event_name == 'workflow_dispatch' && inputs.dry_run == false }}";
  const attest = stepBlock(release, 'Build attestation');
  const tagAndRelease = stepBlock(release, 'Tag and release');
  assert.ok(attest.includes(guard), 'Build attestation: wrong or missing if: guard');
  assert.ok(tagAndRelease.includes(guard), 'Tag and release: wrong or missing if: guard');
  // в остальных шагах dry_run не упоминается
  const rest = release.replace(attest, '').replace(tagAndRelease, '');
  assert.doesNotMatch(rest, /if:.*dry_run/);
  const dryRunIfs = release
    .split('\n')
    .filter((line) => line.trim().startsWith('if:') && line.includes('dry_run'));
  assert.equal(dryRunIfs.length, 2, `if: guards found: ${dryRunIfs.length}`);
  assert.doesNotMatch(release, /!inputs\.dry_run/);
});

test('permissions blocks exist only at the top level of each workflow', () => {
  for (const text of [ci, release, schemaCheck]) {
    assert.doesNotMatch(text, /^[ \t]+permissions:/m);
  }
});

test('release.yml blocks the build on a critical audit advisory before the install', () => {
  const auditIndex = release.indexOf('pnpm audit --audit-level=critical');
  const installIndex = release.indexOf('pnpm install --frozen-lockfile');
  assert.notEqual(auditIndex, -1, 'no pnpm audit step');
  assert.notEqual(installIndex, -1, 'no pnpm install step');
  assert.ok(auditIndex < installIndex, 'audit must run before install');
});

test('release.yml rechecks the tag guards right before gh release create', () => {
  const firstReleaseCheck = release.indexOf('release-check.mjs');
  const secondReleaseCheck = release.indexOf('release-check.mjs', firstReleaseCheck + 1);
  const createIndex = release.indexOf('gh release create');
  assert.notEqual(secondReleaseCheck, -1, 'no second release-check.mjs invocation');
  assert.notEqual(createIndex, -1, 'no gh release create');
  assert.ok(
    secondReleaseCheck < createIndex,
    'release-check.mjs must run again before gh release create',
  );
});

/** Блоки шагов job: элемент списка с отступом 6 («      - »); комментарии между шагами не считаются. */
function stepBlocks(text: string): string[] {
  const blocks: string[][] = [];
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('#')) {
      continue;
    }
    if (/^ {6}-[ \t]/.test(line)) {
      blocks.push([]);
    }
    const current = blocks.at(-1);
    if (current !== undefined) {
      current.push(line);
    }
  }
  return blocks.map((block) => block.join('\n'));
}

// GitHub отклоняет файл целиком: контексты runner, steps, env и job существуют только
// внутри шагов, в env на уровне job их подставить нельзя
test('release.yml uses step-only contexts only inside steps', () => {
  for (const line of release.split('\n')) {
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trimStart();
    // строка-элемент шага («- run: …») — уже внутри шага, комментарий — не выражение
    const outsideSteps = indent < 8 && !trimmed.startsWith('- ') && !trimmed.startsWith('#');
    if (outsideSteps) {
      assert.doesNotMatch(
        line,
        /\$\{\{[^}]*\b(?:runner|steps|env|job)\./,
        `step-only context outside a step: ${line.trim()}`,
      );
    }
  }
});

test('every step that relies on RELEASE_DIR declares it in its own env', () => {
  const declaration = 'RELEASE_DIR: ${{ runner.temp }}/release';
  const steps = stepBlocks(release);
  assert.ok(steps.length >= 5, `steps parsed: ${steps.length}`);
  const relying = steps.filter((block) => block.includes('RELEASE_DIR'));
  assert.ok(relying.length >= 3, `steps using RELEASE_DIR: ${relying.length}`);
  for (const block of relying) {
    assert.ok(block.includes(declaration), `step without RELEASE_DIR in env:\n${block}`);
  }
});
