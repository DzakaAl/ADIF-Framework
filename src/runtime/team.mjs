import fs from 'node:fs';
import path from 'node:path';
import { ADIF_HOME } from './preferences.mjs';

const PLANS = path.join(ADIF_HOME, 'plans');

/** True for Markdown files directly inside ADIF's own plan folder. */
export function isPlanFile(tool, file) {
  if (!['Read', 'Write', 'Edit'].includes(tool) || typeof file !== 'string' || !path.isAbsolute(file)) return false;
  if (path.dirname(path.resolve(file)) !== PLANS || !/^[\w.-]+\.md$/.test(path.basename(file))) return false;
  // A link could lead a permitted write somewhere else.
  const links = [PLANS, path.resolve(file)].map((p) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink());
  return !links.some(Boolean);
}

/** A worker only starts from a saved plan, since it sees nothing else. */
export function reviewDelegation(input) {
  if (input?.subagent_type !== 'adif-worker') return null;
  const mentioned = String(input.prompt ?? '').match(/[\w.-]+\.md\b/g) ?? [];
  if (mentioned.some((name) => fs.existsSync(path.join(PLANS, name)))) return null;
  return `adif-worker needs an approved plan. Save it in ${PLANS} and include its path in the prompt.`;
}
