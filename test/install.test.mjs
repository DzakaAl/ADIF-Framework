import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const bin = path.resolve('bin/adif.mjs');
function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'adif home-'));
  const at = (...p) => path.join(home, ...p);
  const write = (rel, body) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), body); };
  const read = (rel) => fs.readFileSync(at(rel), 'utf8');
  const run = (...args) => {
    const env = { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin' };
    const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { home, at, write, read, run };
}
const SETTINGS = '.claude/settings.json';
const original = '{\n    "theme": "dark",\n    "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "mine"}]}]}}\n';

test('install keeps existing settings, is idempotent, and uninstall restores exact bytes', () => {
  const s = sandbox();
  s.write(SETTINGS, original);
  s.write('.claude/CLAUDE.md', 'mine');
  const first = s.run('install');
  assert.equal(first.code, 0, first.out);
  const installed = s.read(SETTINGS);
  const json = JSON.parse(installed);
  assert.equal(json.theme, 'dark');
  assert.equal(json.hooks.Stop[0].hooks[0].command, 'mine');
  assert.equal(json.hooks.Stop.length, 2);
  assert.ok(s.read('.claude/rules/adif.md').includes('Managed by ADIF'));
  assert.equal(s.run('install').code, 0);
  assert.equal(s.read(SETTINGS), installed);
  assert.equal(s.run('doctor').code, 0);
  assert.equal(s.run('uninstall').code, 0);
  assert.equal(s.read(SETTINGS), original);
  assert.equal(s.read('.claude/CLAUDE.md'), 'mine');
  assert.ok(!fs.existsSync(s.at('.claude/rules')));
  assert.ok(!fs.existsSync(s.at('.adif/runtime')));
});

test('installed hook command runs through a shell from a home with spaces', () => {
  const s = sandbox();
  s.write(SETTINGS, '{}');
  s.run('install');
  const { command } = JSON.parse(s.read(SETTINGS)).hooks.PreToolUse[0].hooks[0];
  const r = spawnSync('sh', ['-c', command], { encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf ~' }, cwd: s.home }) });
  assert.match(r.stdout, /"ask"/);
});

test('uninstall keeps edits made after install', () => {
  const s = sandbox();
  s.write(SETTINGS, original);
  s.run('install');
  const json = JSON.parse(s.read(SETTINGS));
  json.model = 'x';
  s.write(SETTINGS, JSON.stringify(json));
  s.run('uninstall');
  const after = JSON.parse(s.read(SETTINGS));
  assert.deepEqual(after, { ...JSON.parse(original), model: 'x' });
});

test('missing settings file is created, then removed again', () => {
  const s = sandbox();
  fs.mkdirSync(s.at('.claude'));
  assert.equal(s.run('install').code, 0);
  s.run('uninstall');
  assert.deepEqual(fs.readdirSync(s.at('.claude')), []);
});

test('invalid or unexpected settings abort with nothing changed', () => {
  for (const bad of ['{ // comment\n}', '[]', '{"hooks": []}', '{"hooks": {"Stop": {}}}']) {
    const s = sandbox();
    s.write(SETTINGS, bad);
    const r = s.run('install');
    assert.equal(r.code, 1, bad);
    assert.equal(s.read(SETTINGS), bad);
    assert.ok(!fs.existsSync(s.at('.claude/rules/adif.md')));
    assert.ok(!fs.existsSync(s.at('.adif/runtime')));
  }
});

test('a foreign adif.md is never overwritten or deleted', () => {
  const s = sandbox();
  s.write('.claude/rules/adif.md', 'my own file');
  assert.equal(s.run('install').code, 1);
  s.run('uninstall');
  assert.equal(s.read('.claude/rules/adif.md'), 'my own file');
});

test('symlinked settings stay symlinks and keep their mode', () => {
  const s = sandbox();
  s.write('dotfiles/settings.json', '{}');
  fs.chmodSync(s.at('dotfiles/settings.json'), 0o600);
  fs.mkdirSync(s.at('.claude'));
  fs.symlinkSync(s.at('dotfiles/settings.json'), s.at(SETTINGS));
  s.run('install');
  assert.ok(fs.lstatSync(s.at(SETTINGS)).isSymbolicLink());
  assert.match(s.read('dotfiles/settings.json'), /adif/);
  assert.equal(fs.statSync(s.at('dotfiles/settings.json')).mode & 0o777, 0o600);
});

test('dry run changes nothing', () => {
  const s = sandbox();
  s.write(SETTINGS, original);
  assert.equal(s.run('install', '--dry-run').code, 0);
  assert.equal(s.read(SETTINGS), original);
  assert.ok(!fs.existsSync(s.at('.adif')));
});

test('experimental and unsupported agents are never installed by default', () => {
  const s = sandbox();
  s.write('.codex/AGENTS.md', 'mine\n');
  fs.mkdirSync(s.at('.cursor'));
  const r = s.run('install');
  assert.equal(r.code, 1);
  assert.equal(s.read('.codex/AGENTS.md'), 'mine\n');
  assert.deepEqual(fs.readdirSync(s.at('.cursor')), []);
  assert.equal(s.run('install', '--agent', 'cursor').code, 1);
  assert.equal(s.run('install', '--agent', 'nope').code, 1);
});

test('codex opt-in appends a block and uninstall restores the file', () => {
  const s = sandbox();
  s.write('.codex/AGENTS.md', 'mine\n');
  const r = s.run('install', '--agent', 'codex');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /trust/i);
  assert.ok(s.read('.codex/AGENTS.md').startsWith('mine\n'));
  assert.ok(JSON.parse(s.read('.codex/hooks.json')).hooks.PreToolUse);
  s.run('uninstall');
  assert.equal(s.read('.codex/AGENTS.md'), 'mine\n');
  assert.ok(!fs.existsSync(s.at('.codex/hooks.json')));
});

test('removing one agent keeps the runtime another agent needs', () => {
  const s = sandbox();
  s.write(SETTINGS, '{}');
  fs.mkdirSync(s.at('.codex'));
  s.run('install');
  s.run('install', '--agent', 'codex');
  s.run('uninstall', '--agent', 'codex');
  assert.equal(s.run('doctor').code, 0);
  assert.ok(fs.existsSync(s.at('.adif/runtime/hook.mjs')));
});

test('doctor reports a broken install', () => {
  const s = sandbox();
  s.write(SETTINGS, '{}');
  s.run('install');
  fs.rmSync(s.at('.adif/runtime/hook.mjs'));
  assert.equal(s.run('doctor').code, 1);
});

test('unknown commands fail and help works', () => {
  const s = sandbox();
  assert.equal(s.run('bogus').code, 1);
  assert.match(s.run('--help').out, /adif install/);
});
