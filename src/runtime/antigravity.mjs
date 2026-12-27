import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
// Antigravity speaks its own hook JSON. This is the only place that knows it:
// events become the Claude-shaped ones hook.mjs handles, and replies go back.
const TOOLS = {
  run_command: 'Bash',
  write_to_file: 'Write', write_file: 'Write',
  replace_file_content: 'Edit', multi_replace_file_content: 'Edit', edit_file: 'Edit',
  view_file: 'Read', read_file: 'Read',
  grep_search: 'Grep',
  invoke_subagent: 'Agent',
};

const FILE_KEYS = ['TargetFile', 'AbsolutePath', 'FilePath', 'file_path', 'path', 'Path'];
const first = (args, keys) => keys.map((key) => args?.[key]).find((value) => typeof value === 'string');

function toolInput(tool, args = {}) {
  if (tool === 'Bash') return { command: first(args, ['CommandLine', 'command', 'Command']) ?? '', ...(typeof args.Cwd === 'string' && { cwd: args.Cwd }) };
  if (tool === 'Agent') return { subagent_type: first(args, ['agent', 'Agent', 'name', 'subagent_type']), prompt: first(args, ['prompt', 'Prompt', 'task', 'Task']) ?? '' };
  const file = first(args, FILE_KEYS);
  return file === undefined ? { ...args } : { ...args, file_path: file };
}

const EVENTS = { SessionStart: 'SessionStart', PreInvocation: 'UserPromptSubmit', PreToolUse: 'PreToolUse', PostToolUse: 'PostToolUse', Stop: 'Stop' };

/** Returns the Claude-shaped event, or null for an event ADIF does not use. */
export function fromAntigravity(event) {
  const name = EVENTS[event?.hookEventName];
  if (!name) return null;
  const tool = TOOLS[event.toolCall?.name] ?? event.toolCall?.name;
  return {
    hook_event_name: name,
    session_id: event.conversationId,
    transcript_path: event.transcriptPath,
    cwd: event.cwd,
    prompt: event.lastUserInput,
    tool_name: tool,
    tool_use_id: event.toolCall?.id,
    tool_input: event.toolCall ? toolInput(tool, event.toolCall.args) : undefined,
    stop_hook_active: event.continuationActive === true,
  };
}

const SKIP = '--dangerously-skip-permissions';

// Antigravity ignores "ask" when permissions are skipped, and the hook input does not say so,
// so look for the flag on the processes above this one. Any failure means "not skipped".
export function skipsPermissions(start = process.ppid) {
  let pid = start;
  for (let level = 0; level < 8 && pid > 1; level++) {
    try {
      if (process.platform === 'linux') {
        if (fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(SKIP)) return true;
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      } else {
        const [ppid, ...args] = execFileSync('ps', ['-o', 'ppid=,args=', '-p', String(pid)], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\s+/);
        if (args.includes(SKIP)) return true;
        pid = Number(ppid);
      }
    } catch { return false; }
  }
  return false;
}

const inject = (text) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });

/** Turns a Claude-shaped reply into Antigravity's, or null when there is nothing to say. */
export function toAntigravity(response, name) {
  if (!response) return null;
  const special = response.hookSpecificOutput;
  if (name === 'PreToolUse') {
    const decision = special?.permissionDecision;
    // Plain "allow" would leave Antigravity's own prompt in place.
    if (decision === 'allow') return { decision: 'auto_approve', reason: special.permissionDecisionReason };
    if (decision !== 'ask' && decision !== 'deny') return null;
    const reason = special.permissionDecisionReason;
    if (decision === 'ask' && skipsPermissions()) return { decision: 'deny', reason: `${reason} Permissions are skipped in this session, so ADIF denies instead of asking. Ask the user to confirm in chat, then they can run it themselves or re-run without ${SKIP}.` };
    return { decision: decision === 'ask' ? 'force_ask' : 'deny', reason };
  }
  if (name === 'UserPromptSubmit') {
    if (response.decision === 'block') return { injectSteps: [{ errorMessage: { userMessage: response.reason } }], terminationBehavior: 'terminate' };
    return special?.additionalContext ? inject(special.additionalContext) : null;
  }
  if (name === 'SessionStart') return special?.additionalContext ? inject(special.additionalContext) : null;
  if (name === 'Stop') return response.decision === 'block' ? { decision: 'continue', reason: response.reason } : null;
  return null;
}
