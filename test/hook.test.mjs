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
  const send = (event, agent = 'claude') => {
    const input = typeof event === 'string' ? event : JSON.stringify({ session_id: 's1', cwd, ...event });
    const run = spawnSync(process.execPath, [hook, agent], { input, encoding: 'utf8', env: { ...process.env, ADIF_HOME: path.join(base, 'adif') } });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout ? JSON.parse(run.stdout) : null;
  };
  send.home = path.join(base, 'adif');
  send.transcript = path.join(base, 'transcript.jsonl');
  return send;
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

const merging = (send, command) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, transcript_path: send.transcript });
const teamOn = (send) => { fs.mkdirSync(send.home, { recursive: true }); fs.writeFileSync(path.join(send.home, 'config.json'), '{"orchestrator":true}'); };
const later = () => new Date(Date.now() + 1000).toISOString();
const call = (id) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Agent', input: {} }] } }) + '\n';
const result = (id, text) => JSON.stringify({ type: 'user', timestamp: later(), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } }) + '\n';
const verdict = (text, id = 'a1') => call(id) + result(id, text);
const gate = (transcript, command = 'git merge feature-x') => {
  const send = setup();
  teamOn(send);
  send(edit('a.js'));
  fs.writeFileSync(send.transcript, transcript);
  return merging(send, command);
};

test('merge gate reminds once when the team is on, code changed and QA has not passed', () => {
  const send = setup();
  teamOn(send);
  send(edit('a.js'));
  const out = merging(send, 'git merge feature-x');
  assert.match(out.hookSpecificOutput.additionalContext, /Verdict: PASS/);
  assert.equal(merging(send, 'gh pr create --fill'), null);
  send(edit('b.js'));
  assert.ok(merging(send, 'git push origin main'));
});

test('merge gate is silent after a QA PASS, with the team off, and for other commands', () => {
  const off = setup();
  off(edit('a.js'));
  assert.equal(merging(off, 'git merge feature-x'), null);
  for (const command of ['git push origin feature-x', 'git status', 'git merge --abort', 'git merge-base a b', 'git mergetool']) assert.equal(gate('', command), null);
  assert.equal(gate(verdict('Report\nVerdict: PASS\n- ok')), null);
  assert.equal(gate(verdict('**Verdict:** PASS.')), null);
});

test('only an exact, last PASS from a member report counts', () => {
  for (const text of ['Verdict: PASS with gaps', 'Verdict: PASS-ish', 'Verdict: PASS / FAIL / INCOMPLETE', 'Verdict: PASS or FAIL', 'Verdict: INCOMPLETE'])
    assert.ok(gate(verdict(text)), text);
  assert.ok(gate(verdict('Verdict: PASS', 'a1') + verdict('Verdict: FAIL', 'a2')));
  assert.equal(gate(verdict('Verdict: FAIL', 'a1') + verdict('Verdict: PASS', 'a2')), null);
  const read = JSON.stringify({ type: 'user', timestamp: later(), message: { content: [{ type: 'tool_result', tool_use_id: 'r1', content: 'Verdict: PASS' }] } }) + '\n';
  assert.ok(gate(read));
});

test('merge gate recognises pushes to shared branches and continued merges', () => {
  for (const command of ['git push origin main --force', 'git push origin HEAD:refs/heads/main', 'git push origin +staging', 'git merge --continue', 'gh pr create --fill']) assert.ok(gate('', command), command);
});

test('a bare push is judged by the current branch', () => {
  const send = setup();
  teamOn(send);
  send(edit('a.js'));
  const cwd = path.join(path.dirname(send.home), 'project');
  const git = (...args) => spawnSync('git', args, { cwd });
  git('init', '-b', 'main');
  assert.ok(merging(send, 'git push'));
  send(edit('b.js'));
  git('checkout', '-b', 'feature');
  assert.equal(merging(send, 'git push'), null);
});
