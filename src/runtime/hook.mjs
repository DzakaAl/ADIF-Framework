// Entry point for agent hooks: one JSON event on stdin, at most one JSON
// response on stdout. Any internal failure is silent so the agent keeps working.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { reviewCommit } from './commit.mjs';
import { deletesOnlyCreated, noteEnd, noteStart, pruneCreated } from './created.mjs';
import { fromAntigravity, toAntigravity } from './antigravity.mjs';
import { assess, commandOf, commandsIn } from './guard.mjs';
import { describeNote, loadNote, saveNote } from './notes.mjs';
import { packagesIn, reviewPackages } from './packages.mjs';
import { ADIF_HOME, detectUi, findRepository, generalPreferences, uiPreferences } from './preferences.mjs';
import { contextSize, qaPassedSince } from './transcript.mjs';
import { isPlanFile, reviewDelegation } from './team.mjs';
import { describeProject, detectProject } from './project.mjs';
import { findSecretInPrompt, redact } from './secrets.mjs';

const STATE_DIR = path.join(ADIF_HOME, 'state');
const STATE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const CODE = /\.(m?[jt]sx?|c[jt]s|vue|svelte|astro|py|php|rb|go|rs|java|kts?|scala|cs|c|cc|cpp|h|hpp|swift|dart|ex|exs|sh|sql)$/i;
const UI = /\.(css|scss|sass|less|html|[jt]sx|vue|svelte|astro|blade\.php)$/i;
const TEST_FILE = /\.(test|spec|stories)\.\w+$/i;
const BROWSER = /^mcp__.*(chrome|browser|playwright|puppeteer|viewport)/i;
const LARGE_CONTEXT = 200_000;
const ALLOW_SECRET = 'adif:allow';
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

const runsCheck = (command) => commandsIn(command).some((words) => CHECK.test(words.join(' ')));

const readConfig = () => {
  try { return JSON.parse(fs.readFileSync(path.join(ADIF_HOME, 'config.json'), 'utf8')) ?? {}; } catch { return {}; }
};

const PROTECTED = /^(staging|main|master|production|develop)$/;

function currentBranch(cwd) {
  try { return execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim(); } catch { return ''; }
}

// Merges, PRs and pushes to a shared branch; a bare push counts when the current branch is shared.
function publishes(words, cwd) {
  if (words[0] !== 'git' && !(words[0] === 'gh' && words[1] === 'pr' && words[2] === 'create')) return false;
  if (words[0] === 'gh') return true;
  if (words[1] === 'merge') return !words.some((w) => w === '--abort' || w === '--quit');
  if (words[1] !== 'push' || words.includes('--delete') || words.includes('-d')) return false;
  const args = words.slice(2).filter((w) => !w.startsWith('-'));
  const refs = args.slice(1);
  if (!refs.length) return PROTECTED.test(currentBranch(cwd));
  return refs.some((ref) => PROTECTED.test(ref.split(':').pop().replace(/^\+/, '').replace(/^refs\/heads\//, '')) || (ref === 'HEAD' && PROTECTED.test(currentBranch(cwd))));
}

// Team on, code changed, and no QA PASS since: say so once. Never blocks.
function reviewMerge(session, command, transcript, cwd) {
  if (!session || readConfig().orchestrator !== true) return null;
  if (!commandsIn(command).some((words) => publishes(words, cwd))) return null;
  const state = readState(session);
  if (!state.codeAt || state.gate === state.codeAt || qaPassedSince(transcript, state.codeAt)) return null;
  writeState(session, { ...state, gate: state.codeAt });
  return preToolUse({ additionalContext: 'ADIF: code changed in this session and no adif-qa result with "Verdict: PASS" was seen since. Do not merge, push to a shared branch, open a PR or deploy while the last verdict is FAIL or INCOMPLETE or QA has not run, unless the user decided so after seeing the gaps. Run QA, or tell the user plainly what was not verified.' });
}

const preToolUse = (fields) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...fields } });

// Claude and Antigravity can ask the user; Codex and OpenCode can only refuse.
const confirm = (reason, agent) => preToolUse(['claude', 'antigravity'].includes(agent)
  ? { permissionDecision: 'ask', permissionDecisionReason: `ADIF: ${reason}. Confirm that this is intended.` }
  : { permissionDecision: 'deny', permissionDecisionReason: `ADIF: ${reason}. Use a safer alternative, or tell the user why it is needed so they can run it themselves.` });

const list = (items) => items.slice(0, 5).join('; ') + (items.length > 5 ? `; and ${items.length - 5} more` : '');

function reviewDebug(session, debug) {
  if (!session || !debug.length) return null;
  const state = readState(session);
  const seen = crypto.createHash('sha256').update(debug.join('\n')).digest('hex').slice(0, 16);
  if (state.debug === seen) return null;
  writeState(session, { ...state, debug: seen });
  return preToolUse({
    permissionDecision: 'deny',
    permissionDecisionReason: `ADIF: this commit adds debug output: ${list(debug)}. Remove what was left by accident. If it is intentional, run the same commit again.`,
  });
}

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
  return preToolUse({ additionalContext });
}

// A member that never reported back stops counting after this time.
const MEMBER_TIMEOUT = 2 * 60 * 60 * 1000;
const working = (state) => Object.fromEntries(Object.entries(state.members ?? {}).filter(([, since]) => Date.now() - since < MEMBER_TIMEOUT));

const describeContext = (cwd, kind) => {
  const general = generalPreferences();
  return [describeProject(detectProject(cwd)), general && `User's working preferences:\n${general}`, uiPreferences(kind, cwd)];
};

// Keeping the record must never stop the checks that follow it.
const attempt = (task) => { try { return task(); } catch { return undefined; } };

const handlers = {
  SessionStart({ session_id, cwd, source }) {
    pruneState();
    attempt(pruneCreated);
    if (session_id && source === 'compact') writeState(session_id, { ...readState(session_id), large: undefined });
    const kind = detectUi(cwd);
    const ui = uiPreferences(kind, cwd);
    if (session_id && (ui || readState(session_id).ui)) writeState(session_id, { ...readState(session_id), ui: ui ? kind : undefined });
    // Resumed and compacted sessions still have their own history.
    const repository = findRepository(cwd);
    const fresh = !['resume', 'compact'].includes(source);
    const note = fresh ? describeNote(loadNote(repository ?? path.resolve(cwd), !repository)) : '';
    const additionalContext = [...describeContext(cwd, kind), note].filter(Boolean).join('\n\n');
    return additionalContext ? { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } } : null;
  },

  UserPromptSubmit({ session_id, prompt, transcript_path }) {
    if (typeof prompt !== 'string') return null;
    const secret = prompt.includes(ALLOW_SECRET) ? null : findSecretInPrompt(prompt);
    if (secret) {
      return {
        decision: 'block',
        reason: `ADIF: pesan ini tidak dikirim karena tampaknya berisi kredensial (${secret}). Simpan di file .env, lalu sebutkan nama variabelnya saja. Jika memang sengaja, kirim ulang dengan menambahkan ${ALLOW_SECRET}.\nThis message was not sent because it seems to contain a credential. Put it in .env and mention only the variable name, or resend with ${ALLOW_SECRET} if intended.`,
      };
    }
    if (!session_id) return null;
    const state = { ...readState(session_id), request: redact(prompt).slice(0, 400) };
    const size = state.large ? 0 : contextSize(transcript_path);
    if (size > LARGE_CONTEXT) state.large = true;
    writeState(session_id, state);
    if (size <= LARGE_CONTEXT) return null;
    return {
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: `ADIF: this conversation holds about ${Math.round(size / 1000)}k tokens, and every step reads them again. Only if this message starts a task unrelated to the conversation so far, end your reply with one sentence suggesting that the user start the next task in a new session with /clear. Otherwise do not mention this.`,
      },
    };
  },

  async PreToolUse(event, agent) {
    const { session_id, tool_name, tool_input, cwd, transcript_path } = event;
    if (tool_name === 'Bash' && attempt(() => deletesOnlyCreated(event, agent === 'claude'))) {
      // Codex takes approvals through PermissionRequest; here it only needs no refusal.
      return agent === 'codex' ? null : preToolUse({ permissionDecision: 'allow', permissionDecisionReason: 'ADIF: deletes only what an agent created' });
    }
    attempt(() => noteStart(event));
    const reason = assess(tool_name, tool_input, cwd);
    if (reason) return confirm(reason, agent);
    if (['Agent', 'Task'].includes(tool_name)) {
      const problem = reviewDelegation(tool_input);
      return problem ? preToolUse({ permissionDecision: 'deny', permissionDecisionReason: `ADIF: ${problem}` }) : null;
    }
    if (agent === 'claude' && isPlanFile(tool_name, tool_input?.file_path)) return preToolUse({ permissionDecision: 'allow', permissionDecisionReason: 'ADIF plan file' });
    const command = commandOf(tool_name, tool_input);
    if (!command) return uiContext(session_id, tool_input?.file_path, cwd);

    const { secrets, debug } = reviewCommit(command, cwd);
    if (secrets.length) return confirm(`this commit contains what looks like a credential: ${list(secrets)}`, agent);
    const leftovers = reviewDebug(session_id, debug);
    if (leftovers) return leftovers;

    const gate = reviewMerge(session_id, command, transcript_path, cwd);
    if (gate) return gate;

    if (!readConfig().packageCheck || !packagesIn(command).length) return null;
    const { problems, notes } = await reviewPackages(command, cwd);
    if (problems.length) return confirm(list([...problems, ...notes]), agent);
    return notes.length ? preToolUse({ additionalContext: `ADIF package check: ${list(notes)}. Mention this to the user if it matters.` }) : null;
  },

  // Codex asks through this event; no answer leaves the normal prompt in place.
  PermissionRequest(event) {
    if (event.tool_name !== 'Bash' || !attempt(() => deletesOnlyCreated(event, false))) return null;
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  },

  // A failed command can still have created files.
  PostToolUseFailure(event) {
    attempt(() => noteEnd(event));
    return null;
  },

  PostToolUse(event) {
    const { session_id, tool_name, tool_input, cwd } = event;
    attempt(() => noteEnd(event));
    if (!session_id || !tool_input) return null;
    const files = changedFiles(tool_name, tool_input);
    const code = files.some((file) => CODE.test(file));
    const ui = files.some(isUi);
    const state = readState(session_id);
    const next = { ...state };
    if (code) { next.code = state.code ?? 'changed'; next.codeAt = Date.now(); }
    if (ui) next.view = state.view ?? 'changed';
    if (runsCheck(commandOf(tool_name, tool_input))) delete next.code;
    if (BROWSER.test(tool_name)) delete next.view;
    if (files[0]) next.root = findRepository(path.dirname(path.resolve(cwd, files[0]))) ?? path.resolve(cwd);
    if (next.codeAt !== state.codeAt || next.code !== state.code || next.view !== state.view || next.root !== state.root) writeState(session_id, next);
    return null;
  },

  // Members start without this session's context, so they get the same preferences.
  SubagentStart({ session_id, agent_id, cwd }) {
    if (session_id && agent_id) {
      const state = readState(session_id);
      writeState(session_id, { ...state, members: { ...working(state), [agent_id]: Date.now() } });
    }
    const additionalContext = describeContext(cwd, detectUi(cwd)).filter(Boolean).join('\n\n');
    return additionalContext ? { hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext } } : null;
  },

  SubagentStop({ session_id, agent_id }) {
    if (!session_id || !agent_id) return null;
    const state = readState(session_id);
    const members = working(state);
    delete members[agent_id];
    writeState(session_id, { ...state, members });
    return null;
  },

  // Each kind of unchecked change is mentioned once until a check clears it.
  Stop({ session_id, stop_hook_active, cwd, last_assistant_message }) {
    if (!session_id) return null;
    const state = readState(session_id);
    // The lead rests while a member works; a reminder now would wake it for nothing.
    if (Object.keys(working(state)).length) return null;
    if (state.root && typeof last_assistant_message === 'string' && last_assistant_message.trim()) {
      const unchecked = [state.code && 'automated checks', state.view && 'the interface in a browser'].filter(Boolean);
      saveNote(state.root, { request: state.request, message: last_assistant_message, unchecked });
    }
    if (stop_hook_active) return null;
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
  const agent = process.argv[2] ?? 'claude';
  const raw = JSON.parse(fs.readFileSync(0, 'utf8'));
  // Antigravity events are translated both ways; the others already speak Claude's JSON.
  const event = agent === 'antigravity' ? fromAntigravity(raw) : raw;
  const response = event && await handlers[event.hook_event_name]?.({ ...event, cwd: event.cwd || process.cwd() }, agent);
  const output = agent === 'antigravity' ? toAntigravity(response, event?.hook_event_name) : response;
  if (output) process.stdout.write(JSON.stringify(output));
} catch (error) {
  if (process.env.ADIF_DEBUG) process.stderr.write(`${error.stack}\n`);
}
