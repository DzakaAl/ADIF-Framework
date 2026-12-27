import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const hook = path.resolve('src/runtime/hook.mjs');
export const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A home folder outside the system's temporary folder rules: HOME points to it.
export function setup(agent = 'claude') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'adif-created-')));
  const cwd = path.join(home, 'work', 'app');
  fs.mkdirSync(cwd, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, ADIF_HOME: path.join(home, '.adif') };
  let count = 0;
  const send = (event, as = agent) => {
    const run = spawnSync(process.execPath, [hook, as], { input: JSON.stringify({ session_id: 's1', cwd, ...event }), encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout ? JSON.parse(run.stdout) : null;
  };
  const at = (...parts) => path.join(home, ...parts);
  const decide = (command, as) => send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }, as)?.hookSpecificOutput?.permissionDecision ?? null;
  // Runs a call the way an agent does: hook, command, hook.
  const call = (tool_name, tool_input, act, { end = 'PostToolUse', ...extra } = {}) => {
    const base = { tool_name, tool_input, tool_use_id: `t${++count}`, ...extra };
    send({ hook_event_name: 'PreToolUse', ...base });
    act();
    if (end) send({ hook_event_name: end, ...base });
  };
  const bash = (command, options = {}) => call('Bash', { command, ...options.input }, () => spawnSync('bash', ['-c', command], { cwd, env }), options);
  // What the user does happens clearly outside any call.
  const user = (act) => { pause(60); act(); pause(60); };
  return { home, cwd, at, env, send, decide, call, bash, user };
}
