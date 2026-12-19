import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const storeUrl = pathToFileURL(path.join(repoRoot, 'server/store.js')).href;
const authUrl = pathToFileURL(path.join(repoRoot, 'server/auth.js')).href;

function runBoot(envName, envValue) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-env-test-'));
  const script = `
    import { ensureSecrets, getState } from ${JSON.stringify(storeUrl)};
    import { verifyPassword } from ${JSON.stringify(authUrl)};
    const s = ensureSecrets();
    console.log(JSON.stringify({
      initialized: Boolean(s.owner),
      matches: verifyPassword('owner-env-pass-1', s.owner && s.owner.passwordHash),
    }));
  `;
  const env = { ...process.env, DATA_DIR: dataDir, OWNER_PASSWORD: '', OWNER_PASSWORD_HASH: '' };
  delete env.SESSION_SECRET;
  env[envName] = envValue;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim().split('\n').pop());
}

test('OWNER_PASSWORD initializes the owner on a fresh data directory', () => {
  const out = runBoot('OWNER_PASSWORD', 'owner-env-pass-1');
  assert.equal(out.initialized, true);
  assert.equal(out.matches, true);
});

test('OWNER_PASSWORD_HASH initializes the owner without storing the plaintext password', () => {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync('owner-env-pass-1', salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  const out = runBoot('OWNER_PASSWORD_HASH', `scrypt:${salt}:${hash}`);
  assert.equal(out.initialized, true);
  assert.equal(out.matches, true);
});
