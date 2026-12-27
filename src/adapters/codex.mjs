import path from 'node:path';
import { addHooks, installedEvents, parseConfig, removeHooks } from '../hooks-config.mjs';
import { managedFile, readText } from '../files.mjs';
import { LEGACY_AGENTS, codexAgents, teamPolicy } from '../team.mjs';

const BEGIN = '<!-- ADIF:BEGIN -->';
const END = '<!-- ADIF:END -->';
const BLOCK = new RegExp(`\\n?${BEGIN}[\\s\\S]*?${END}\\n?`);
const MATCHERS = { SessionStart: '', UserPromptSubmit: '', PreToolUse: 'Bash', PermissionRequest: 'Bash', PostToolUse: 'Bash|apply_patch', Stop: '' };

const teamFiles = (dir, ctx) => [
  ...codexAgents().flatMap(({ name, text }) => managedFile(path.join(dir, 'agents', name), ctx?.team ? text : null)),
  ...LEGACY_AGENTS.codex.flatMap((name) => managedFile(path.join(dir, 'agents', name), null)),
];

export default {
  id: 'codex',
  label: 'Codex CLI',
  support: 'experimental',
  binary: 'codex',
  provides: ['policy block in the global AGENTS file', 'hooks in hooks.json'],
  notes: ['Never tested against a real Codex installation.', 'Codex skips new hooks until you review and trust them with /hooks.'],
  dir: ({ home, env }) => env.CODEX_HOME || path.join(home, '.codex'),

  // Codex reads only the first non-empty of these two files.
  instructions(ctx) {
    const override = path.join(this.dir(ctx), 'AGENTS.override.md');
    return readText(override)?.trim() ? override : path.join(this.dir(ctx), 'AGENTS.md');
  },

  install(ctx) {
    const agents = this.instructions(ctx);
    const hooks = path.join(this.dir(ctx), 'hooks.json');
    const base = (readText(agents) ?? '').replace(BLOCK, '');
    return [
      { file: agents, text: `${base}\n${BEGIN}\n${ctx.policy.trim()}\n${ctx.team ? `\n${teamPolicy(ctx.plans).trim()}\n` : ''}${END}\n` },
      ...teamFiles(this.dir(ctx), ctx),
      { file: hooks, text: addHooks(readText(hooks), hooks, MATCHERS, ctx.command('codex')) },
    ];
  },

  uninstall(ctx, originalOf) {
    const changes = [];
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
      const file = path.join(this.dir(ctx), name);
      const current = readText(file);
      if (current === null || !BLOCK.test(current)) continue;
      const text = current.replace(BLOCK, '');
      changes.push({ file, text: text || originalOf(file) === '' ? text : null });
    }
    const hooks = path.join(this.dir(ctx), 'hooks.json');
    const current = readText(hooks);
    if (current !== null) changes.push({ file: hooks, text: removeHooks(current, hooks, originalOf(hooks)) });
    return [...changes, ...teamFiles(this.dir(ctx))];
  },

  problems(ctx) {
    const hooks = path.join(this.dir(ctx), 'hooks.json');
    const found = [];
    if (!readText(this.instructions(ctx))?.includes(BEGIN)) found.push('policy block is missing from the active AGENTS file');
    const events = installedEvents(parseConfig(readText(hooks), hooks));
    if (Object.keys(MATCHERS).some((event) => !events.includes(event))) found.push('hooks are missing');
    return found;
  },
};
