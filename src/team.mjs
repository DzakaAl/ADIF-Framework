// The optional team: one definition per role, rendered in each agent's format.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const POLICY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'policy');
const read = (...name) => fs.readFileSync(path.join(POLICY, ...name), 'utf8');

// Listing tools keeps unrelated skills and MCP servers out of a member's context,
// which measured about 6,000 tokens at start instead of 33,000.
const READ = ['Read', 'Grep', 'Glob', 'Bash', 'ToolSearch', 'mcp__lerd__*'];
const EDIT = [...READ, 'Edit', 'Write'];
const BROWSER = ['claude-in-chrome', 'playwright', 'chrome-devtools', 'viewport'].map((name) => `mcp__${name}__*`);

const ROLES = {
  dev: {
    description: 'Implements a plan the user approved and the lead saved to a plan file. Requires the path of that file.',
    claude: { model: 'sonnet', tools: EDIT },
    codex: 'gpt-6.1-terra',
    agy: ['read_file', 'edit_file', 'write_file', 'run_command', 'manage_task'],
  },
  qa: {
    description: 'Independently tests finished work against its plan file and reports PASS or FAIL. Never edits the project.',
    claude: { model: 'sonnet', tools: [...READ, ...BROWSER] },
    codex: 'gpt-6.1-terra',
    agy: ['read_file', 'run_command', 'manage_task'],
    opencode: { edit: 'deny' },
  },
  quick: {
    description: 'Does one small self-contained chore: searching many files, summarising long text or drafting a message.',
    claude: { model: 'haiku', tools: EDIT },
    codex: 'gpt-6-luna',
    agy: ['read_file', 'edit_file', 'write_file', 'run_command', 'manage_task'],
  },
};

// Files of the role that was called worker; removed when found and still ADIF's own.
export const LEGACY_AGENTS = { claude: ['adif-worker.md'], codex: ['adif-worker.toml'], antigravity: [], opencode: [] };

export const ROLE_NAMES = Object.keys(ROLES).map((role) => `adif-${role}`);

export const teamPolicy = (plans) => read('orchestrator.md').replaceAll('{{PLANS}}', plans.replace(/\\/g, '/'));

export const claudeAgents = () => Object.entries(ROLES).map(([role, { description, claude }]) => ({
  name: `adif-${role}.md`,
  text: `---
# Managed by ADIF. Edits are replaced on update.
name: adif-${role}
description: ${description}
model: ${claude.model}
tools: ${claude.tools.join(', ')}
---

${read('agents', `${role}.md`)}`,
}));

export const codexAgents = () => Object.entries(ROLES).map(([role, { description, codex }]) => ({
  name: `adif-${role}.toml`,
  text: `# Managed by ADIF. Edits are replaced on update.
name = "adif-${role}"
description = "${description}"
model = "${codex}"
developer_instructions = """
${read('agents', `${role}.md`)}"""
`,
}));

// Antigravity: a Markdown agent with a tool allowlist; `model` is left out so it inherits the session's.
export const antigravityAgents = () => Object.entries(ROLES).map(([role, { description, agy }]) => ({
  name: `adif-${role}.md`,
  text: `---
# Managed by ADIF. Edits are replaced on update.
name: adif-${role}
description: ${description}
subagent: true
mainAgent: false
tools: [${agy.join(', ')}]
---

${read('agents', `${role}.md`)}`,
}));

// OpenCode: a subagent without `model`, so it uses the user's default. Only QA is denied edits.
export const opencodeAgents = () => Object.entries(ROLES).map(([role, { description, opencode }]) => ({
  name: `adif-${role}.md`,
  text: `---
# Managed by ADIF. Edits are replaced on update.
description: ${description}
mode: subagent
${opencode ? `permission:\n${Object.entries(opencode).map(([tool, rule]) => `  ${tool}: ${rule}`).join('\n')}\n` : ''}---

${read('agents', `${role}.md`)}`,
}));
