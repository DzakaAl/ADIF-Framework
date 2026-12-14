import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const hook = path.resolve('src/runtime/hook.mjs');
const token = 'gh' + 'p_' + 'a1B2c3D4'.repeat(5);
function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adif-flow-'));
  const repo = path.join(base, 'work', 'app');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const send = (event, { session = 's1', cwd = repo, agent = 'claude' } = {}) => {
    const r = spawnSync(process.execPath, [hook, agent], { encoding: 'utf8', input: JSON.stringify({ session_id: session, cwd, ...event }), env: { ...process.env, ADIF_HOME: path.join(base, 'adif') } });
    assert.equal(r.status, 0);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  return { base, repo, send, context: (e, o) => send(e, o)?.hookSpecificOutput?.additionalContext ?? '' };
}
const ask = (prompt) => ({ hook_event_name: 'UserPromptSubmit', prompt });
const edit = (file) => ({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: file } });
const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
const start = (source) => ({ hook_event_name: 'SessionStart', source });
const stop = (message) => ({ hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: message });

test('prompts with a credential are blocked without repeating or storing it', () => {
  const { base, send } = setup();
  const out = send(ask(`pakai ${token}`));
  assert.equal(out.decision, 'block');
  assert.ok(!JSON.stringify(out).includes(token));
  assert.equal(send(ask('lanjutkan')), null);
  assert.equal(send(ask(`pakai ${token} adif:allow`)), null);
  const stored = fs.readdirSync(path.join(base, 'adif', 'state')).map((f) => fs.readFileSync(path.join(base, 'adif', 'state', f), 'utf8')).join();
  assert.ok(!stored.includes(token));
});

test('a working session leaves a note that the next session receives', () => {
  const { base, repo, send, context } = setup();
  send(ask('perbaiki login'));
  send(edit(path.join(repo, 'a.go')));
  send(stop(`Login selesai. Belum dites. ${token}`));
  const note = context(start('startup'), { session: 's2' });
  assert.match(note, /perbaiki login[\s\S]*Login selesai[\s\S]*automated checks/);
  assert.ok(!note.includes(token));
  assert.match(context(start('clear'), { session: 's3', cwd: path.join(base, 'work') }), /Login selesai/, 'from the parent folder');
  assert.equal(context(start('resume'), { session: 's2' }), '');
});

test('a session without edits does not replace the note', () => {
  const { repo, send, context } = setup();
  send(edit(path.join(repo, 'a.go')));
  send(stop('Pekerjaan penting'));
  send(stop('Cuma ngobrol'), { session: 's2' });
  assert.match(context(start('startup'), { session: 's3' }), /Pekerjaan penting/);
});

test('debug output stops a commit once, secrets need confirmation', () => {
  const { repo, send } = setup();
  fs.writeFileSync(path.join(repo, 'a.js'), 'console.log(1)\n');
  const commit = bash('git add a.js && git commit -m x');
  assert.equal(send(commit).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(send(commit), null);
  fs.writeFileSync(path.join(repo, 'a.js'), `x = "${token}"\n`);
  assert.equal(send(commit).hookSpecificOutput.permissionDecision, 'ask');
  assert.equal(send(commit, { agent: 'codex' }).hookSpecificOutput.permissionDecision, 'deny');
});

test('tests run through lerd count as a check', () => {
  const { repo, send } = setup();
  fs.writeFileSync(path.join(repo, 'go.mod'), '');
  send(edit(path.join(repo, 'a.go')));
  send({ hook_event_name: 'PostToolUse', tool_name: 'mcp__lerd__exec', tool_input: { action: 'vendor_run', bin: 'pest', args: [] } });
  assert.equal(send(stop('ok')), null);
});

test('a large conversation is mentioned once, and again after compaction', () => {
  const { base, send, context } = setup();
  const transcript = path.join(base, 't.jsonl');
  const line = (tokens, extra = {}) => `${JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 2, cache_read_input_tokens: tokens, cache_creation_input_tokens: 0 } }, ...extra })}\n`;
  const say = { ...ask('halo'), transcript_path: transcript };
  assert.equal(send(say), null, 'no transcript yet');
  fs.writeFileSync(transcript, line(150000) + line(900000, { isSidechain: true }));
  assert.equal(send(say), null);
  fs.appendFileSync(transcript, `${'x'.repeat(600000)}\n${line(250000)}{"type":"user"}\n`);
  assert.match(context(say), /250k tokens/);
  assert.equal(send(say), null);
  send(start('compact'));
  assert.match(context(say), /250k tokens/);
});
