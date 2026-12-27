import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const bin = path.resolve('bin/adif.mjs');
function sandbox() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'adif agents-'));
  const at = (...p) => path.join(home, ...p);
  const stub = at('graphify');
  fs.writeFileSync(stub, '#!/bin/sh\necho "graphify 9.9.9"\n', { mode: 0o755 });
  const env = { HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', ADIF_GRAPHIFY_BIN: stub };
  const write = (rel, body) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), body); };
  const read = (rel) => fs.readFileSync(at(rel), 'utf8');
  for (const dir of ['.gemini', '.config/opencode']) fs.mkdirSync(at(dir), { recursive: true });
  const run = (...args) => { const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', env }); return { code: r.status, out: r.stdout + r.stderr }; };
  const hook = (agent, event) => {
    const r = spawnSync(process.execPath, [at('.adif/runtime/hook.mjs'), agent], { encoding: 'utf8', env, input: typeof event === 'string' ? event : JSON.stringify(event) });
    return { code: r.status, out: r.stdout };
  };
  return { home, at, write, read, run, hook };
}

const AGY = '.gemini/config';
const hooksOriginal = '{\n    "mine": {"Stop": [{"command": "x"}]}\n}\n';

test('antigravity: install keeps other hooks, is idempotent, and uninstall restores exact bytes', () => {
  const s = sandbox();
  s.write(`${AGY}/hooks.json`, hooksOriginal);
  assert.equal(s.run('install', '--agent', 'antigravity').code, 0);
  const installed = s.read(`${AGY}/hooks.json`);
  const json = JSON.parse(installed);
  assert.deepEqual(json.mine, { Stop: [{ command: 'x' }] });
  assert.deepEqual(Object.keys(json.adif), ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']);
  assert.equal(json.adif.PreToolUse[0].hooks[0].timeout, 30);
  assert.match(s.read(`${AGY}/rules/adif.md`), /trigger: always_on/);
  assert.equal(s.run('install', '--agent', 'antigravity').code, 0);
  assert.equal(s.read(`${AGY}/hooks.json`), installed);
  assert.equal(s.run('doctor').code, 0);
  assert.equal(s.run('uninstall').code, 0);
  assert.equal(s.read(`${AGY}/hooks.json`), hooksOriginal);
  assert.ok(!fs.existsSync(s.at(`${AGY}/rules`)));
});

test('antigravity: a missing hooks.json is created and removed, and doctor reports damage', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  fs.rmSync(s.at(`${AGY}/rules/adif.md`));
  const broken = s.run('doctor');
  assert.equal(broken.code, 1);
  assert.match(broken.out, /rules file is missing/);
  s.run('install');
  const json = JSON.parse(s.read(`${AGY}/hooks.json`));
  delete json.adif.Stop;
  s.write(`${AGY}/hooks.json`, JSON.stringify(json));
  assert.match(s.run('doctor').out, /hooks are missing/);
  s.run('install');
  s.run('uninstall');
  assert.ok(!fs.existsSync(s.at(`${AGY}/hooks.json`)));
});

test('antigravity: malformed or unexpected hooks.json aborts with nothing changed', () => {
  for (const bad of ['{ nope', '[]']) {
    const s = sandbox();
    s.write(`${AGY}/hooks.json`, bad);
    const r = s.run('install', '--agent', 'antigravity');
    assert.equal(r.code, 1, bad);
    assert.equal(s.read(`${AGY}/hooks.json`), bad);
    assert.ok(!fs.existsSync(s.at(`${AGY}/rules`)));
  }
});

test('antigravity: uninstall keeps other hooks added after install', () => {
  const s = sandbox();
  s.write(`${AGY}/hooks.json`, hooksOriginal);
  s.run('install', '--agent', 'antigravity');
  const json = JSON.parse(s.read(`${AGY}/hooks.json`));
  json.later = { Stop: [{ command: 'y' }] };
  s.write(`${AGY}/hooks.json`, JSON.stringify(json));
  s.run('uninstall');
  assert.deepEqual(JSON.parse(s.read(`${AGY}/hooks.json`)), { mine: { Stop: [{ command: 'x' }] }, later: { Stop: [{ command: 'y' }] } });
});

test('antigravity: the team adds agents and a rules file, and turning it off removes them', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  assert.ok(!fs.existsSync(s.at(`${AGY}/agents`)));
  assert.equal(s.run('enable', 'orchestrator').code, 0);
  const qa = s.read(`${AGY}/agents/adif-qa.md`);
  assert.match(qa, /^---\n# Managed by ADIF\./);
  assert.match(qa, /subagent: true/);
  assert.doesNotMatch(qa.split('---')[1], /write_file|edit_file/);
  assert.match(s.read(`${AGY}/agents/adif-dev.md`).split('---')[1], /edit_file/);
  assert.ok(fs.existsSync(s.at(`${AGY}/rules/adif-team.md`)));
  assert.equal(s.run('doctor').code, 0);
  s.run('disable', 'orchestrator');
  assert.ok(!fs.existsSync(s.at(`${AGY}/agents/adif-qa.md`)));
  assert.ok(!fs.existsSync(s.at(`${AGY}/rules/adif-team.md`)));
});

const agyEvent = (tool, args, extra = {}) => ({ hookEventName: 'PreToolUse', conversationId: 'c1', cwd: os.tmpdir(), toolCall: { name: tool, args }, ...extra });

test('antigravity hook: dangerous commands ask, safe ones are silent, secrets in the prompt terminate', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  const risky = JSON.parse(s.hook('antigravity', agyEvent('run_command', { CommandLine: 'git push --force origin main' })).out);
  assert.equal(risky.decision, 'force_ask');
  assert.match(risky.reason, /force push/);
  assert.equal(s.hook('antigravity', agyEvent('run_command', { CommandLine: 'git status' })).out, '');
  const secret = JSON.parse(s.hook('antigravity', { hookEventName: 'PreInvocation', conversationId: 'c1', cwd: os.tmpdir(), lastUserInput: 'key AKIAIOSFODNN7EXAMPLE' }).out);
  assert.equal(secret.terminationBehavior, 'terminate');
  assert.match(secret.injectSteps[0].errorMessage.userMessage, /credential/);
  assert.equal(s.hook('antigravity', { hookEventName: 'PreInvocation', conversationId: 'c1', cwd: os.tmpdir(), lastUserInput: 'hello' }).out, '');
  const start = JSON.parse(s.hook('antigravity', { hookEventName: 'SessionStart', conversationId: 'c2', cwd: path.resolve('.') }).out);
  assert.match(start.injectSteps[0].systemMessage.systemMessage, /npm run test/);
});

test('antigravity hook: a secret file read is guarded and a crash or junk never blocks', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  assert.equal(JSON.parse(s.hook('antigravity', agyEvent('read_file', { Path: path.join(os.tmpdir(), '.env') })).out).decision, 'force_ask');
  for (const junk of ['not json', '{}', '{"hookEventName":"Unknown"}', '{"hookEventName":"PreToolUse"}', '[]', 'null']) {
    const r = s.hook('antigravity', junk);
    assert.equal(r.code, 0, junk);
    assert.equal(r.out, '', junk);
  }
});

test('antigravity hook: Stop continues once, not again while a continuation is active', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  const cwd = path.join(s.home, 'app');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"scripts":{"test":"x"}}');
  const send = (event) => s.hook('antigravity', { conversationId: 'c9', cwd, ...event });
  send({ hookEventName: 'PostToolUse', toolCall: { name: 'write_file', args: { Path: path.join(cwd, 'a.js'), Content: 'x' } } });
  const stop = JSON.parse(send({ hookEventName: 'Stop', continuationActive: false }).out);
  assert.equal(stop.decision, 'continue');
  assert.match(stop.reason, /no successful check/);
  assert.equal(send({ hookEventName: 'Stop', continuationActive: true }).out, '');
});

const OC = '.config/opencode';

test('opencode: install keeps the existing AGENTS.md and config, is idempotent, and uninstall restores', () => {
  const s = sandbox();
  s.write(`${OC}/AGENTS.md`, '<!-- lerd block -->\nmine\n');
  s.write(`${OC}/opencode.json`, '{"mcp": {}}\n');
  assert.equal(s.run('install', '--agent', 'opencode').code, 0);
  const rules = s.read(`${OC}/AGENTS.md`);
  assert.ok(rules.startsWith('<!-- lerd block -->\nmine\n'));
  assert.ok(rules.includes('<!-- ADIF:BEGIN -->'));
  assert.match(s.read(`${OC}/plugins/adif.js`), /^\/\/ Managed by ADIF\./);
  assert.equal(s.read(`${OC}/opencode.json`), '{"mcp": {}}\n');
  assert.equal(s.run('install', '--agent', 'opencode').code, 0);
  assert.equal(s.read(`${OC}/AGENTS.md`), rules);
  assert.equal(s.run('doctor').code, 0);
  assert.equal(s.run('uninstall').code, 0);
  assert.equal(s.read(`${OC}/AGENTS.md`), '<!-- lerd block -->\nmine\n');
  assert.ok(!fs.existsSync(s.at(`${OC}/plugins/adif.js`)));
});

test('opencode: doctor reports a missing plugin, and a missing AGENTS.md is created then removed', () => {
  const s = sandbox();
  fs.mkdirSync(s.at(OC), { recursive: true });
  s.run('install', '--agent', 'opencode');
  fs.rmSync(s.at(`${OC}/plugins/adif.js`));
  assert.match(s.run('doctor').out, /plugin is missing/);
  s.run('install');
  s.run('uninstall');
  assert.ok(!fs.existsSync(s.at(`${OC}/AGENTS.md`)));
});

test('opencode: a plugin file that ADIF did not create is never overwritten', () => {
  const s = sandbox();
  s.write(`${OC}/plugins/adif.js`, 'export const x = 1;\n');
  const r = s.run('install', '--agent', 'opencode');
  assert.equal(r.code, 1);
  assert.equal(s.read(`${OC}/plugins/adif.js`), 'export const x = 1;\n');
});

test('opencode: the team adds subagents where only QA is denied edits', () => {
  const s = sandbox();
  s.run('install', '--agent', 'opencode');
  s.run('enable', 'orchestrator');
  assert.match(s.read(`${OC}/agents/adif-qa.md`), /mode: subagent\npermission:\n  edit: deny\n/);
  assert.doesNotMatch(s.read(`${OC}/agents/adif-dev.md`), /permission:/);
  assert.doesNotMatch(s.read(`${OC}/agents/adif-dev.md`), /\nmodel:/);
  assert.equal(s.run('doctor').code, 0);
  s.run('disable', 'orchestrator');
  assert.ok(!fs.existsSync(s.at(`${OC}/agents/adif-qa.md`)));
});

async function loadPlugin(s) {
  const mod = await import(`${pathToFileURL(s.at(`${OC}/plugins/adif.js`)).href}?${Math.random()}`);
  return mod.ADIF({ directory: os.tmpdir() });
}

test('opencode plugin: throws on a dangerous command, not on a safe one, and fails open', async (t) => {
  const s = sandbox();
  s.run('install', '--agent', 'opencode');
  s.write('.adif/preferences/general.md', 'Answer briefly.');
  // The plugin starts the hook with this process's environment, so point it at the sandbox.
  const saved = process.env.ADIF_HOME;
  process.env.ADIF_HOME = s.at('.adif');
  t.after(() => { if (saved === undefined) delete process.env.ADIF_HOME; else process.env.ADIF_HOME = saved; });
  const plugin = await loadPlugin(s);
  const before = plugin['tool.execute.before'];
  await assert.rejects(before({ tool: 'bash', sessionID: 'a' }, { args: { command: 'git push --force origin main' } }), /force push/);
  await assert.rejects(before({ tool: 'read', sessionID: 'a' }, { args: { filePath: path.join(os.tmpdir(), '.env') } }), /ADIF/);
  await before({ tool: 'bash', sessionID: 'a' }, { args: { command: 'git status' } });
  await before({ tool: 'bash', sessionID: 'a' }, { args: undefined });
  await assert.rejects(plugin['chat.message']({ sessionID: 'a' }, { parts: [{ type: 'text', text: 'key AKIAIOSFODNN7EXAMPLE' }] }), /credential/);
  await plugin['chat.message']({ sessionID: 'a' }, { parts: [{ type: 'text', text: 'hello' }] });
  const output = { system: [] };
  await plugin['experimental.chat.system.transform']({ sessionID: 'b' }, output);
  await plugin['experimental.chat.system.transform']({ sessionID: 'b' }, output);
  assert.equal(output.system.length, 1);
  assert.match(output.system[0], /Answer briefly/);
  fs.rmSync(s.at('.adif/runtime/hook.mjs'));
  await before({ tool: 'bash', sessionID: 'a' }, { args: { command: 'git push --force origin main' } });
});

test('antigravity: doctor and uninstall survive an invalid hooks.json', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  s.write(`${AGY}/hooks.json`, '{ broken');
  const doctor = s.run('doctor');
  assert.equal(doctor.code, 1);
  assert.match(doctor.out, /hooks.json is invalid/);
  const un = s.run('uninstall', '--agent', 'antigravity');
  assert.equal(un.code, 0, un.out);
  assert.match(un.out, /Warning: .*not valid JSON/);
  assert.equal(s.read(`${AGY}/hooks.json`), '{ broken');
  assert.ok(!fs.existsSync(s.at(`${AGY}/rules/adif.md`)));
});

test('antigravity hook: with permissions skipped, ask becomes deny', () => {
  const s = sandbox();
  s.run('install', '--agent', 'antigravity');
  const input = JSON.stringify(agyEvent('run_command', { CommandLine: 'git push --force origin main' }));
  const code = 'const r=require("child_process").spawnSync(process.argv[1],[process.argv[2],"antigravity"],{input:process.argv[3],encoding:"utf8"});process.stdout.write(r.stdout)';
  const via = (...flags) => JSON.parse(spawnSync(process.execPath, ['-e', code, process.execPath, s.at('.adif/runtime/hook.mjs'), input, ...flags], { encoding: 'utf8' }).stdout);
  const skipped = via('--dangerously-skip-permissions');
  assert.equal(skipped.decision, 'deny');
  assert.match(skipped.reason, /Permissions are skipped/);
  assert.equal(via().decision, 'force_ask');
});

test('opencode plugin: answers the prompt only for an approved call', async (t) => {
  const s = sandbox();
  s.run('install', '--agent', 'opencode');
  const saved = process.env.ADIF_HOME;
  process.env.ADIF_HOME = s.at('.adif');
  t.after(() => { if (saved === undefined) delete process.env.ADIF_HOME; else process.env.ADIF_HOME = saved; });
  const mod = await import(`${pathToFileURL(s.at(`${OC}/plugins/adif.js`)).href}?${Math.random()}`);
  const replies = [];
  const cwd = s.at('project');
  fs.mkdirSync(cwd);
  const plugin = await mod.ADIF({ directory: cwd, client: { permission: { reply: async (r) => replies.push(r) } } });
  const own = s.at('own');
  const make = { tool: 'bash', sessionID: 'a', callID: '1' };
  await plugin['tool.execute.before'](make, { args: { command: `mkdir "${own}"` } });
  fs.mkdirSync(own);
  await plugin['tool.execute.after']({ ...make, args: { command: `mkdir "${own}"` } }, {});
  await plugin['tool.execute.before']({ ...make, callID: '2' }, { args: { command: `rm -rf "${own}"` } });
  const asked = (id, callID) => plugin.event({ event: { type: 'permission.asked', properties: { id, permission: 'external_directory', tool: { callID } } } });
  await asked('p1', '1');
  await asked('p2', '2');
  await plugin.event({ event: { type: 'session.idle', properties: {} } });
  assert.deepEqual(replies, [{ requestID: 'p2', reply: 'once' }]);
});
