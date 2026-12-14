import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const bin = path.resolve('bin/adif.mjs');
function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'adif-team-'));
  const at = (...p) => path.join(home, ...p);
  for (const dir of ['.claude', '.codex', 'app']) fs.mkdirSync(at(dir));
  fs.writeFileSync(at('app/package.json'), '{"scripts":{"test":"x"}}');
  const env = { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin' };
  const run = (...args) => { const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout + r.stderr }; };
  const send = (event) => {
    const r = spawnSync(process.execPath, [path.resolve('src/runtime/hook.mjs'), 'claude'], { encoding: 'utf8', env, input: JSON.stringify({ session_id: 's', cwd: at('app'), ...event }) });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  return { home, at, run, send };
}
const has = (...p) => fs.existsSync(path.join(...p));

test('the orchestrator is off by default, and can be turned on and off', () => {
  const { at, run } = setup();
  run('install');
  assert.ok(!has(at('.claude/agents')));
  const on = run('enable', 'orchestrator');
  assert.equal(on.code, 0, on.out);
  const worker = fs.readFileSync(at('.claude/agents/adif-worker.md'), 'utf8');
  assert.match(worker, /^---\n[\s\S]*name: adif-worker\n[\s\S]*model: sonnet\n[\s\S]*tools: Read, [^\n]*Edit, Write\n---/);
  const qaTools = /^tools: (.*)$/m.exec(fs.readFileSync(at('.claude/agents/adif-qa.md'), 'utf8'))[1];
  assert.match(qaTools, /mcp__claude-in-chrome__\*/);
  assert.doesNotMatch(qaTools, /Edit|Write|Agent/);
  assert.match(fs.readFileSync(at('.claude/agents/adif-quick.md'), 'utf8'), /model: haiku/);
  assert.ok(fs.readFileSync(at('.claude/rules/adif-team.md'), 'utf8').includes(`${at('.adif/plans')}/`));
  assert.equal(run('doctor').code, 0);
  run('disable', 'orchestrator');
  assert.ok(!has(at('.claude/agents/adif-worker.md')) && !has(at('.claude/rules/adif-team.md')));
  assert.ok(has(at('.claude/rules/adif.md')));
});

test('uninstall removes the team but not the user\'s own agents', () => {
  const { at, run } = setup();
  run('install'); run('enable', 'orchestrator');
  fs.writeFileSync(at('.claude/agents/mine.md'), 'mine');
  run('uninstall');
  assert.deepEqual(fs.readdirSync(at('.claude/agents')), ['mine.md']);
});

test('a user agent with the same name blocks enabling and leaves it off', () => {
  const { at, run } = setup();
  run('install');
  fs.mkdirSync(at('.claude/agents'));
  fs.writeFileSync(at('.claude/agents/adif-qa.md'), 'mine');
  assert.equal(run('enable', 'orchestrator').code, 1);
  assert.equal(fs.readFileSync(at('.claude/agents/adif-qa.md'), 'utf8'), 'mine');
  assert.match(run('status').out, /orchestrator: off/);
  assert.ok(!has(at('.claude/rules/adif-team.md')));
});

test('codex receives agent files and the policy', () => {
  const { at, run } = setup();
  run('enable', 'orchestrator');
  run('install', '--agent', 'codex');
  assert.match(fs.readFileSync(at('.codex/agents/adif-worker.toml'), 'utf8'), /model = "gpt-6\.1-terra"/);
  assert.match(fs.readFileSync(at('.codex/AGENTS.md'), 'utf8'), /Team workflow/);
  run('uninstall');
  assert.ok(!has(at('.codex/agents')) && !has(at('.codex/AGENTS.md')));
});

test('only plan files are allowed without a prompt', () => {
  const { at, send } = setup();
  fs.mkdirSync(at('.adif/plans'), { recursive: true });
  const decide = (file, tool = 'Write') => send({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: file } })?.hookSpecificOutput?.permissionDecision;
  assert.equal(decide(at('.adif/plans/app-login.md')), 'allow');
  for (const file of [at('.adif/plans/../config.json'), at('.adif/plans/../x.md'), at('.adif/plans/x.sh'), at('.adif/plans/sub/x.md'), at('app/x.md'), 'x.md'])
    assert.equal(decide(file), undefined, file);
  fs.symlinkSync(at('app/package.json'), at('.adif/plans/link.md'));
  assert.equal(decide(at('.adif/plans/link.md')), undefined);
});

test('a worker cannot start without a saved plan', () => {
  const { at, send } = setup();
  const start = (type, prompt) => send({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { subagent_type: type, prompt } });
  const plan = at('.adif/plans/app-login.md');
  assert.equal(start('adif-worker', `Implement ${plan}`).hookSpecificOutput.permissionDecision, 'deny');
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, 'x');
  assert.equal(start('adif-worker', `Implement ${plan}.`), null);
  assert.equal(start('Explore', 'look around'), null);
});

test('members receive preferences, and the lead is not woken while they work', () => {
  const { at, send } = setup();
  fs.mkdirSync(at('.adif/preferences'), { recursive: true });
  fs.writeFileSync(at('.adif/preferences/general.md'), 'GENERAL');
  const member = { agent_id: 'a1', agent_type: 'adif-worker' };
  const stop = { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'x' };
  assert.match(send({ hook_event_name: 'SubagentStart', ...member }).hookSpecificOutput.additionalContext, /npm run test[\s\S]*GENERAL/);
  send({ hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: at('app/a.js') }, ...member });
  assert.equal(send(stop), null);
  send({ hook_event_name: 'SubagentStop', ...member });
  assert.equal(send(stop).decision, 'block');
});
