import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packagesIn, reviewPackages } from '../src/runtime/packages.mjs';

const names = (command) => packagesIn(command).map((p) => `${p.system}:${p.name}${p.version ? `@${p.version}` : ''}`);

test('reads packages from install commands', () => {
  assert.deepEqual(names('npm i -D zod@3.1.0 @types/node react@^18'), ['npm:zod@3.1.0', 'npm:@types/node', 'npm:react']);
  assert.deepEqual(names('cd x && pnpm --version; pnpm add -w lodash'), ['npm:lodash']);
  assert.deepEqual(names('python3 -m pip install "requests[socks]==2.31.0" flask>=2'), ['pypi:requests@2.31.0', 'pypi:flask']);
  assert.deepEqual(names('composer require laravel/pint:^1.0 --dev'), ['packagist:laravel/pint']);
  assert.deepEqual(names('cargo add serde --features derive'), ['cargo:serde']);
});

test('ignores plain installs, local paths and text', () => {
  for (const c of ['npm install', 'npm ci', 'pip install -r requirements.txt', 'npm i ./local ../x file:../y git+https://a/b', 'composer install', 'echo "npm i evil"', 'npm run add foo'])
    assert.deepEqual(names(c), [], c);
});

function fakeNetwork(t, routes) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(String(url) + (options.body ?? ''));
    const hit = Object.entries(routes).find(([part]) => String(url).includes(part));
    if (!hit) return new Response('', { status: 404 });
    if (hit[1] instanceof Error) throw hit[1];
    return Response.json(hit[1]);
  });
  return calls;
}
const old = '2015-01-01T00:00:00Z';
const version = (extra = {}) => ({ versions: [{ versionKey: { version: '1.0.0' }, isDefault: true, publishedAt: old, ...extra }] });

test('reports vulnerabilities, deprecation, license and staleness', async (t) => {
  fakeNetwork(t, { 'osv.dev': { vulns: [{ id: 'GHSA-1' }] }, '/versions/': { licenses: ['AGPL-3.0'] }, 'deps.dev': version({ isDeprecated: true }) });
  const { problems, notes } = await reviewPackages('npm i thing', os.tmpdir());
  assert.match(problems.join('\n'), /GHSA-1[\s\S]*deprecated/);
  assert.match(notes.join('\n'), /three years[\s\S]*copyleft/);
});

test('reports unknown names and malware', async (t) => {
  fakeNetwork(t, {});
  assert.match((await reviewPackages('npm i made-up', os.tmpdir())).problems[0], /not found/);
  t.mock.restoreAll();
  fakeNetwork(t, { 'osv.dev': { vulns: [{ id: 'MAL-1' }] }, '/versions/': { licenses: ['MIT'] }, 'deps.dev': version() });
  assert.match((await reviewPackages('npm i bad', os.tmpdir())).problems[0], /MALWARE/);
});

test('being offline is reported, not treated as a problem', async (t) => {
  fakeNetwork(t, { 'deps.dev': new Error('offline') });
  assert.deepEqual(await reviewPackages('npm i zod', os.tmpdir()), { problems: [], notes: ['zod could not be checked'] });
});

test('names from private registries are never sent', async (t) => {
  const calls = fakeNetwork(t, {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adif-npmrc-'));
  fs.writeFileSync(path.join(dir, '.npmrc'), '@corp:registry=https://npm.corp.example/\n');
  const { notes } = await reviewPackages('npm i @corp/secret-project', dir);
  assert.deepEqual(calls, []);
  assert.match(notes[0], /not checked/);
});
