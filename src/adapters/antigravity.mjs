import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isManaged, managedFile, readText } from '../files.mjs';
import { LEGACY_AGENTS, antigravityAgents, teamPolicy } from '../team.mjs';

const NAME = 'adif';
const WRITERS = 'run_command|write_to_file|write_file|replace_file_content|multi_replace_file_content|edit_file';
const EVENTS = ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const indentOf = (text) => /^[{[]\r?\n([ \t]+)/.exec(text ?? '')?.[1] ?? '  ';

// SessionStart, PreInvocation and Stop take handlers directly; the tool events take matcher groups.
const hookConfig = (command) => {
  const handler = { type: 'command', command, timeout: 30 };
  return {
    SessionStart: [handler],
    PreInvocation: [handler],
    PreToolUse: [{ matcher: '', hooks: [handler] }],
    PostToolUse: [{ matcher: WRITERS, hooks: [handler] }],
    Stop: [handler],
  };
};

function parseHooks(text, file) {
  let config;
  try { config = text?.trim() ? JSON.parse(text) : {}; } catch (error) {
    throw new Error(`${file} is not valid JSON (${error.message}). Fix it and try again; nothing was changed.`);
  }
  if (!isObject(config)) throw new Error(`${file} has an unexpected structure. Nothing was changed.`);
  return config;
}

const rulesText = (body) => `---\n# Managed by ADIF. Edits are replaced on update.\ntrigger: always_on\n---\n\n${body.trim()}\n`;

const teamFiles = (dir, ctx) => [
  ...managedFile(path.join(dir, 'rules', 'adif-team.md'), ctx?.team ? rulesText(teamPolicy(ctx.plans)) : null),
  ...antigravityAgents().flatMap(({ name, text }) => managedFile(path.join(dir, 'agents', name), ctx?.team ? text : null)),
  ...LEGACY_AGENTS.antigravity.flatMap((name) => managedFile(path.join(dir, 'agents', name), null)),
];

export default {
  id: 'antigravity',
  label: 'Antigravity CLI',
  support: 'experimental',
  binary: 'agy',
  provides: ['global rules in config/rules/adif.md', 'project scan, confirmation and QA hooks in config/hooks.json'],
  notes: [
    'Tested with agy 1.5.14 only. Hooks fail open: if ADIF crashes the agent keeps working.',
    'Context that ADIF adds before a file edit (UI preferences) is not delivered, because Antigravity accepts no context from PreToolUse.',
  ],
  dir: ({ home, env }) => env.ANTIGRAVITY_GEMINI_DIR || path.join(home, '.gemini'),

  install(ctx) {
    const dir = path.join(this.dir(ctx), 'config');
    const hooks = path.join(dir, 'hooks.json');
    const before = readText(hooks);
    const config = { ...parseHooks(before, hooks), [NAME]: hookConfig(ctx.command('antigravity')) };
    const same = before !== null && isDeepStrictEqual(config, parseHooks(before, hooks));
    return [
      ...managedFile(path.join(dir, 'rules', 'adif.md'), rulesText(ctx.policy)),
      ...teamFiles(dir, ctx),
      { file: hooks, text: same ? before : `${JSON.stringify(config, null, indentOf(before))}\n` },
    ];
  },

  uninstall(ctx, originalOf) {
    const dir = path.join(this.dir(ctx), 'config');
    const hooks = path.join(dir, 'hooks.json');
    const changes = [];
    const current = readText(hooks);
    let config = {};
    try { config = parseHooks(current, hooks); } catch (error) {
      process.stderr.write(`Warning: ${error.message.replace(/ Fix it.*| Nothing was changed\./, '')} ADIF left it untouched; remove the "adif" key yourself.\n`);
    }
    if (current !== null) {
      if (NAME in config) {
        delete config[NAME];
        const original = originalOf(hooks);
        const pristine = original === null ? {} : parseHooks(original, hooks);
        delete pristine[NAME];
        changes.push({ file: hooks, text: isDeepStrictEqual(config, pristine) ? original : `${JSON.stringify(config, null, indentOf(current))}\n` });
      }
    }
    return [...changes, ...managedFile(path.join(dir, 'rules', 'adif.md'), null), ...teamFiles(dir)];
  },

  problems(ctx) {
    const dir = path.join(this.dir(ctx), 'config');
    const hooks = path.join(dir, 'hooks.json');
    const found = [];
    if (!isManaged(readText(path.join(dir, 'rules', 'adif.md')))) found.push('rules file is missing');
    if (ctx.team && teamFiles(dir, ctx).some(({ file, text }) => readText(file) !== text)) found.push('team files are missing or outdated');
    let mine;
    try { mine = parseHooks(readText(hooks), hooks)[NAME]; } catch (error) { return [...found, `hooks.json is invalid: ${error.message.split('. ')[0]}`]; }
    if (!isObject(mine) || EVENTS.some((event) => !Array.isArray(mine[event]))) found.push('hooks are missing');
    else if (mine.enabled === false) found.push('the adif hook is disabled in hooks.json');
    return found;
  },
};
