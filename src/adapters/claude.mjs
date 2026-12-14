import fs from 'node:fs';
import path from 'node:path';
import { addHooks, installedEvents, parseConfig, removeHooks } from '../hooks-config.mjs';
import { readText } from '../files.mjs';

const MARKER = '<!-- Managed by ADIF.';
const MATCHERS = {
  SessionStart: '',
  UserPromptSubmit: '',
  PreToolUse: 'Bash|Read|Edit|Write|MultiEdit|NotebookEdit|Grep|mcp__lerd__exec',
  PostToolUse: ['Bash|Edit|Write|MultiEdit|mcp__lerd__exec', 'mcp__.*(chrome|browser|playwright|puppeteer|viewport).*'],
  Stop: '',
};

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
    const existing = readText(rules);
    if (existing !== null && !existing.startsWith(MARKER))
      throw new Error(`${rules} exists and was not created by ADIF. Rename it and try again; nothing was changed.`);
    return [
      { file: rules, text: ctx.policy },
      { file: settings, text: addHooks(readText(settings), settings, MATCHERS, ctx.command('claude')) },
    ];
  },

  uninstall(ctx, originalOf) {
    const rules = path.join(this.dir(ctx), 'rules', 'adif.md');
    const settings = path.join(this.dir(ctx), 'settings.json');
    const changes = [];
    const current = readText(settings);
    if (current !== null) changes.push({ file: settings, text: removeHooks(current, settings, originalOf(settings)) });
    if (readText(rules)?.startsWith(MARKER)) changes.push({ file: rules, text: null });
    return changes;
  },

  problems(ctx) {
    const dir = this.dir(ctx);
    const settings = path.join(dir, 'settings.json');
    const config = parseConfig(readText(settings), settings);
    const found = [];
    if (!fs.existsSync(path.join(dir, 'rules', 'adif.md'))) found.push('policy file is missing');
    const events = installedEvents(config);
    const missing = Object.keys(MATCHERS).filter((event) => !events.includes(event));
    if (missing.length) found.push(`hooks are missing: ${missing.join(', ')}`);
    if (config.disableAllHooks) found.push('disableAllHooks is on, so ADIF hooks do not run');
    return found;
  },
};
