import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectUi } from '../src/runtime/preferences.mjs';

const hook = path.resolve('src/runtime/hook.mjs');
function workspace(prefs = { 'general.md': 'GENERAL', 'ui.md': 'MODERN', 'ui-bagisto.md': 'BAGISTO', 'ui-app.md': 'APP' }) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adif-prefs-'));
  const put = (rel, body = '') => { fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); fs.writeFileSync(path.join(base, rel), body); };
  put('work/shop/.git/HEAD'); put('work/shop/composer.json', '{}'); put('work/shop/packages/Webkul/Shop/package.json', '{}');
  put('work/landing/.git/HEAD'); put('work/landing/package.json', '{"scripts":{"test":"x"}}'); put('work/landing/DESIGN.md', 'x');
  put('work/player/.git/HEAD'); put('work/player/Cargo.toml'); put('work/player/ui/package.json', '{}');
  for (const [name, body] of Object.entries(prefs)) put(`adif/preferences/${name}`, body);
  const at = (...p) => path.join(base, 'work', ...p);
  const send = (event, cwd = at('landing')) => {
    const r = spawnSync(process.execPath, [hook, 'claude'], { encoding: 'utf8', input: JSON.stringify({ session_id: 's', cwd, ...event }), env: { ...process.env, ADIF_HOME: path.join(base, 'adif') } });
    assert.equal(r.status, 0);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  const context = (event, cwd) => send(event, cwd)?.hookSpecificOutput?.additionalContext ?? '';
  return { at, send, context };
}
const start = { hook_event_name: 'SessionStart' };
const touch = (file, tool = 'Read') => ({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: file } });
const done = (tool, input) => ({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input: input });
const stop = { hook_event_name: 'Stop', stop_hook_active: false };

test('detectUi recognises each kind, including nested packages', () => {
  const { at } = workspace();
  assert.equal(detectUi(at('shop')), 'bagisto');
  assert.equal(detectUi(at('shop/packages/Webkul/Shop')), 'bagisto');
  assert.equal(detectUi(at('player/ui')), 'app');
  assert.equal(detectUi(at('landing')), 'web');
  assert.equal(detectUi(at()), null, 'a parent folder with a Bagisto project is ambiguous');
});

test('SessionStart loads general preferences and only the matching UI style', () => {
  const w = workspace();
  const shop = w.context(start, w.at('shop'));
  assert.match(shop, /GENERAL[\s\S]*BAGISTO/);
  assert.doesNotMatch(shop, /MODERN/);
  const landing = w.context(start, w.at('landing'));
  assert.match(landing, /MODERN/);
  assert.match(landing, /DESIGN\.md/);
  const parent = w.context(start, w.at());
  assert.match(parent, /GENERAL/);
  assert.doesNotMatch(parent, /MODERN|BAGISTO/);
});

test('from a parent folder, style follows the touched UI file and is sent once', () => {
  const w = workspace();
  w.context(start, w.at());
  const blade = touch(w.at('shop/packages/Webkul/Shop/a.blade.php'));
  assert.match(w.context(blade, w.at()), /BAGISTO/);
  assert.equal(w.send(blade, w.at()), null);
  assert.match(w.context(touch(w.at('landing/page.tsx'), 'Edit'), w.at()), /MODERN/);
  assert.equal(w.send(touch(w.at('shop/a.php')), w.at()), null);
});

test('without preference files nothing extra is added', () => {
  const w = workspace({});
  assert.doesNotMatch(w.context(start), /preferences/);
  assert.equal(w.send(touch(w.at('landing/page.tsx'))), null);
});

test('oversized preferences are cut below the hook output limit', () => {
  const w = workspace({ 'general.md': 'x'.repeat(20000), 'ui.md': 'y'.repeat(20000) });
  assert.ok(w.context(start).length < 10000);
});

test('UI changes need a browser check in addition to tests', () => {
  const w = workspace();
  w.send(done('Edit', { file_path: w.at('landing/page.tsx') }));
  w.send(done('Bash', { command: 'npm test' }));
  const out = w.send(stop);
  assert.match(out.reason, /browser/);
  assert.doesNotMatch(out.reason, /npm run test/);
  assert.equal(w.send(stop), null);
});

test('a browser check clears only the UI reminder', () => {
  const w = workspace();
  w.send(done('Edit', { file_path: w.at('landing/page.tsx') }));
  w.send(done('mcp__claude-in-chrome__computer', { action: 'screenshot' }));
  const out = w.send(stop);
  assert.match(out.reason, /npm run test/);
  assert.doesNotMatch(out.reason, /browser/);
});

test('styles count as UI changes, UI tests do not', () => {
  const w = workspace();
  w.send(done('Edit', { file_path: w.at('landing/page.test.tsx') }));
  assert.doesNotMatch(w.send(stop).reason, /browser/);
  const other = workspace();
  other.send(done('Edit', { file_path: other.at('landing/app.css') }));
  assert.match(other.send(stop).reason, /browser/);
});
