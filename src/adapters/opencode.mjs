import path from 'node:path';
import { isManaged, managedFile, readText } from '../files.mjs';
import { LEGACY_AGENTS, opencodeAgents, teamPolicy } from '../team.mjs';

const BEGIN = '<!-- ADIF:BEGIN -->';
const END = '<!-- ADIF:END -->';
const BLOCK = new RegExp(`\\n?${BEGIN}[\\s\\S]*?${END}\\n?`);

// The plugin has no dependencies. It forwards OpenCode's events to ADIF's hook runtime
// in Claude's JSON shape and turns a refusal into an error, which stops the tool.
const pluginText = (node, hook) => `// Managed by ADIF. Edits are replaced on update; remove with \`adif uninstall\`.
import { spawnSync } from 'node:child_process';

const NODE = ${JSON.stringify(node)};
const HOOK = ${JSON.stringify(hook)};
const NAMES = { bash: 'Bash', read: 'Read', write: 'Write', edit: 'Edit', grep: 'Grep', task: 'Task' };

// A crash, a timeout or unreadable output all mean "no opinion": the agent is never blocked by ADIF's own failure.
function ask(event) {
  try {
    const run = spawnSync(NODE, [HOOK, 'opencode'], { input: JSON.stringify(event), encoding: 'utf8', timeout: 10000 });
    return run.status === 0 && run.stdout ? JSON.parse(run.stdout) : null;
  } catch { return null; }
}

const input = (args = {}) => ({ ...args, ...(args.filePath === undefined ? {} : { file_path: args.filePath }) });

export const ADIF = async ({ directory, client }) => {
  const started = new Set();
  const approved = new Set();
  return {
    'tool.execute.before': async (event, output) => {
      const reply = ask({ hook_event_name: 'PreToolUse', session_id: event.sessionID, cwd: directory, tool_use_id: event.callID, tool_name: NAMES[event.tool] ?? event.tool, tool_input: input(output.args) });
      const refusal = reply?.hookSpecificOutput;
      if (refusal?.permissionDecision === 'deny' || refusal?.permissionDecision === 'ask') throw new Error(refusal.permissionDecisionReason);
      if (refusal?.permissionDecision === 'allow' && event.callID) approved.add(event.callID);
    },
    'tool.execute.after': async (event) => {
      approved.delete(event.callID);
      if (['bash', 'write', 'edit'].includes(event.tool)) ask({ hook_event_name: 'PostToolUse', session_id: event.sessionID, cwd: directory, tool_use_id: event.callID, tool_name: NAMES[event.tool], tool_input: input(event.args) });
    },
    // Answers OpenCode's own prompt for a call that only deletes what an agent created.
    event: async ({ event }) => {
      const request = event?.type === 'permission.asked' ? event.properties : null;
      if (!approved.has(request?.tool?.callID) || !['bash', 'external_directory'].includes(request.permission)) return;
      try { await client?.permission?.reply?.({ requestID: request.id, reply: 'once' }); } catch { /* the prompt stays */ }
    },
    'chat.message': async (event, output) => {
      const prompt = (output.parts ?? []).filter((part) => part.type === 'text').map((part) => part.text).join('\\n');
      const reply = ask({ hook_event_name: 'UserPromptSubmit', session_id: event.sessionID, cwd: directory, prompt });
      if (reply?.decision === 'block') throw new Error(reply.reason);
    },
    'experimental.chat.system.transform': async (event, output) => {
      if (!event.sessionID || started.has(event.sessionID)) return;
      started.add(event.sessionID);
      const context = ask({ hook_event_name: 'SessionStart', session_id: event.sessionID, cwd: directory })?.hookSpecificOutput?.additionalContext;
      if (context) output.system.push(context);
    },
  };
};
`;

const teamFiles = (dir, ctx) => [
  ...opencodeAgents().flatMap(({ name, text }) => managedFile(path.join(dir, 'agents', name), ctx?.team ? text : null)),
  ...LEGACY_AGENTS.opencode.flatMap((name) => managedFile(path.join(dir, 'agents', name), null)),
];

export default {
  id: 'opencode',
  label: 'OpenCode',
  support: 'experimental',
  binary: 'opencode',
  provides: ['policy block in the global AGENTS.md', 'a plugin (plugins/adif.js) that blocks dangerous tool calls and checks prompts'],
  notes: [
    'Tested with opencode 1.19.6 only. OpenCode plugins cannot ask the user, so a risky action is refused with an explanation instead of being confirmed.',
    'Plugin hooks do not run for subagent tool calls (upstream issue anomalyco/opencode#5894), so a subagent is not covered by the guard.',
    'No end-of-turn reminders: OpenCode has no hook that can keep the agent working after it stops.',
  ],
  dir: ({ home, env }) => env.OPENCODE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode'),

  install(ctx) {
    const dir = this.dir(ctx);
    const rules = path.join(dir, 'AGENTS.md');
    const base = (readText(rules) ?? '').replace(BLOCK, '');
    const plugin = pluginText(process.execPath, path.join(ctx.runtime, 'hook.mjs'));
    return [
      { file: rules, text: `${base}\n${BEGIN}\n${ctx.policy.trim()}\n${ctx.team ? `\n${teamPolicy(ctx.plans).trim()}\n` : ''}${END}\n` },
      ...teamFiles(dir, ctx),
      ...managedFile(path.join(dir, 'plugins', 'adif.js'), plugin),
    ];
  },

  uninstall(ctx, originalOf) {
    const dir = this.dir(ctx);
    const rules = path.join(dir, 'AGENTS.md');
    const changes = [];
    const current = readText(rules);
    if (current !== null && BLOCK.test(current)) {
      const text = current.replace(BLOCK, '');
      changes.push({ file: rules, text: text || originalOf(rules) === '' ? text : null });
    }
    return [...changes, ...managedFile(path.join(dir, 'plugins', 'adif.js'), null), ...teamFiles(dir)];
  },

  problems(ctx) {
    const dir = this.dir(ctx);
    const found = [];
    if (!readText(path.join(dir, 'AGENTS.md'))?.includes(BEGIN)) found.push('policy block is missing from AGENTS.md');
    const plugin = readText(path.join(dir, 'plugins', 'adif.js'));
    if (!isManaged(plugin)) found.push('plugin is missing');
    else if (plugin !== pluginText(process.execPath, path.join(ctx.runtime, 'hook.mjs'))) found.push('plugin points to another runtime or is outdated');
    if (ctx.team && teamFiles(dir, ctx).some(({ file, text }) => readText(file) !== text)) found.push('team files are missing or outdated');
    return found;
  },
};
