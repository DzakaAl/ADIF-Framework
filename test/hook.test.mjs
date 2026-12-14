import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const hook = path.resolve('src/runtime/hook.mjs');
const setup = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adif-hook-'));
  const cwd = path.join(base, 'project');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"scripts":{"test":"x"}}');
  return (event, agent = 'claude') => {
    const input = typeof event === 'string' ? event : JSON.stringify({ session_id: 's1', cwd, ...event });
    const run = spawnSync(process.execPath, [hook, agent], { input, encoding: 'utf8', env: { ...process.env, ADIF_HOME: path.join(base, 'adif') } });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout ? JSON.parse(run.stdout) : null;
  };
};
const edit = (file) => ({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } });
const ran = (command) => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command } });
const stop = { hook_event_name: 'Stop', stop_hook_active: false };

test('SessionStart injects the project scan', () => {
  const out = setup()({ hook_event_name: 'SessionStart' });
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(out.hookSpecificOutput.additionalContext, /npm run test/);
});

test('PreToolUse asks in Claude and denies in Codex', () => {
  const send = setup();
  const event = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push --force' } };
  assert.equal(send(event).hookSpecificOutput.permissionDecision, 'ask');
  const codex = send(event, 'codex').hookSpecificOutput;
  assert.equal(codex.permissionDecision, 'deny');
  assert.match(codex.permissionDecisionReason, /run it themselves/);
  assert.equal(send({ ...event, tool_input: { command: 'git status' } }), null);
});

test('Stop reminds once after an unchecked code change', () => {
  const send = setup();
  assert.equal(send(stop), null);
  send(edit('a.js'));
  assert.equal(send({ ...stop, stop_hook_active: true }), null);
  const out = send(stop);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /npm run test/);
  assert.equal(send(stop), null);
});

test('a check clears the reminder, and a later change raises it again', () => {
  const send = setup();
  send(edit('a.js'));
  send(ran('npm test -- --run 2>&1 | tail'));
  assert.equal(send(stop), null);
  send(edit('b.ts'));
  assert.equal(send(stop).decision, 'block');
});

test('mentioning a check is not running it', () => {
  const send = setup();
  send(edit('a.js'));
  send(ran('echo "npm test"'));
  assert.equal(send(stop).decision, 'block');
});

test('documentation edits need no check, and Codex patches count as code', () => {
  const send = setup();
  send(edit('README.md'));
  assert.equal(send(stop), null);
  send({ hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/a.py\n' } }, 'codex');
  assert.equal(send(stop, 'codex').decision, 'block');
});

test('broken input fails open and silent', () => {
  const send = setup();
  for (const bad of ['', 'not json', 'null', '{}', '{"hook_event_name":"PreToolUse"}']) assert.equal(send(bad), null);
});
