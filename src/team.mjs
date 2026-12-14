// The optional team: one definition per role, rendered in each agent's format.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const POLICY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'policy');
const read = (...name) => fs.readFileSync(path.join(POLICY, ...name), 'utf8');

const ROLES = {
  worker: {
    description: 'Implements a plan the user approved and the lead saved to a plan file. Requires the path of that file.',
    claude: { model: 'sonnet' },
    codex: 'gpt-6.1-terra',
  },
  qa: {
    description: 'Independently tests finished work against its plan file and reports PASS or FAIL. Never edits the project.',
    claude: { model: 'sonnet', disallowed: ['Edit', 'Write', 'NotebookEdit'] },
    codex: 'gpt-6.1-terra',
  },
  quick: {
    description: 'Does one small self-contained chore: searching many files, summarising long text or drafting a message.',
    claude: { model: 'haiku' },
    codex: 'gpt-6-luna',
  },
};

export const ROLE_NAMES = Object.keys(ROLES).map((role) => `adif-${role}`);

export const teamPolicy = (plans) => read('orchestrator.md').replaceAll('{{PLANS}}', plans.replace(/\\/g, '/'));

export const claudeAgents = () => Object.entries(ROLES).map(([role, { description, claude }]) => ({
  name: `adif-${role}.md`,
  text: `---
# Managed by ADIF. Edits are replaced on update.
name: adif-${role}
description: ${description}
model: ${claude.model}
disallowedTools: ${['Agent', ...(claude.disallowed ?? [])].join(', ')}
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
