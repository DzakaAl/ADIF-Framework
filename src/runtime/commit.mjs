// Reviews what a `git commit` is about to record.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commandsIn, isSecretPath } from './guard.mjs';
import { findSecret } from './secrets.mjs';

const SKIP = /(^|\/)(node_modules|vendor|dist|build|tests?|__tests__|spec|scripts?|bin|examples?)\/|\.(test|spec|min)\.|\.lock$|-lock\.\w+$/i;
const DEBUG = [
  [/\.(m?[jt]sx?|vue|svelte|astro)$/i, [[/\bconsole\.log\(/, 'console.log'], [/^\s*debugger\b/, 'debugger']]],
  [/\.php$/i, [[/(?<![\w>:$])(dd|dump|ray|var_dump)\(/, 'dd()'], [/@(dd|dump)\(/, '@dd()']]],
  [/\.py$/i, [[/\b(breakpoint|pdb\.set_trace)\(/, 'breakpoint()']]],
  [/\.rs$/i, [[/\bdbg!\(/, 'dbg!()']]],
];
const MAX_FILE = 512 * 1024;

function git(cwd, args) {
  const run = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', timeout: 4000, maxBuffer: 20 * 1024 * 1024 });
  return run.status === 0 ? run.stdout : '';
}

// Finds the commit's folder and anything the same command line stages first.
function readCommand(command, cwd) {
  let dir = cwd;
  const staged = new Map();
  for (const [program, ...args] of commandsIn(command)) {
    if (program === 'cd' && args[0] && !/[$\0~]/.test(args[0])) { dir = path.resolve(dir, args[0]); continue; }
    if (path.posix.basename(program) !== 'git') continue;
    let target = dir;
    let i = 0;
    while (args[i]?.startsWith('-')) {
      if (args[i] === '-C' && args[i + 1]) target = path.resolve(dir, args[i + 1]);
      i += ['-C', '-c'].includes(args[i]) ? 2 : 1;
    }
    const rest = args.slice(i + 1);
    if (args[i] === 'add') {
      const paths = rest.filter((a) => !a.startsWith('-'));
      staged.set(target, [...(staged.get(target) ?? []), ...(paths.length ? paths : [':/'])]);
    }
    if (args[i] === 'commit') {
      const everything = rest.some((a) => a === '--all' || /^-[b-zA-Z]*a/.test(a));
      return { dir: target, paths: staged.get(target) ?? [], everything };
    }
  }
  return null;
}

function* addedLines(diff) {
  let file = '';
  let line = 0;
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) file = text.slice(4).replace(/^b\//, '').replace(/\t$/, '');
    else if (text.startsWith('@@')) line = Number(/\+(\d+)/.exec(text)?.[1] ?? 1);
    else if (text.startsWith('+')) yield { file, line: line++, text: text.slice(1) };
  }
}

export function reviewCommit(command, cwd) {
  const result = { secrets: [], debug: [] };
  const commit = /\bcommit\b/.test(command) ? readCommand(command, cwd) : null;
  if (!commit || !fs.existsSync(commit.dir)) return result;
  const { dir, paths, everything } = commit;
  const diff = (...args) => git(dir, ['diff', '--no-color', '--no-ext-diff', '-U0', '--diff-filter=d', ...args]);

  const lines = [...addedLines(diff('--cached'))];
  if (everything) lines.push(...addedLines(diff()));
  if (paths.length) {
    lines.push(...addedLines(diff('--', ...paths)));
    const root = git(dir, ['rev-parse', '--show-toplevel']).trim();
    for (const file of git(dir, ['ls-files', '--full-name', '-oz', '--exclude-standard', '--', ...paths]).split('\0').filter(Boolean)) {
      const full = path.join(root, file);
      const stat = fs.lstatSync(full, { throwIfNoEntry: false });
      if (!stat?.isFile()) continue;
      const body = stat.size > MAX_FILE ? '' : fs.readFileSync(full, 'utf8');
      (body.includes('\0') ? [''] : body.split('\n')).forEach((text, i) => lines.push({ file, line: i + 1, text }));
    }
  }

  const add = (list, entry) => { if (!list.includes(entry)) list.push(entry); };
  for (const { file, line, text } of lines) {
    if (isSecretPath(file)) { add(result.secrets, `${file} (secrets file)`); continue; }
    const secret = text.length < 10000 && findSecret(text);
    if (secret) add(result.secrets, `${file}:${line} (${secret})`);
    if (SKIP.test(file) || /^\s*(\/\/|#|\*|\/\*)/.test(text)) continue;
    for (const [extension, patterns] of DEBUG)
      if (extension.test(file)) for (const [pattern, label] of patterns) if (pattern.test(text)) add(result.debug, `${file}:${line} ${label}`);
  }
  return result;
}
