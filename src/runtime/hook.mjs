// Entry point for agent hooks: one JSON event on stdin, at most one JSON
// response on stdout. Any internal failure is silent so the agent keeps working.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assess, parse } from './guard.mjs';
import { describeProject, detectProject } from './project.mjs';

const STATE_DIR = path.join(process.env.ADIF_HOME || path.join(os.homedir(), '.adif'), 'state');
const STATE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const CODE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|py|php|rb|go|rs|java|kts?|scala|cs|c|cc|cpp|h|hpp|swift|dart|ex|exs|sh|sql)$/i;
const CHECK = /^((npm|pnpm|yarn|bun)( run)? (test|t|lint|build|check|type-?check)\b|(npx |pnpm exec |bunx |uv run |poetry run |python3? -m |bundle exec )?(\.?\/?(vendor|node_modules\/\.)\/?bin\/)?(jest|vitest|playwright|mocha|tsc|eslint|biome|pytest|unittest|ruff|mypy|rspec|phpunit|pest|phpstan)\b|node --test\b|(go|cargo|dotnet|deno|swift|flutter|mix) (test|vet|check|build|clippy)\b|php artisan test\b|composer test\b|(mvn|\.?\/?mvnw|gradle|\.?\/?gradlew) .*\b(test|check|verify|build)\b|make (test|check|lint|build)\b)/;

const stateFile = (session) =>
  path.join(STATE_DIR, `${crypto.createHash('sha256').update(String(session)).digest('hex').slice(0, 32)}.json`);

function writeState(session, state) {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(stateFile(session), JSON.stringify(state), { mode: 0o600 });
}

function readState(session) {
  try { return JSON.parse(fs.readFileSync(stateFile(session), 'utf8')); } catch { return {}; }
}

function pruneState() {
  let names = [];
  try { names = fs.readdirSync(STATE_DIR); } catch { return; }
  for (const name of names) {
    const file = path.join(STATE_DIR, name);
    if (Date.now() - fs.statSync(file).mtimeMs > STATE_MAX_AGE) fs.rmSync(file, { force: true });
  }
}

function changesCode(tool, input) {
  if (tool === 'apply_patch') {
    const files = [...String(input.command ?? '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)];
    return files.some((match) => CODE.test(match[1].trim()));
  }
  return tool !== 'Bash' && CODE.test(String(input.file_path ?? ''));
}

const runsCheck = (tool, input) =>
  tool === 'Bash' && parse(String(input.command ?? '')).commands.some(({ words }) => CHECK.test(words.join(' ')));

const handlers = {
  SessionStart({ cwd }) {
    pruneState();
    const additionalContext = describeProject(detectProject(cwd));
    return additionalContext ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } : null;
  },

  PreToolUse({ tool_name, tool_input, cwd }, agent) {
    const reason = assess(tool_name, tool_input, cwd);
    if (!reason) return null;
    const canAsk = agent === 'claude';
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: canAsk ? 'ask' : 'deny',
        permissionDecisionReason: canAsk
          ? `ADIF: ${reason}. Confirm that this is intended.`
          : `ADIF: ${reason}. Use a safer alternative, or tell the user why it is needed so they can run it themselves.`,
      },
    };
  },

  PostToolUse({ session_id, tool_name, tool_input }) {
    if (!session_id || !tool_input) return null;
    if (changesCode(tool_name, tool_input)) {
      const state = readState(session_id);
      if (!state.unchecked) writeState(session_id, { ...state, unchecked: true });
    } else if (runsCheck(tool_name, tool_input)) writeState(session_id, {});
    return null;
  },

  Stop({ session_id, stop_hook_active, cwd }) {
    if (!session_id || stop_hook_active) return null;
    const state = readState(session_id);
    if (!state.unchecked || state.reminded) return null;
    const { checks } = detectProject(cwd);
    if (!checks.length) return null;
    writeState(session_id, { ...state, reminded: true });
    return {
      decision: 'block',
      reason: `ADIF: code changed but no successful check was seen. Run the relevant one (${checks.map((c) => `\`${c}\``).join(', ')}) and report the real result, or say briefly why it does not apply.`,
    };
  },
};

try {
  const event = JSON.parse(fs.readFileSync(0, 'utf8'));
  const response = handlers[event.hook_event_name]?.({ ...event, cwd: event.cwd || process.cwd() }, process.argv[2] ?? 'claude');
  if (response) process.stdout.write(JSON.stringify(response));
} catch (error) {
  if (process.env.ADIF_DEBUG) process.stderr.write(`${error.stack}\n`);
}
