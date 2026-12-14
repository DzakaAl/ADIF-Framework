// Entry point for agent hooks: one JSON event on stdin, at most one JSON
// response on stdout. Any internal failure is silent so the agent keeps working.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assess, parse } from './guard.mjs';
import { ADIF_HOME, detectUi, generalPreferences, uiPreferences } from './preferences.mjs';
import { describeProject, detectProject } from './project.mjs';

const STATE_DIR = path.join(ADIF_HOME, 'state');
const STATE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const CODE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|py|php|rb|go|rs|java|kts?|scala|cs|c|cc|cpp|h|hpp|swift|dart|ex|exs|sh|sql)$/i;
const UI = /\.(css|scss|sass|less|html|[jt]sx|vue|svelte|astro|blade\.php)$/i;
const TEST_FILE = /\.(test|spec|stories)\.\w+$/i;
const BROWSER = /^mcp__.*(chrome|browser|playwright|puppeteer|viewport)/i;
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

function changedFiles(tool, input) {
  if (tool === 'apply_patch')
    return [...String(input.command ?? '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((match) => match[1].trim());
  return ['Edit', 'Write', 'MultiEdit'].includes(tool) ? [String(input.file_path ?? '')] : [];
}

const isUi = (file) => UI.test(file) && !TEST_FILE.test(file);

const runsCheck = (tool, input) =>
  tool === 'Bash' && parse(String(input.command ?? '')).commands.some(({ words }) => CHECK.test(words.join(' ')));

// Sends the UI style of the touched file's project when it differs from the last one sent.
function uiContext(session, file, cwd) {
  if (!session || typeof file !== 'string' || !isUi(file)) return null;
  const dir = path.dirname(path.resolve(cwd, file));
  const kind = detectUi(dir);
  const state = readState(session);
  if (state.ui === kind) return null;
  const additionalContext = uiPreferences(kind, dir);
  if (!additionalContext) return null;
  writeState(session, { ...state, ui: kind });
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext } };
}

const handlers = {
  SessionStart({ session_id, cwd }) {
    pruneState();
    const kind = detectUi(cwd);
    const general = generalPreferences();
    const ui = uiPreferences(kind, cwd);
    if (session_id && (ui || readState(session_id).ui)) writeState(session_id, { ...readState(session_id), ui: ui ? kind : undefined });
    const additionalContext = [describeProject(detectProject(cwd)), general && `User's working preferences:\n${general}`, ui].filter(Boolean).join('\n\n');
    return additionalContext ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } : null;
  },

  PreToolUse({ session_id, tool_name, tool_input, cwd }, agent) {
    const reason = assess(tool_name, tool_input, cwd);
    if (!reason) return uiContext(session_id, tool_input?.file_path, cwd);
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
    const files = changedFiles(tool_name, tool_input);
    const code = files.some((file) => CODE.test(file));
    const ui = files.some(isUi);
    const state = readState(session_id);
    const next = { ...state };
    if (code) next.code = state.code ?? 'changed';
    if (ui) next.view = state.view ?? 'changed';
    if (runsCheck(tool_name, tool_input)) delete next.code;
    if (BROWSER.test(tool_name)) delete next.view;
    if (next.code !== state.code || next.view !== state.view) writeState(session_id, next);
    return null;
  },

  // Each kind of unchecked change is mentioned once until a check clears it.
  Stop({ session_id, stop_hook_active, cwd }) {
    if (!session_id || stop_hook_active) return null;
    const state = readState(session_id);
    const { checks } = detectProject(cwd);
    const reminders = [];
    if (state.code === 'changed' && checks.length) {
      state.code = 'reminded';
      reminders.push(`Code changed but no successful check was seen. Run the relevant one (${checks.map((c) => `\`${c}\``).join(', ')}) and report the real result, or say briefly why it does not apply.`);
    }
    if (state.view === 'changed') {
      state.view = 'reminded';
      reminders.push('The interface changed but was not viewed in a browser. Check the affected pages at desktop and mobile widths, including relevant states, or say plainly that it was not checked visually and why.');
    }
    if (!reminders.length) return null;
    writeState(session_id, state);
    return { decision: 'block', reason: `ADIF: ${reminders.join('\n')}` };
  },
};

try {
  const event = JSON.parse(fs.readFileSync(0, 'utf8'));
  const response = handlers[event.hook_event_name]?.({ ...event, cwd: event.cwd || process.cwd() }, process.argv[2] ?? 'claude');
  if (response) process.stdout.write(JSON.stringify(response));
} catch (error) {
  if (process.env.ADIF_DEBUG) process.stderr.write(`${error.stack}\n`);
}
