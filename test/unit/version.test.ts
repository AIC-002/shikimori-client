import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { version } from '../../src/version.ts';

test('version matches package.json', () => {
  const packageJsonUrl = new URL('../../package.json', import.meta.url);
  const packageJson = JSON.parse(readFileSync(fileURLToPath(packageJsonUrl), 'utf8')) as {
    version: string;
  };
  assert.equal(version, packageJson.version);
});
