import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { adapters } from './adapters/index.mjs';
import { readText, removeEmptyDir, writeText } from './files.mjs';

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'));

const HELP = `ADIF ${version} - engineering discipline for the coding agents you already use

  adif install [--agent <id>] [--dry-run]   Integrate with installed agents
  adif status                               Show agents and what is integrated
  adif doctor                               Check that the integration works
  adif enable package-check                 Check packages online before they are installed
  adif disable package-check                Turn that off (default)
  adif enable orchestrator                  Let a lead model delegate to cheaper ones
  adif disable orchestrator                 Turn that off (default)
  adif uninstall [--agent <id>]             Remove ADIF and keep your own settings

Agents: ${adapters.map((a) => `${a.id} (${a.support})`).join(', ')}
Experimental agents are installed only when named with --agent.
After installing, use your agent as usual. No other command is needed.`;

const log = (line = '') => process.stdout.write(`${line}\n`);

function createContext() {
  const home = os.homedir();
  const root = path.join(home, '.adif');
  const runtime = path.join(root, 'runtime');
  const config = JSON.parse(readText(path.join(root, 'config.json')) ?? '{}');
  const quote = (value) => `"${value.replace(/\\/g, '/').replace(/(["$`])/g, '\\$1')}"`;
  return {
    home, root, runtime, config,
    team: config.orchestrator === true,
    plans: path.join(root, 'plans'),
    env: process.env,
    platform: process.platform,
    manifestFile: path.join(root, 'manifest.json'),
    policy: fs.readFileSync(path.join(PACKAGE, 'policy', 'adif.md'), 'utf8'),
    command: (agent) => `${quote(process.execPath)} ${quote(path.join(runtime, 'hook.mjs'))} ${agent}`,
  };
}

const loadManifest = (ctx) => JSON.parse(readText(ctx.manifestFile) ?? '{"agents":{}}');

function onPath(binary, { env, platform }) {
  const names = platform === 'win32' ? [`${binary}.exe`, `${binary}.cmd`] : [binary];
  return (env.PATH ?? '').split(path.delimiter).some((dir) => dir && names.some((name) => fs.existsSync(path.join(dir, name))));
}

const isDetected = (adapter, ctx) =>
  fs.existsSync(adapter.dir(ctx)) || Boolean(adapter.binary && onPath(adapter.binary, ctx));

function findAdapter(id) {
  const adapter = adapters.find((a) => a.id === id);
  if (!adapter) throw new Error(`Unknown agent "${id}". Choose from: ${adapters.map((a) => a.id).join(', ')}.`);
  return adapter;
}

/** Applies every change, or restores all files if any write or check fails. */
function applyChanges(changes, verify = () => {}) {
  const previous = changes.map(({ file }) => ({ file, text: readText(file) }));
  const write = ({ file, text }) => (text === null ? fs.rmSync(file, { force: true }) : writeText(file, text));
  try {
    changes.forEach((change, i) => { if (change.text !== previous[i].text) write(change); });
    verify();
  } catch (error) {
    previous.forEach((entry) => { if (readText(entry.file) !== entry.text) write(entry); });
    throw error;
  }
}

function runtimeProblems(ctx) {
  const probe = (event) => spawnSync(process.execPath, [path.join(ctx.runtime, 'hook.mjs'), 'claude'], { input: JSON.stringify(event), encoding: 'utf8', timeout: 10000 });
  const call = (command) => probe({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: ctx.home });
  const risky = call('git push --force');
  const safe = call('git status');
  const works = risky.status === 0 && risky.stdout.includes('"ask"') && safe.status === 0 && safe.stdout === '';
  return works ? [] : ['hook runtime does not respond correctly'];
}

function backUp(ctx, changes) {
  const dir = path.join(ctx.root, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
  return changes.flatMap(({ file, text }, i) => {
    const current = readText(file);
    if (current === null || current === text) return [];
    const backup = path.join(dir, `${i}-${path.basename(file)}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(backup, current, { mode: 0o600 });
    return [{ file, backup }];
  });
}

function install(ctx, { agent, 'dry-run': dryRun }) {
  const manifest = loadManifest(ctx);
  const detected = adapters.filter((a) => isDetected(a, ctx));
  const targets = agent ? [findAdapter(agent)] : detected.filter((a) => a.support === 'supported' || manifest.agents[a.id]);
  for (const target of targets) {
    if (target.support === 'unsupported') throw new Error(`${target.label}: ${target.notes[0]}`);
    if (!isDetected(target, ctx)) throw new Error(`${target.label} was not found on this computer.`);
  }

  log('Detected agents:');
  for (const a of detected) log(`  ${a.label} (${a.support})${targets.includes(a) ? '' : a.support === 'experimental' ? ` - skipped; add it with --agent ${a.id}` : ' - not modified'}`);
  if (!detected.length) log('  none');
  if (!targets.length) throw new Error('No supported agent to integrate with. Nothing was changed.');

  const plans = targets.map((adapter) => ({ adapter, changes: adapter.install(ctx) }));
  log(dryRun ? '\nWould install:' : '\nInstalling:');
  for (const { adapter, changes } of plans) {
    for (const item of adapter.provides) log(`  ${adapter.label}: ${item}`);
    for (const { file } of changes) log(`    ${file}`);
  }
  if (dryRun) { log('\nDry run: nothing was changed.'); return 0; }

  const source = path.join(PACKAGE, 'src', 'runtime');
  const runtime = fs.readdirSync(source).map((name) => ({ file: path.join(ctx.runtime, name), text: fs.readFileSync(path.join(source, name), 'utf8') }));
  const changes = plans.flatMap((plan) => plan.changes);
  const backups = backUp(ctx, changes);
  for (const plan of plans) {
    // Originals are recorded on first install only, so updates keep the real ones.
    manifest.agents[plan.adapter.id] ??= {
      originals: Object.fromEntries(plan.changes.map(({ file }) => [file, backups.find((b) => b.file === file)?.backup ?? null])),
    };
  }
  manifest.version = version;
  applyChanges([...runtime, ...changes, { file: ctx.manifestFile, text: `${JSON.stringify(manifest, null, 2)}\n` }], () => {
    const problems = [...runtimeProblems(ctx), ...targets.flatMap((a) => a.problems(ctx))];
    if (problems.length) throw new Error(`Verification failed, so all changes were rolled back: ${problems.join('; ')}.`);
  });

  log('\nInstalled and verified.');
  for (const { file, backup } of backups) log(`  Backup of ${file}:\n    ${backup}`);
  for (const a of targets) for (const note of a.notes ?? []) log(`  ${a.label}: ${note}`);
  log('Start a new agent session to use it. Remove it any time with: adif uninstall');
  return 0;
}

function uninstall(ctx, { agent }) {
  const manifest = loadManifest(ctx);
  const targets = agent ? [findAdapter(agent)] : adapters;
  const active = targets.filter((a) => manifest.agents[a.id]);
  if (!active.length) { log('ADIF is not installed. Nothing was changed.'); return 0; }

  const changes = active.flatMap((adapter) => {
    const { originals } = manifest.agents[adapter.id];
    return adapter.uninstall(ctx, (file) => (originals[file] ? readText(originals[file]) : null));
  });
  backUp(ctx, changes);
  for (const a of active) delete manifest.agents[a.id];
  const last = !Object.keys(manifest.agents).length;
  applyChanges([...changes, { file: ctx.manifestFile, text: last ? null : `${JSON.stringify(manifest, null, 2)}\n` }]);
  for (const { file, text } of changes) if (text === null && ['rules', 'agents'].includes(path.basename(path.dirname(file)))) removeEmptyDir(path.dirname(file));
  if (last) for (const name of ['runtime', 'state', 'notes']) fs.rmSync(path.join(ctx.root, name), { recursive: true, force: true });

  log(`Removed from: ${active.map((a) => a.label).join(', ')}. Your own settings were kept.`);
  log(`Backups remain in ${path.join(ctx.root, 'backups')}`);
  return 0;
}

function agentVersion(adapter, ctx) {
  if (!adapter.binary || !onPath(adapter.binary, ctx)) return '';
  const run = spawnSync(adapter.binary, ['--version'], { encoding: 'utf8', timeout: 5000, shell: ctx.platform === 'win32' });
  return run.status === 0 ? ` ${run.stdout.trim().split('\n')[0]}` : '';
}

function status(ctx) {
  const manifest = loadManifest(ctx);
  for (const a of adapters) {
    const state = manifest.agents[a.id] ? 'integrated' : isDetected(a, ctx) ? 'detected, not integrated' : 'not found';
    log(`${a.label}${agentVersion(a, ctx)}: ${state} (${a.support})`);
  }
  for (const [name, { key }] of Object.entries(FEATURES)) log(`${name}: ${ctx.config[key] ? 'on' : 'off'}`);
  return 0;
}

const FEATURES = {
  'package-check': {
    key: 'packageCheck',
    on: 'Package check is on. Names and versions of packages being installed are sent to deps.dev, Packagist and OSV.',
    off: 'Package check is off.',
  },
  orchestrator: {
    key: 'orchestrator',
    on: 'Orchestrator is on. Start a new agent session to use it.',
    off: 'Orchestrator is off. Start a new agent session to apply this.',
  },
};

/** The team reads code through graphify, so it is required; ADIF never installs it. */
function graphifyVersion(ctx) {
  const result = spawnSync(ctx.env.ADIF_GRAPHIFY_BIN || 'graphify', ['--version'], { encoding: 'utf8', timeout: 15000 });
  return result.status === 0 ? (result.stdout.trim() || 'unknown version') : null;
}

const GRAPHIFY_HINT = 'The team requires graphify (Python 3.11.5 to 3.14). Install it with: uv tool install graphifyy';

function setFeature(ctx, name, on) {
  const feature = FEATURES[name];
  if (!feature) throw new Error(`Choose a feature: ${Object.keys(FEATURES).join(', ')}`);
  if (name === 'orchestrator' && on && graphifyVersion(ctx) === null) throw new Error(`graphify was not found on PATH. ${GRAPHIFY_HINT}`);
  const previous = ctx.config;
  const save = (config) => writeText(path.join(ctx.root, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  save({ ...previous, [feature.key]: on });
  // The orchestrator adds or removes agent files, so apply it to current integrations.
  if (name === 'orchestrator' && Object.keys(loadManifest(ctx).agents).length) {
    try { install(createContext(), {}); } catch (error) { save(previous); throw error; }
    log();
  }
  log(on ? feature.on : feature.off);
  return 0;
}

function doctor(ctx) {
  const manifest = loadManifest(ctx);
  const active = adapters.filter((a) => manifest.agents[a.id]);
  if (!active.length) { log('ADIF is not installed. Run: adif install'); return 1; }
  const results = [['Hook runtime', runtimeProblems(ctx)], ...active.map((a) => [a.label, a.problems(ctx)])];
  for (const [label, problems] of results) log(`${problems.length ? 'FAIL' : 'ok  '} ${label}${problems.length ? `: ${problems.join('; ')}` : ''}`);
  const found = ctx.team ? graphifyVersion(ctx) : undefined;
  if (ctx.team) log(found === null ? `FAIL graphify: not found. ${GRAPHIFY_HINT}` : `ok   graphify ${found}`);
  const graphifyMissing = found === null;
  for (const a of active) for (const note of a.notes ?? []) log(`note ${a.label}: ${note}`);
  const repairable = results.some(([, problems]) => problems.length);
  if (repairable) log('Run "adif install" to repair.');
  return repairable || graphifyMissing ? 1 : 0;
}

export function main(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { agent: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
    });
    if (values.version) { log(version); return 0; }
    const [name, feature] = positionals;
    if (values.help || !name || name === 'help') { log(HELP); return 0; }
    const command = {
      install, uninstall, status, doctor,
      enable: (ctx) => setFeature(ctx, feature, true),
      disable: (ctx) => setFeature(ctx, feature, false),
    }[name];
    if (!command) throw new Error(`Unknown command "${name}". Run: adif --help`);
    return command(createContext(), values);
  } catch (error) {
    process.stderr.write(`adif: ${error.message}\n`);
    return 1;
  }
}
