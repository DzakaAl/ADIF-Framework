import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { reviewCommit } from '../src/runtime/commit.mjs';

const token = 'gh' + 'p_' + 'a1B2c3D4'.repeat(5);
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adif-commit-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, encoding: 'utf8' });
  const put = (name, body) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), body); };
  git('init', '-q'); put('a.js', 'const a = 1;\nconsole.log(a);\n'); git('add', '.'); git('commit', '-qm', 'x');
  return { dir, git, put };
}

test('ignores other commands and clean commits', () => {
  const r = repo();
  r.put('a.js', 'const a = 2;\nconsole.log(a);\n');
  r.git('add', '.');
  assert.deepEqual(reviewCommit('git status', r.dir), { secrets: [], debug: [] });
  assert.deepEqual(reviewCommit('git commit -m x', r.dir), { secrets: [], debug: [] });
  assert.deepEqual(reviewCommit('git commit -m x', os.tmpdir()), { secrets: [], debug: [] });
});

test('finds staged secrets and env files without repeating the value', () => {
  const r = repo();
  r.put('config.js', `export const t = "${token}";\n`); r.put('.env', 'A=1'); r.put('.env.example', 'A=');
  r.git('add', '-f', '.');
  const { secrets } = reviewCommit('git commit -m x', r.dir);
  assert.equal(secrets.length, 2);
  assert.ok(!secrets.join().includes(token));
  assert.match(secrets.join(), /config\.js:1/);
});

test('sees files staged by the same command, limited to the named paths', () => {
  const r = repo();
  r.put('new file.js', 'debugger;\n'); r.put('b.php', '<?php\ndd($x);\n');
  assert.deepEqual(reviewCommit('git add -A && git commit -m x', r.dir).debug.sort(), ['b.php:2 dd()', 'new file.js:1 debugger']);
  assert.deepEqual(reviewCommit('git add b.php && git commit -m x', r.dir).debug, ['b.php:2 dd()']);
  assert.deepEqual(reviewCommit('git commit -m x', r.dir).debug, []);
  const parent = path.dirname(r.dir);
  assert.equal(reviewCommit(`cd ${path.basename(r.dir)} && git add . && git commit -m x`, parent).debug.length, 2);
  assert.equal(reviewCommit(`git -C ${r.dir} add . ; git -C ${r.dir} commit -m x`, parent).debug.length, 2);
});

test('commit -a covers tracked changes', () => {
  const r = repo();
  r.put('a.js', 'const a = 1;\nconsole.log(a);\nconsole.log("again");\n');
  assert.deepEqual(reviewCommit('git commit -am x', r.dir).debug, ['a.js:3 console.log']);
});

test('tests, scripts, comments and build output may contain debug calls', () => {
  const r = repo();
  for (const f of ['a.test.js', 'scripts/x.js', 'dist/x.js', 'tests/T.php', 'bin/x.mjs']) r.put(f, 'console.log(1);dd(1);\n');
  r.put('c.js', '// console.log(1)\nadd(1);\n');
  r.git('add', '.');
  assert.deepEqual(reviewCommit('git commit -m x', r.dir).debug, []);
});
