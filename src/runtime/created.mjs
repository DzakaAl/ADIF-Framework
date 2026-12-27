// Remembers what agents created outside the project, so that they can delete it without
// a question. A path is remembered when a tool call named it (in the command or in a script
// the command runs), it did not exist before the call and it did afterwards. Before every
// later call the remembered paths are looked at again: what appeared or changed between
// calls was not made by an agent, and stays protected even when a command replaces it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandOf, commandsIn, parse } from './guard.mjs';
import { ADIF_HOME } from './preferences.mjs';

const LOG = path.join(ADIF_HOME, 'state', 'created.jsonl');
const MAX_AGE = 7 * 24 * 60 * 60 * 1000;
const PRUNE_SIZE = 1024 * 1024;
const CLOCK = 20; // file systems stamp files with a slightly older clock
const MAX_ENTRIES = 200_000;
const MAX_TIME = 4000;
const MAX_WORDS = 200;
const SCAN_ENTRIES = 10_000;
const SCAN_TIME = 400;
const MAX_FOREIGN = 200;
const MAX_SCRIPT = 64 * 1024;
const GENERATED = new Set(['node_modules', '.git']);
// Commands that create nothing. A long `sleep` must not claim what the user makes meanwhile.
const READ_ONLY = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'rg', 'wc', 'stat', 'pwd', 'cd', 'echo', 'printf', 'sleep', 'du', 'df', 'which', 'test', '[', 'true', 'rm', 'rmdir', 'ps', 'wait', 'kill']);
// Commands that may stand next to the deletion without changing what it hits.
const HARMLESS = new Set(['cd', 'ls', 'echo', 'true']);
// Installers and archives write new files with old dates. Anything else that does so may
// be moving a file of the user from another disk.
const KEEPS_DATES = /\b(tar|unzip|7z|composer|pip3?|uv|cargo|bundle|gem|git clone|git worktree add|(npm|pnpm|yarn|bun) (ci|i|install|add|create|init))\b/;
const MOVES = /\b(mv|rsync|rename(Sync)?|move)\b/;

const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
const inside = (child, parent) => child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const within = (child, parent) => child === parent || inside(child, parent);
const append = (entry) => {
  fs.mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
  fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
};
// null: does not exist; undefined: cannot tell.
const lstat = (file) => { try { return fs.lstatSync(file); } catch (error) { return error.code === 'ENOENT' ? null : undefined; } };

// The real location of a path, without following the path itself when it is a link.
function locate(file) {
  const parent = path.dirname(file);
  if (parent === file) return file;
  try { return path.join(fs.realpathSync(parent), path.basename(file)); } catch { return path.join(locate(parent), path.basename(file)); }
}

const expandHome = (word) => word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir());

/** The folder a command runs in; some agents pass it as an argument. */
function folderOf({ cwd, tool_input }) {
  const own = ['workdir', 'cwd', 'Cwd'].map((key) => tool_input?.[key]).find((value) => typeof value === 'string' && value);
  return own ? path.resolve(cwd, expandHome(own)) : cwd;
}

const isPlain = (word) => word && word.length < 1024 && !/[\0\n$*?`]/.test(word) && !word.startsWith('-');

// Text of the script files that a command names, or that it passes to a shell.
function scriptText(words, bases) {
  let text = '';
  for (const word of words) {
    for (const base of bases) {
      const file = path.resolve(base, word);
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size > MAX_SCRIPT || !/(\.(sh|bash|zsh|[cm]?[jt]s|py|rb|php|pl)|(^|\/)(Makefile|makefile|justfile)|\/[^./]+)$/.test(file)) continue;
        const body = fs.readFileSync(file, 'utf8');
        if (!body.includes('\0')) text += `${body}\n`;
      } catch { /* not a file */ }
    }
    if (text.length > MAX_SCRIPT * 2) break;
  }
  return text;
}

// Paths that a call names: in the command, or written out in a script it runs.
function namedPaths(command, cwd) {
  const variables = new Map();
  const words = [];
  for (const { words: list } of parse(command).commands) {
    for (const raw of list) {
      const word = expandHome(raw.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => variables.get(a ?? b) ?? all));
      const assignment = /^(\w+)=(.*)$/s.exec(word);
      if (assignment) variables.set(assignment[1], expandHome(assignment[2]));
      words.push(assignment ? expandHome(assignment[2]) : word.replace(/^--?[\w-]+=/, ''));
    }
  }
  const all = commandsIn(command);
  const bases = [cwd];
  for (const list of all) if (list[0] === 'cd' && list[1]) bases.push(path.resolve(bases.at(-1), expandHome(list[1])));
  const plain = [...new Set([...words, ...all.flat().map(expandHome)])].filter(isPlain).slice(0, MAX_WORDS);
  const script = scriptText(plain, bases);
  const quoted = script.match(/(~|\$HOME|\$\{HOME\}|\.{1,2})?\/[^\s'"`;|&<>(),]+/g) ?? [];
  const fromScript = [...new Set(quoted.map(expandHome))].filter(isPlain).slice(0, MAX_WORDS);
  return {
    paths: [...new Set([...plain, ...fromScript].flatMap((word) => bases.map((base) => path.resolve(base, word))))].map(locate),
    dated: KEEPS_DATES.test(command) && !MOVES.test(command) && !MOVES.test(script),
  };
}

const callId = ({ tool_use_id, session_id, tool_name, tool_input }) =>
  hash(tool_use_id ? `${session_id}:${tool_use_id}` : `${session_id}:${tool_name}:${JSON.stringify(tool_input)}`);

const fileOf = (input) => [input?.file_path, input?.notebook_path].find((file) => typeof file === 'string');

function relevant({ tool_name, tool_input }) {
  if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool_name)) return fileOf(tool_input) !== undefined;
  const command = commandOf(tool_name, tool_input);
  if (!command) return false;
  const { commands, nested } = parse(command);
  return nested.length > 0 || command.includes('>') || commands.some(({ words }) => !READ_ONLY.has(words[0]));
}

function readLog() {
  let text = '';
  try { text = fs.readFileSync(LOG, 'utf8'); } catch { /* nothing recorded yet */ }
  const strings = (list) => Array.isArray(list) && list.every((item) => typeof item === 'string');
  const isValid = (entry) => Number.isFinite(entry?.t) && (
    (entry.k === 'start' && strings(entry.absent)) || (entry.k === 'end' && strings(entry.made)) || (entry.k === 'seen' && strings(entry.gone) && strings(entry.dropped) &&
      Array.isArray(entry.odd) && entry.odd.every((item) => typeof item?.[0] === 'string' && Number.isFinite(item[1]) && Number.isFinite(item[2]))));
  return text.split('\n').flatMap((line) => {
    try {
      const entry = JSON.parse(line);
      return isValid(entry) ? [entry] : [];
    } catch { return []; }
  });
}

/** Replays the log: open calls, paths made by agents, and what is not theirs. */
function load() {
  const open = new Map();
  const calls = [];
  const made = new Set();
  // What earlier looks found and could not explain, as [birth, change] times per path.
  const odd = new Map();
  for (const entry of readLog()) {
    if (Date.now() - entry.t > MAX_AGE) continue;
    if (entry.k === 'start') open.set(entry.id, entry);
    else if (entry.k === 'end') {
      const start = open.get(entry.id);
      if (!start) continue;
      open.delete(entry.id);
      calls.push({ from: Math.max(start.t, entry.from ?? 0) - CLOCK, to: entry.t, dated: start.dated });
      for (const file of entry.made) { made.add(file); odd.delete(file); }
    } else {
      for (const root of entry.gone) {
        made.delete(root);
        for (const file of odd.keys()) if (within(file, root)) odd.delete(file);
      }
      for (const root of entry.dropped) made.delete(root);
      for (const [file, ...times] of entry.odd) odd.set(file, [...(odd.get(file) ?? []), times]);
    }
  }
  const during = (time) => calls.some((call) => time >= call.from && time <= call.to);
  // Made during a call, and not changed by anyone between calls.
  const explains = (birth, change) => calls.some((call) => birth >= call.from && birth <= call.to && (call.dated || change >= call.from)) &&
    (change <= birth + CLOCK || during(change));
  // A folder's date changes with its contents, which are judged on their own.
  const timesOf = (stat) => [stat.birthtimeMs, stat.isDirectory() ? stat.birthtimeMs : stat.mtimeMs];
  const isOurs = (stat) => explains(...timesOf(stat));
  // Judged with every finished call known: work of a member that was still running then is
  // explained by now, while a call that was refused or interrupted never explains anything.
  const foreign = new Set([...odd].filter(([, list]) => list.some((times) => !explains(...times))).map(([file]) => file));
  return { open, made, odd, foreign, isOurs, timesOf };
}

// Visits a path and everything below it, until the callback returns false.
function walk(root, visit, { entries, time, skip = new Set() }) {
  const deadline = Date.now() + time;
  const pending = [root];
  let seen = 0;
  while (pending.length) {
    const file = pending.pop();
    const stat = lstat(file);
    if (stat === null) continue;
    if (stat === undefined || ++seen > entries || Date.now() > deadline) return false;
    if (visit(file, stat) === false) return false;
    if (!stat.isDirectory()) continue;
    let names;
    try { names = fs.readdirSync(file); } catch { return false; }
    for (const name of names) if (!skip.has(name)) pending.push(path.join(file, name));
  }
  return true;
}

// Looks at the remembered paths before a call can replace anything in them.
function inspect({ made, odd, isOurs, timesOf }) {
  const gone = [];
  const dropped = [];
  const found = [];
  for (const root of made) {
    if (lstat(root) === null) { gone.push(root); continue; }
    const mine = [];
    const complete = walk(root, (file, stat) => {
      const times = timesOf(stat);
      if (!isOurs(stat) && !odd.get(file)?.some(([birth, change]) => birth === times[0] && change === times[1])) mine.push([file, ...times]);
      return mine.length <= MAX_FOREIGN;
    }, { entries: SCAN_ENTRIES, time: SCAN_TIME, skip: GENERATED });
    // Too large to follow: from now on deleting it is a question again.
    if (complete) found.push(...mine);
    else dropped.push(root);
  }
  if (gone.length || dropped.length || found.length) append({ k: 'seen', t: Date.now(), gone, dropped, odd: found });
}

function pathsOf(event) {
  const command = commandOf(event.tool_name, event.tool_input);
  const cwd = folderOf(event);
  return command ? namedPaths(command, cwd) : { paths: [locate(path.resolve(cwd, fileOf(event.tool_input)))], dated: false };
}

/** Called before a tool runs. */
export function noteStart(event) {
  if (!relevant(event)) return;
  inspect(load());
  const { paths, dated } = pathsOf(event);
  const absent = new Set();
  // Missing parents are created along with the path, by `mkdir -p` or the Write tool.
  for (const file of paths) for (let at = file; !absent.has(hash(at)) && lstat(at) === null; at = path.dirname(at)) absent.add(hash(at));
  append({ k: 'start', id: callId(event), t: Date.now(), absent: [...absent], ...(dated && { dated }) });
}

/** Called after a tool ran. The duration excludes the time spent on a permission prompt. */
export function noteEnd(event) {
  if (!relevant(event)) return;
  const now = Date.now();
  const id = callId(event);
  const start = load().open.get(id);
  if (!start) return;
  const from = Number.isFinite(event.duration_ms) ? now - event.duration_ms : start.t;
  const absent = new Set(start.absent);
  const made = new Set();
  for (const file of pathsOf(event).paths) {
    for (let at = file; absent.has(hash(at)); at = path.dirname(at)) {
      const stat = lstat(at);
      if (stat && stat.birthtimeMs >= from - CLOCK && stat.birthtimeMs <= now) made.add(at);
    }
  }
  const top = [...made].filter((file) => ![...made].some((other) => inside(file, other)));
  append({ k: 'end', id, t: now, from, made: top });
}

export function pruneCreated() {
  let size = 0;
  try { size = fs.statSync(LOG).size; } catch { return; }
  if (size < PRUNE_SIZE) return;
  const kept = readLog().filter(({ t }) => Date.now() - t < MAX_AGE);
  const temporary = `${LOG}.${process.pid}`;
  fs.writeFileSync(temporary, kept.map((entry) => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 });
  fs.renameSync(temporary, LOG);
}

/** Tells for each path whether everything at it was created by an agent. */
function ownership(cwd) {
  const { made, foreign, isOurs } = load();
  const project = locate(path.resolve(cwd));
  return (target) => {
    const file = locate(target);
    if (path.basename(file) === '.git' || file === path.dirname(file)) return false;
    if ([os.homedir(), project].some((keep) => within(keep, file)) || inside(file, project)) return false;
    const stat = lstat(file);
    if (stat === null) return true; // nothing there to lose
    if (!stat || ![...made].some((root) => within(file, root) && !foreign.has(root))) return false;
    return walk(file, (entry, info) => !foreign.has(entry) && isOurs(info), { entries: MAX_ENTRIES, time: MAX_TIME });
  };
}

/**
 * True when a command does nothing but delete paths that agents created outside the
 * project. Anything unclear, or combined with another command, returns false.
 */
export function deletesOnlyCreated(event, trustFolder = true) {
  const command = commandOf(event.tool_name, event.tool_input);
  if (!/\brm\b/.test(command)) return false;
  const quiet = command.replace(/\s(?:[12&]?>\s?\/dev\/null|2>&1)(?=[\s;&|]|$)/g, ' ');
  // Redirects write files; parentheses, backticks and `${x@P}` run other code or limit a variable.
  if (/[<>()`]|\$\{(?!\w+\})/.test(quiet)) return false;
  const { commands, nested } = parse(quiet);
  if (nested.length) return false;
  const variables = new Map();
  const targets = [];
  let started = false;
  let moved = false;
  for (const { words } of commands) {
    const filled = words.map((word) => word.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => variables.get(a ?? b) ?? all));
    const assignments = filled.map((word) => /^(\w+)=([^$\0]*)$/s.exec(word));
    if (assignments.every(Boolean)) {
      // A variable set later, or in a pipe or background job, may not hold for `rm`.
      if (started || /\||(^|[^&])&([^&]|$)/.test(quiet)) return false;
      for (const [, name, value] of assignments) {
        // These change what `rm` or `~` means, or how words are split.
        if (/^(PATH|HOME|IFS|BASH_ENV|ENV|LD_\w+|DYLD_\w+)$/.test(name) || variables.has(name) || /\s/.test(value)) return false;
        variables.set(name, value);
      }
      continue;
    }
    started = true;
    const [name, ...args] = filled;
    if (name === 'cd') moved = true;
    else if (name === 'rm' || name === '/bin/rm' || name === '/usr/bin/rm') {
      const end = args.indexOf('--');
      targets.push(...args.filter((arg, i) => (end >= 0 && i > end) || !arg.startsWith('-')));
    } else if (!HARMLESS.has(name)) return false;
  }
  if (!targets.length) return false;
  const cwd = folderOf(event);
  let real = '';
  try { real = fs.realpathSync(cwd); } catch { return false; }
  const paths = [];
  for (const target of targets) {
    const full = expandHome(target);
    if (!full || /[\0$*?[\]{}\\\n]/.test(full) || full.startsWith('~')) return false;
    // A quoted "~" is an ordinary name.
    if (target.startsWith('~') && lstat(path.join(cwd, '~')) !== null) return false;
    if (!path.isAbsolute(full) && (!trustFolder || moved || real !== path.resolve(cwd))) return false;
    // After a link, `..` leads somewhere else than the text suggests.
    if (/[^./][^/]*\/+(.*\/)?\.\.(\/|$)/.test(full) || /(^|\/)\.$/.test(full)) return false;
    const file = path.resolve(cwd, full);
    // With a trailing slash `rm` empties the folder a link points to.
    if (full.endsWith('/') && lstat(file)?.isSymbolicLink()) return false;
    paths.push(file);
  }
  const isCreated = ownership(event.cwd);
  return paths.every(isCreated);
}
