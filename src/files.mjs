import fs from 'node:fs';
import path from 'node:path';

export const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

/** Replaces a file atomically, following symlinks and keeping its mode. */
export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const exists = fs.existsSync(file);
  const target = exists ? fs.realpathSync(file) : file;
  const mode = exists ? fs.statSync(target).mode & 0o777 : 0o600;
  const temp = `${target}.adif-${process.pid}`;
  try {
    fs.writeFileSync(temp, text, { mode });
    fs.chmodSync(temp, mode);
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export const isManaged = (text) => /^(<!-- |# |\/\/ |---\n# )Managed by ADIF\./.test(text ?? '');

/** Plans one file that belongs entirely to ADIF; `text` null removes it. */
export function managedFile(file, text) {
  const current = readText(file);
  if (current === null) return text === null ? [] : [{ file, text }];
  if (isManaged(current)) return [{ file, text }];
  if (text === null) return [];
  throw new Error(`${file} exists and was not created by ADIF. Rename it and try again; nothing was changed.`);
}

export function removeEmptyDir(dir) {
  try { fs.rmdirSync(dir); } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
  }
}
