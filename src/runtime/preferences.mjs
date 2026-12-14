// Optional personal preferences in ~/.adif/preferences, written by the user.
// ADIF only decides which of them apply to the project being worked on.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ADIF_HOME = process.env.ADIF_HOME || path.join(os.homedir(), '.adif');
const MAX_LENGTH = 4000;
const UI_FILES = { bagisto: 'ui-bagisto.md', app: 'ui-app.md', web: 'ui.md' };
const APP_DEPS = ['electron', 'expo', 'react-native', '@tauri-apps/api'];

const readText = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
const readJson = (file) => { try { return JSON.parse(readText(file)) ?? {}; } catch { return {}; } };

const isBagisto = (dir) =>
  fs.existsSync(path.join(dir, 'packages', 'Webkul')) ||
  Object.keys(readJson(path.join(dir, 'composer.json')).require ?? {}).some((name) => name.startsWith('bagisto/'));

function isApp(dir) {
  if (['Cargo.toml', 'pubspec.yaml', 'src-tauri'].some((name) => fs.existsSync(path.join(dir, name)))) return true;
  const pkg = readJson(path.join(dir, 'package.json'));
  return APP_DEPS.some((name) => name in { ...pkg.dependencies, ...pkg.devDependencies });
}

// The folder and its parents, up to the repository root.
function lineage(start) {
  const dirs = [];
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (fs.existsSync(path.join(dir, '.git'))) return { dirs, inRepo: true };
    if (dir === path.dirname(dir) || dir === os.homedir()) return { dirs, inRepo: false };
  }
}

/** Returns 'bagisto', 'app' or 'web', or null for a folder holding mixed projects. */
export function detectUi(start) {
  const { dirs, inRepo } = lineage(start);
  if (dirs.some(isBagisto)) return 'bagisto';
  if (dirs.some(isApp)) return 'app';
  if (!inRepo) {
    let children = [];
    try { children = fs.readdirSync(start, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { /* unreadable */ }
    if (children.some((e) => isBagisto(path.join(start, e.name)))) return null;
  }
  return 'web';
}

const load = (name) => readText(path.join(ADIF_HOME, 'preferences', name)).trim().slice(0, MAX_LENGTH);

export const generalPreferences = () => load('general.md');

export function uiPreferences(kind, start) {
  const text = kind ? load(UI_FILES[kind]) : '';
  if (!text) return '';
  const design = lineage(start).dirs.some((dir) => fs.existsSync(path.join(dir, 'DESIGN.md')));
  return `User's UI preferences for this project (${kind}); they replace any UI style given earlier in this session:\n${text}` +
    (design ? '\nThis project has a DESIGN.md: it takes precedence over these preferences.' : '');
}

/** The repository root that contains a folder, or null. */
export function findRepository(start) {
  const { dirs, inRepo } = lineage(start);
  return inRepo ? dirs.at(-1) : null;
}
