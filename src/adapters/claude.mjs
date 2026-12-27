import path from 'node:path';
import { addHooks, installedEvents, parseConfig, removeHooks } from '../hooks-config.mjs';
import { isManaged, managedFile, readText } from '../files.mjs';
import { LEGACY_AGENTS, claudeAgents, teamPolicy } from '../team.mjs';

const MATCHERS = {
  SessionStart: '',
  UserPromptSubmit: '',
  PreToolUse: 'Bash|Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Agent|Task|mcp__lerd__exec',
  PostToolUse: ['Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__lerd__exec', 'mcp__.*(chrome|browser|playwright|puppeteer|viewport).*'],
  PostToolUseFailure: 'Bash|Edit|Write|MultiEdit|NotebookEdit|mcp__lerd__exec',
  SubagentStart: 'adif-.*',
  SubagentStop: 'adif-.*',
  Stop: '',
};

const teamFiles = (dir, ctx) => [
  ...managedFile(path.join(dir, 'rules', 'adif-team.md'), ctx?.team ? teamPolicy(ctx.plans) : null),
  ...claudeAgents().flatMap(({ name, text }) => managedFile(path.join(dir, 'agents', name), ctx?.team ? text : null)),
  ...LEGACY_AGENTS.claude.flatMap((name) => managedFile(path.join(dir, 'agents', name), null)),
];

export default {
  id: 'claude',
  label: 'Claude Code',
  support: 'supported',
  binary: 'claude',
  provides: ['global policy in rules/adif.md', 'project scan, confirmation and QA hooks in settings.json'],
  dir: ({ home, env }) => env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'),

  /** Returns the files to write, without writing them. */
  install(ctx) {
    const rules = path.join(this.dir(ctx), 'rules', 'adif.md');
    const settings = path.join(this.dir(ctx), 'settings.json');
    return [
      ...managedFile(rules, ctx.policy),
      ...teamFiles(this.dir(ctx), ctx),
      { file: settings, text: addHooks(readText(settings), settings, MATCHERS, ctx.command('claude')) },
    ];
  },

  uninstall(ctx, originalOf) {
    const rules = path.join(this.dir(ctx), 'rules', 'adif.md');
    const settings = path.join(this.dir(ctx), 'settings.json');
    const changes = [];
    const current = readText(settings);
    if (current !== null) changes.push({ file: settings, text: removeHooks(current, settings, originalOf(settings)) });
    return [...changes, ...managedFile(rules, null), ...teamFiles(this.dir(ctx))];
  },

  problems(ctx) {
    const dir = this.dir(ctx);
    const settings = path.join(dir, 'settings.json');
    const config = parseConfig(readText(settings), settings);
    const found = [];
    if (!isManaged(readText(path.join(dir, 'rules', 'adif.md')))) found.push('policy file is missing');
    if (ctx.team && teamFiles(dir, ctx).some(({ file, text }) => readText(file) !== text)) found.push('team files are missing or outdated');
    const events = installedEvents(config);
    const missing = Object.keys(MATCHERS).filter((event) => !events.includes(event));
    if (missing.length) found.push(`hooks are missing: ${missing.join(', ')}`);
    if (config.disableAllHooks) found.push('disableAllHooks is on, so ADIF hooks do not run');
    return found;
  },
};
