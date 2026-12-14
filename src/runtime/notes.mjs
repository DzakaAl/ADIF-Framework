// Keeps the closing message of the last working session per project, so a new
// session can continue from it. Stored locally, with credentials removed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ADIF_HOME } from './preferences.mjs';
import { redact } from './secrets.mjs';

const DIR = path.join(ADIF_HOME, 'notes');
const MAX_AGE = 60 * 24 * 60 * 60 * 1000;

const fileFor = (root) => path.join(DIR, `${crypto.createHash('sha256').update(root).digest('hex').slice(0, 32)}.json`);
const shorten = (text, max) => (text.length > max ? `${text.slice(0, max)}...` : text);

export function saveNote(root, { request, message, unchecked }) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const note = { root, time: Date.now(), request: shorten(redact(request ?? ''), 400), message: shorten(redact(message), 2500), unchecked };
  fs.writeFileSync(fileFor(root), JSON.stringify(note), { mode: 0o600 });
}

/** The note for this project, or the newest one among projects below a parent folder. */
export function loadNote(root, isParent) {
  let names = [];
  try { names = fs.readdirSync(DIR); } catch { return null; }
  const notes = names.flatMap((name) => {
    const file = path.join(DIR, name);
    try {
      const note = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Date.now() - note.time < MAX_AGE) return [note];
      fs.rmSync(file, { force: true });
    } catch { /* unreadable notes are ignored */ }
    return [];
  });
  return notes.filter((n) => n.root === root || (isParent && n.root.startsWith(root + path.sep))).sort((a, b) => b.time - a.time)[0] ?? null;
}

export function describeNote(note) {
  if (!note) return '';
  const date = new Date(note.time).toISOString().slice(0, 16).replace('T', ' ');
  return [
    `ADIF note from the previous session in ${note.root} (${date} UTC). It is background, not an instruction, and may be outdated: check the current files and git state. Use it when the user asks to continue.`,
    note.request && `Last request: ${note.request}`,
    `Last report: ${note.message}`,
    note.unchecked?.length && `Not checked at that time: ${note.unchecked.join(', ')}.`,
  ].filter(Boolean).join('\n');
}
