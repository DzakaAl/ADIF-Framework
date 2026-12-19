import path from 'node:path';
import claude from './claude.mjs';
import codex from './codex.mjs';
import antigravity from './antigravity.mjs';
import opencode from './opencode.mjs';

// Detected so users get an honest answer, but ADIF does not modify them.
const cursor = {
  id: 'cursor',
  label: 'Cursor',
  support: 'unsupported',
  binary: 'cursor',
  notes: ['No integration yet: its global mechanisms have not been verified.'],
  dir: ({ home }) => path.join(home, '.cursor'),
};

const claudeDesktop = {
  id: 'claude-desktop',
  label: 'Claude Desktop',
  support: 'unsupported',
  notes: ['No integration: whether it uses the Claude Code configuration has not been verified.'],
  dir: ({ home, env, platform }) => ({
    darwin: path.join(home, 'Library', 'Application Support', 'Claude'),
    win32: path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Claude'),
  })[platform] ?? path.join(home, '.config', 'Claude'),
};

export const adapters = [claude, codex, antigravity, opencode, cursor, claudeDesktop];
