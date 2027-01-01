// Стражи релиза: extractReleaseNotes берёт тело верхнего раздела CHANGELOG,
// tagExists ищет точный ref через подменный раннер gh; CLI прогоняется во
// временных каталогах, сети нет.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractReleaseNotes, runCli, tagExists } from '../../scripts/release-check.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));

const CHANGELOG = [
  '# Changelog',
  '',
  '## 0.2.0',
  'Added X.',
  '',
  '### Fixed',
  '- detail',
  '',
  '## 0.1.0',
  'Initial.',
  '',
].join('\n');

const NOTES_0_2_0 = 'Added X.\n\n### Fixed\n- detail';

test('extractReleaseNotes takes the body of the top version section only', () => {
  assert.equal(extractReleaseNotes(CHANGELOG, '0.2.0'), NOTES_0_2_0);
  assert.ok(!extractReleaseNotes(CHANGELOG, '0.2.0').includes('Initial.'));
});

test('extractReleaseNotes handles CRLF text', () => {
  assert.equal(extractReleaseNotes(CHANGELOG.replaceAll('\n', '\r\n'), '0.2.0'), NOTES_0_2_0);
});

test('extractReleaseNotes requires the top section to match the package version', () => {
  // 0.1.0 есть ниже по файлу, но совпадать обязан именно верхний раздел
  assert.throws(() => extractReleaseNotes(CHANGELOG, '0.1.0'), /0\.2\.0.*0\.1\.0/);
  assert.throws(() => extractReleaseNotes(CHANGELOG, '0.3.0'), /0\.2\.0.*0\.3\.0/);
});

test('extractReleaseNotes fails when the file has no version headings', () => {
  assert.throws(
    () => extractReleaseNotes('# Changelog\n\nNothing released yet.\n', '0.2.0'),
    /no version headings.*0\.2\.0/,
  );
});

test('extractReleaseNotes fails on an empty body', () => {
  assert.throws(() => extractReleaseNotes('## 0.2.0\n\n## 0.1.0\n', '0.2.0'), /empty/);
  assert.throws(() => extractReleaseNotes('## 0.2.0\n   \n\t\n## 0.1.0\n', '0.2.0'), /empty/);
});

test('extractReleaseNotes supports prerelease versions', () => {
  const text = '# Changelog\n\n## 0.2.0-rc.1\nRelease candidate.\n\n## 0.1.0\nInitial.\n';
  assert.equal(extractReleaseNotes(text, '0.2.0-rc.1'), 'Release candidate.');
});

test('extractReleaseNotes keeps the body across a deeper nested heading', () => {
  assert.equal(extractReleaseNotes(CHANGELOG, '0.2.0'), NOTES_0_2_0);
  assert.ok(extractReleaseNotes(CHANGELOG, '0.2.0').includes('### Fixed'));
});

type GhResult = { status: number | null; stdout: string; stderr: string };

function fakeGh(result: GhResult): {
  calls: readonly (readonly string[])[];
  run: (args: readonly string[]) => GhResult;
} {
  const calls: (readonly string[])[] = [];
  return {
    calls,
    run: (args) => {
      calls.push(args);
      return result;
    },
  };
}

test('tagExists finds an exact ref and queries the matching-refs endpoint', () => {
  const refs = [{ ref: 'refs/tags/v0.1.0-rc.1' }, { ref: 'refs/tags/v0.1.0' }];
  const fake = fakeGh({ status: 0, stdout: JSON.stringify(refs), stderr: '' });
  assert.equal(tagExists(fake.run, 'owner/repo', 'v0.1.0'), true);
  assert.deepEqual(fake.calls, [['api', 'repos/owner/repo/git/matching-refs/tags/v0.1.0']]);
});

test('tagExists ignores refs that only extend the searched tag as a prefix', () => {
  const refs = [{ ref: 'refs/tags/v0.1.0-rc.1' }, { ref: 'refs/tags/v0.1.0-beta' }];
  const fake = fakeGh({ status: 0, stdout: JSON.stringify(refs), stderr: '' });
  assert.equal(tagExists(fake.run, 'owner/repo', 'v0.1.0'), false);
});

test('tagExists returns false for an empty ref list', () => {
  const fake = fakeGh({ status: 0, stdout: '[]', stderr: '' });
  assert.equal(tagExists(fake.run, 'owner/repo', 'v0.1.0'), false);
});

test('tagExists throws on a non-zero gh exit code and on invalid JSON', () => {
  assert.throws(
    () => tagExists(() => ({ status: 1, stdout: '', stderr: 'boom' }), 'owner/repo', 'v0.1.0'),
    /boom/,
  );
  assert.throws(
    () => tagExists(() => ({ status: 0, stdout: 'not json', stderr: '' }), 'owner/repo', 'v0.1.0'),
    /invalid JSON/,
  );
});

test('tagExists encodes the tag for the API path', () => {
  const fake = fakeGh({ status: 0, stdout: '[]', stderr: '' });
  assert.equal(tagExists(fake.run, 'owner/repo', 'v0 1.0'), false);
  assert.deepEqual(fake.calls, [['api', 'repos/owner/repo/git/matching-refs/tags/v0%201.0']]);
});

function writeFixture(workDir: string, packageJson: string, changelog: string | undefined): void {
  writeFileSync(join(workDir, 'package.json'), packageJson);
  if (changelog !== undefined) {
    writeFileSync(join(workDir, 'CHANGELOG.md'), changelog);
  }
}

function runReleaseCheck(args: readonly string[], cwd: string = root) {
  return spawnSync(process.execPath, [join(root, 'scripts', 'release-check.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
  });
}

test('CLI writes the notes file and the version output line and exits 0', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), CHANGELOG);
    const out = join(workDir, 'out', 'RELEASE_NOTES.md');
    const ghOutput = join(workDir, 'github-output.env');
    const result = runReleaseCheck(['--root', workDir, '--out', out, '--github-output', ghOutput]);
    assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.equal(readFileSync(out, 'utf8'), `${NOTES_0_2_0}\n`);
    assert.equal(readFileSync(ghOutput, 'utf8'), 'version=0.2.0\n');
    assert.match(result.stdout, /release notes for v0\.2\.0/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI without --out prints the notes and defaults the root to cwd', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), CHANGELOG);
    const result = runReleaseCheck([], workDir);
    assert.equal(result.status, 0, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.ok(result.stdout.includes('Added X.'));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI exits 1 when the top CHANGELOG section differs from the package version', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.3.0' }), CHANGELOG);
    const result = runReleaseCheck(['--root', workDir]);
    assert.equal(result.status, 1, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /0\.2\.0/);
    assert.match(result.stderr, /0\.3\.0/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI exits 1 when the package version is not a strict semver', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: 'v0.2' }), CHANGELOG);
    const result = runReleaseCheck(['--root', workDir]);
    assert.equal(result.status, 1, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /semver/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI exits 2 when CHANGELOG.md is missing', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), undefined);
    const result = runReleaseCheck(['--root', workDir]);
    assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /CHANGELOG\.md/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI exits 2 on broken package.json', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, '{ not json', CHANGELOG);
    const result = runReleaseCheck(['--root', workDir]);
    assert.equal(result.status, 2, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /invalid JSON/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

function collectOutput(): {
  stdout: string[];
  stderr: string[];
  print: (message: string) => void;
  printError: (message: string) => void;
} {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    print: (message) => {
      stdout.push(message);
    },
    printError: (message) => {
      stderr.push(message);
    },
  };
}

test('runCli exits 1 when the tag already exists, fail-closed without spawning gh', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), CHANGELOG);
    const sink = collectOutput();
    const fake = fakeGh({
      status: 0,
      stdout: JSON.stringify([{ ref: 'refs/tags/v0.2.0' }]),
      stderr: '',
    });
    const code = runCli(['--root', workDir, '--repo', 'owner/repo'], {
      runGh: fake.run,
      print: sink.print,
      printError: sink.printError,
    });
    assert.equal(code, 1);
    assert.match(sink.stderr[0] ?? '', /tag v0\.2\.0 already exists/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('runCli exits 0 when the tag is absent and reads the injected root', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), CHANGELOG);
    const sink = collectOutput();
    const fake = fakeGh({ status: 0, stdout: '[]', stderr: '' });
    const code = runCli(['--repo', 'owner/repo'], {
      runGh: fake.run,
      root: workDir,
      print: sink.print,
      printError: sink.printError,
    });
    assert.equal(code, 0);
    assert.ok(sink.stdout[0]?.includes('Added X.'));
    assert.deepEqual(fake.calls, [['api', 'repos/owner/repo/git/matching-refs/tags/v0.2.0']]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('runCli exits 2 on a gh failure', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), CHANGELOG);
    const sink = collectOutput();
    const fake = fakeGh({ status: 1, stdout: '', stderr: 'boom' });
    const code = runCli(['--root', workDir, '--repo', 'owner/repo'], {
      runGh: fake.run,
      print: sink.print,
      printError: sink.printError,
    });
    assert.equal(code, 2);
    assert.match(sink.stderr[0] ?? '', /boom/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('runCli prints long gh diagnostics without truncating at the default limit', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.2.0' }), CHANGELOG);
    const sink = collectOutput();
    const reason = 'x'.repeat(400);
    const fake = fakeGh({ status: 1, stdout: '', stderr: reason });
    const code = runCli(['--root', workDir, '--repo', 'owner/repo'], {
      runGh: fake.run,
      print: sink.print,
      printError: sink.printError,
    });
    assert.equal(code, 2);
    assert.ok(sink.stderr[0]?.includes(reason), `stderr: ${sink.stderr.join('\n')}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI exits 1 when the version carries build metadata', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(workDir, JSON.stringify({ name: 'fixture', version: '0.1.0+build.1' }), CHANGELOG);
    const result = runReleaseCheck(['--root', workDir]);
    assert.equal(result.status, 1, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.match(result.stderr, /build metadata/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('CLI escapes control characters in the invalid version diagnostics', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(
      workDir,
      JSON.stringify({ name: 'fixture', version: '0.1.0\n::error::forged' }),
      CHANGELOG,
    );
    const result = runReleaseCheck(['--root', workDir]);
    assert.equal(result.status, 1, `stdout: ${result.stdout}\nstderr: ${result.stderr}`);
    assert.ok(result.stderr.includes('\\u{0A}'), `stderr: ${result.stderr}`);
    for (const line of result.stderr.split('\n')) {
      assert.ok(!line.startsWith('::error::'), `workflow command leaked: ${line}`);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('runCli escapes control characters of the version in diagnostics', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'shikimori-release-check-'));
  try {
    writeFixture(
      workDir,
      JSON.stringify({ name: 'fixture', version: '0.1.0\n::error::forged' }),
      CHANGELOG,
    );
    const sink = collectOutput();
    const code = runCli(['--root', workDir], { print: sink.print, printError: sink.printError });
    assert.equal(code, 1);
    assert.ok(sink.stderr[0]?.includes('\\u{0A}'), `stderr: ${sink.stderr.join('\n')}`);
    assert.ok(!sink.stderr.some((line) => line.startsWith('::error::')));
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
