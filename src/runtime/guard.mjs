// Recognises destructive commands and secret-file access. This is pattern
// matching on tool input: a safety net for mistakes, not a security sandbox.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'doas', 'builtin', 'npx', 'bunx']);
const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd']);
// Commands that name a secret file without revealing what is inside it.
const NAME_ONLY = new Set(['ls', 'test', '[', '[[', 'echo', 'printf', 'stat', 'find', 'touch', 'rm', 'source', '.', 'chmod']);

export function isSecretPath(value) {
  const file = value.replace(/\\/g, '/');
  const name = path.posix.basename(file);
  if (/^\.env(\..+)?$/.test(name)) return !/\.(example|sample|template|dist|defaults)$/.test(name);
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(name)) return true;
  if (/\.(pem|p12|pfx)$/.test(name)) return true;
  if (/^(\.netrc|\.git-credentials|\.pgpass)$/.test(name)) return true;
  return /(^|\/)(\.aws\/credentials|\.docker\/config\.json|\.kube\/config)$/.test(file);
}

// Reads a $(...) body starting after the opening parenthesis.
function readSubstitution(text, start) {
  let depth = 1;
  let quote = '';
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && quote !== "'") i++;
    else if (quote) { if (c === quote) quote = ''; }
    else if (c === "'" || c === '"') quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return { body: text.slice(start, i), end: i };
  }
  return { body: text.slice(start), end: text.length };
}

// Splits a command line into simple commands. Quoted text stays inside its
// word, so a dangerous phrase in a commit message is not treated as a command.
export function parse(text) {
  const commands = [];
  const nested = [];
  const pending = [];
  // Subshells a command runs in, and the operator that follows it.
  const scopes = [];
  let scopeCount = 0;
  const start = (piped) => ({ words: [], piped, redirected: false, reads: false, input: '', scopes: [...scopes], after: '', then: [] });
  let current = start(false);
  let word = null;
  let closed = false;
  const endWord = () => { if (word !== null) current.words.push(word); word = null; };
  const endCommand = (after = '') => {
    endWord();
    current.after = after;
    if (current.words.length) commands.push(current);
    // `(a); b`: the operator after a subshell belongs to the subshell as a whole.
    // Its last command may have ended earlier, as in `(a;)` or on a line of its own.
    else if (closed || after === ')') commands.at(-1)?.then.push(after);
    closed = after === ')';
    if (after === '(') scopes.push(++scopeCount);
    if (after === ')') scopes.pop();
    current = start(after === '|');
  };
  // `NAME=$(...)` captures output instead of showing it.
  const substitute = (i) => {
    const captured = /^\w+=/.test(word ?? '') && current.words.every((w) => /^(export|local|\w+=.*)$/.test(w));
    if (text[i] === '`') {
      const close = text.indexOf('`', i + 1);
      const end = close < 0 ? text.length : close;
      nested.push({ body: text.slice(i + 1, end), captured });
      return end;
    }
    const { body, end } = readSubstitution(text, i + 2);
    nested.push({ body, captured });
    return end;
  };
  const startsSubstitution = (i) => text[i] === '`' || (text[i] === '$' && text[i + 1] === '(');

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      if (text[i + 1] !== '\n') word = (word ?? '') + (text[i + 1] ?? '');
      i++;
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      const end = close < 0 ? text.length : close;
      word = (word ?? '') + text.slice(i + 1, end);
      i = end;
    } else if (c === '"') {
      word ??= '';
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '\\') word += text[++i] ?? '';
        else if (startsSubstitution(i)) { i = substitute(i); word += '\0'; }
        else word += text[i];
      }
    } else if (startsSubstitution(i)) {
      i = substitute(i);
      word = (word ?? '') + '\0';
    } else if (c === '#' && word === null) {
      const newline = text.indexOf('\n', i);
      i = newline < 0 ? text.length : newline - 1;
    } else if (text.startsWith('<<', i) && text[i + 2] !== '<') {
      const match = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(text.slice(i));
      endWord();
      if (match) pending.push({ tag: match[2], literal: Boolean(match[1]), target: current });
      i += match ? match[0].length - 1 : 1;
    } else if (c === '\n') {
      endCommand();
      while (pending.length) {
        const { tag, literal, target } = pending.shift();
        const lines = text.slice(i + 1).split('\n');
        const last = lines.findIndex((line) => line.trim() === tag);
        const body = lines.slice(0, last < 0 ? lines.length : last).join('\n');
        target.input = body;
        if (!literal) {
          for (let j = 0; j < body.length; j++) {
            if (body.startsWith('$(', j)) {
              const found = readSubstitution(body, j + 2);
              nested.push({ body: found.body, captured: false });
              j = found.end;
            }
          }
        }
        i += last < 0 ? text.length : lines.slice(0, last + 1).join('\n').length + 1;
      }
    } else if (c === ' ' || c === '\t' || c === '<' || c === '>') {
      if (c === '>' && !/(^|\s)2$/.test(text.slice(Math.max(0, i - 2), i))) current.redirected = true;
      if (c === '<') current.reads = true;
      endWord();
    } else if (c === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) {
      endWord();
    } else if (c === '|') {
      if (text[i + 1] === '|') { i++; endCommand('||'); } else endCommand('|');
    } else if (c === '&' && text[i + 1] === '&') {
      i++;
      endCommand('&&');
    } else if (';&()'.includes(c)) {
      endCommand(c);
    } else {
      word = (word ?? '') + c;
    }
  }
  endCommand();
  return { commands, nested };
}

/** Removes prefixes such as `sudo`, `npx` and `NAME=value`. */
export function stripWrappers(words) {
  let i = 0;
  while (i < words.length) {
    if (/^\w+=/.test(words[i]) || /^[{!]$|^(then|do|else|if|while)$/.test(words[i])) i++;
    else if (WRAPPERS.has(path.posix.basename(words[i]))) {
      i++;
      while (words[i]?.startsWith('-')) i++;
    } else break;
  }
  return words.slice(i);
}

const hasFlag = (args, short, long) =>
  args.some((a) => (long && a === long) || (short && /^-[a-zA-Z]+$/.test(a) && a.includes(short)));

const expandHome = (word) => word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => os.homedir());
const isInside = (file, dir) => file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const realPath = (file) => { try { return fs.realpathSync(file); } catch { return null; } };

const SCRATCH = /(^|[-_.\d])(qa|dev|lead|tmp)(\d\w*)?([-_.]|$)/;
const MEMBER = /(^|[-_.])(raka|bima|sinta|dimas|laras|tiara|galih|nadia|wira|maya)(\d\w*)?([-_.]|$)/;

// Working copies that agents make for themselves, such as ~/.cache/shop-qa-a1, or
// ~/.cache/shop-build when the project is called shop.
function isAgentScratch(resolved, root) {
  const [top, name] = path.relative(os.homedir(), resolved).split(path.sep);
  if (!/^[\w.-]+$/.test(name ?? '')) return false;
  if (top === '.adif') return /^(qa|tmp)\d*-/.test(name);
  if (top !== '.cache') return false;
  const projects = path.relative(os.homedir(), root).split(path.sep).filter((part) => part.length > 2);
  return SCRATCH.test(name) || (MEMBER.test(name) && /[-_.\d]/.test(name)) || projects.some((project) => name.toLowerCase().startsWith(`${project.toLowerCase()}-`));
}

// macOS: /tmp is a link to /private/tmp.
const TEMP = [...new Set([os.tmpdir(), '/tmp', '/var/tmp'].flatMap((dir) => [dir, realPath(dir) ?? dir]))];
const isTemp = (file) => TEMP.some((dir) => isInside(file, dir));

/** A folder whose contents are an agent's own copies. */
const isDisposable = (file, root) => isTemp(file) || isAgentScratch(file, root);

// `a/{b,c}` as the shell would expand it; anything more complex stays as it is.
function expandBraces(word) {
  const match = /^([^{}]*)\{([^{}]*,[^{}]*)\}([^{}]*)$/.exec(word);
  return match ? match[2].split(',').map((part) => match[1] + part + match[3]) : [word];
}

// `cwd` is where the command runs, `root` the folder of the session.
function isBroadDelete(target, cwd, root) {
  if (target.startsWith('\0')) return false;
  const inHome = /^(~|\$HOME|\$\{HOME\})(?=\/|$)/.test(target);
  if (!inHome && /^(~|\$)/.test(target)) return true;
  const full = expandHome(target);
  const resolved = path.resolve(cwd, full.replace(/\/?\*+$/, '') || (full.startsWith('/') ? '/' : '.'));
  if (path.basename(resolved) === '.git') return true;
  if (!/[$\0{]/.test(full) && isAgentScratch(path.resolve(cwd, full), root)) return false;
  if (inHome) return true;
  if (isTemp(resolved)) return false;
  const project = path.resolve(root);
  const home = os.homedir();
  if (resolved === project || isInside(project, resolved)) return true;
  if (project !== path.parse(project).root && isInside(resolved, project)) return false;
  // After `cd ~` or `cd /` every relative path is the user's own.
  if (cwd === path.parse(cwd).root || (cwd !== root && (cwd === home || isInside(home, cwd)))) return true;
  return !isInside(resolved, path.resolve(cwd));
}

const PRODUCTION = /^--(prod|production)$/;
const TEST_NETWORK = /testnet|sepolia|goerli|holesky|amoy|fuji|devnet|localhost|127\.0\.0\.1|anvil/i;

// Deployments, database resets and transactions that cost money.
function assessProduction(name, args) {
  const [sub] = args;
  if (['vercel', 'vc', 'netlify'].includes(name) && (args.some((a) => PRODUCTION.test(a)) || ['promote', 'rollback'].includes(sub) || args.includes('--target=production')))
    return 'this changes the production deployment';
  if ((name === 'wrangler' || name === 'fly' || name === 'flyctl' || name === 'firebase') && sub === 'deploy' && !args.includes('--dry-run'))
    return 'this deploys to a live environment';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
    const script = args.find((a) => !a.startsWith('-') && a !== 'run');
    if (/^(deploy|release)(:(prod|production|mainnet|live))?$/.test(script ?? '')) return `the "${script}" script may publish to a live environment`;
  }
  if (args.some((a) => /^(migrate:(fresh|refresh|reset)|db:wipe)$/.test(a)) && /^(php.*|artisan|sail|lerd|docker|docker-compose|podman)$/.test(name) && !args.includes('--env=testing'))
    return 'this erases the whole database';
  if (name === 'prisma' && sub === 'migrate' && args[1] === 'reset') return 'this erases the whole database';
  if (name === 'supabase' && sub === 'db' && (args[1] === 'push' || args.includes('--linked'))) return 'this changes the linked Supabase database';
  if (name === 'kubectl' && sub === 'delete') return 'this deletes resources from a cluster';
  const sends = (name === 'forge' && args.includes('--broadcast')) || (name === 'cast' && sub === 'send') ||
    (name === 'solana' && (sub === 'transfer' || (sub === 'program' && args[1] === 'deploy'))) ||
    (name === 'anchor' && sub === 'deploy') || (['hardhat', 'truffle'].includes(name) && args.some((a) => /mainnet/i.test(a)));
  if (sends && !args.some((a) => TEST_NETWORK.test(a))) return 'this may send a real blockchain transaction that costs money';
  return null;
}

function assessGit(args, cwd, root) {
  let i = 0;
  let dir = cwd;
  while (args[i]?.startsWith('-')) {
    if (args[i] === '-C') dir = dir && !/[$\0*?[{]/.test(expandHome(args[i + 1] ?? '$')) ? path.resolve(dir, expandHome(args[i + 1])) : null;
    else if (/^--(git-dir|work-tree)/.test(args[i])) dir = null;
    i += ['-C', '-c', '--git-dir', '--work-tree'].includes(args[i]) ? 2 : 1;
  }
  const [sub, ...rest] = args.slice(i);
  if (sub === 'push') {
    if (hasFlag(rest, 'f') || rest.some((a) => a.startsWith('--force') || a === '--mirror' || /^\+\S/.test(a)))
      return 'force push rewrites remote history';
    if (hasFlag(rest, 'd', '--delete')) return 'this deletes a remote branch or tag';
  }
  if (sub === 'add' && rest.some(isSecretPath)) return 'this stages a file that usually contains secrets';
  // Uncommitted work in an agent's own copy is not the user's.
  if (dir && isDisposable(realPath(dir) ?? dir, root)) return null;
  if (sub === 'reset' && rest.includes('--hard')) return 'git reset --hard discards uncommitted work';
  if (sub === 'clean' && hasFlag(rest, 'f', '--force') && !hasFlag(rest, 'n', '--dry-run'))
    return 'git clean permanently deletes untracked files';
  if ((sub === 'checkout' || sub === 'restore') && rest.includes('.') && !rest.includes('--staged'))
    return `git ${sub} . discards uncommitted work`;
  return null;
}

const SENSITIVE = /KEY|SECRET|TOKEN|PASS|PWD|PRIVATE|CREDENTIAL|MNEMONIC|SEED|AUTH|DSN|DATABASE|DB_URL|REDIS_URL|WEBHOOK/;

// Reads that show only names, counts or masked values.
function hidesValues(name, args) {
  if (name === 'wc') return true;
  if (name === 'grep' && args.some((a) => /^-[a-zA-Z]*[qcl]/.test(a) || a === '--quiet' || a === '--count')) return true;
  if (name === 'grep' && args.some((a) => /^-[a-zA-Z]*o/.test(a)) && args.some((a) => /^\^\[A-Z[^=.]*=?$/.test(a))) return true;
  if (name === 'grep' && !args.some((a) => /^-[a-zA-Z]*[vefAB]|^--(invert|regexp|file|after|before|context)|^-\d|^-[a-zA-Z]*C/.test(a))) {
    // `DB_(HOST|PORT)` names DB_HOST and DB_PORT.
    const pattern = (args.find((a) => !a.startsWith('-')) ?? '').replace(/([A-Z0-9_]*)\(([A-Z0-9_|]+)\)([A-Z0-9_]*)/g,
      (all, before, names, after) => names.split('|').map((n) => before + n + after).join('|'));
    const names = pattern.match(/[A-Z][A-Z0-9_]{3,}/g) ?? [];
    const covered = pattern.split('|').every((part) => /[A-Z][A-Z0-9_]{3,}/.test(part));
    return names.length > 0 && covered && names.every((n) => !n.endsWith('_') && (n === 'DB_DATABASE' || !SENSITIVE.test(n)));
  }
  if (name === 'cut') return args.some((a) => /^-d=?$/.test(a)) && (args.includes('-f1') || args.join(' ').includes('-f 1'));
  if (name === 'sed' && args.some((a) => /^-i|^--in-place/.test(a))) return true;
  if (name === 'sed') return args.some((a) => /^s(.)=\.[*+]\1=?[^\\&]*\1g?$/.test(a));
  if (name === 'awk') return args.includes('-F=') && args.some((a) => /^\{\s*print \$1\s*\}$/.test(a));
  return false;
}

// Filters that never show a value. Only these exact forms count.
function isMask([name, ...args]) {
  const line = args.join(' ');
  if (name === 'cut') return /^(-d ?= -f ?1|-f ?1 -d ?=)$/.test(line);
  if (name === 'wc') return args.every((a) => /^-[lwc]+$/.test(a));
  if (name === 'grep') return args.length === 2 && /^-[cq]$/.test(args[0]) && !args[1].startsWith('-');
  if (name !== 'sed') return false;
  const extended = /^-[Er]$/.test(args[0] ?? '');
  const script = /^s([/#|,])=\.([*+])\1(?:(?!\1)[^\\&$\0\n])*\1g?$/.exec(args[extended ? 1 : 0] ?? '');
  // Without -E a plus sign is an ordinary character, so nothing would be replaced.
  return args.length === (extended ? 2 : 1) && Boolean(script) && (script[2] === '*' || extended);
}

// `grep X .env | sed 's/=.*/=…/'`: whole lines of a .env file go straight into
// a command that hides the values. Anything that could reshape a line is not accepted.
function isMasked(name, args, redirected, next) {
  if (redirected || !next?.piped || !isMask(next.words)) return false;
  if (args.some((a) => isSecretPath(a) && !path.posix.basename(a).startsWith('.env'))) return false;
  const flags = args.filter((a) => a.startsWith('-'));
  if (name === 'cat') return true;
  if (name === 'grep') return !flags.some((a) => a.startsWith('--') || /^-[a-zA-Z]*o/.test(a));
  if (name === 'head' || name === 'tail') return flags.every((a) => /^-(n?\d*)$/.test(a));
  if (name === 'sed') return flags.length === 1 && args[0] === '-n' && /^\d+(,(\d+|\$))?p$/.test(args[1] ?? '');
  return false;
}

// Position of the search pattern in grep's arguments; it is text, not a file.
function patternIndex(name, args, reads) {
  if (!/^[ef]?grep$/.test(name) || reads || args.some((a) => /^-[a-zA-Z]*[ef]|^--([rf]|$)/.test(a))) return -1;
  return args.findIndex((a) => !a.startsWith('-'));
}

// Copies of a .env in an agent's own folder, under a name that this guard still protects.
function isScratchCopy(name, args, cwd, root) {
  const paths = args.filter((a) => !/^-[afnpv]+$/.test(a));
  const target = expandHome(paths.at(-1) ?? '');
  if (name !== 'cp' || paths.length < 2 || paths.some((a) => a.startsWith('-')) || /[$\0*?[{]/.test(target)) return false;
  const isEnv = (file) => /^\.env[\w.-]*$/.test(path.posix.basename(file)) && isSecretPath(file);
  return paths.slice(0, -1).every((a) => isEnv(a) && !a.endsWith('/')) && (target.endsWith('/') || isEnv(target)) && isDisposable(path.resolve(cwd, target), root);
}

function assessCommand({ words, piped, redirected, reads, input }, cwd, root, hidden, next) {
  const [program, ...args] = stripWrappers(words);
  if (!program) return null;
  const name = path.posix.basename(program);

  if (SHELLS.has(name)) {
    const at = args.findIndex((a) => /^-[a-z]*c$/.test(a));
    const script = at >= 0 ? args[at + 1] : input;
    if (script) return assessShell(script, [cwd], root);
    if (piped && !args.some((a) => !a.startsWith('-'))) return 'this pipes generated or downloaded content into a shell';
    return null;
  }
  if (name === 'rm' && (hasFlag(args, 'r', '--recursive') || hasFlag(args, 'R'))) {
    // `2>/dev/null` leaves its file name among the arguments.
    if (args.some((a) => !a.startsWith('-') && a !== '/dev/null' && expandBraces(a).some((target) => isBroadDelete(target, cwd, root))))
      return 'recursive delete reaches outside the project or removes all of it';
  }
  if (name === 'git') return assessGit(args, words.some((a) => /^GIT_(DIR|WORK_TREE)=/.test(a)) ? null : cwd, root);
  if (/^mkfs(\.|$)/.test(name) || (name === 'dd' && args.some((a) => /^of=\/dev\/(?!null|stdout)/.test(a))))
    return 'this overwrites a disk device';
  if (name === 'chmod' && hasFlag(args, 'R', '--recursive') && args.some((a) => /^0?777$/.test(a)))
    return 'this makes files writable by everyone';
  if (SQL_CLIENTS.has(name) && /\b(drop\s+(table|database|schema)|truncate\s+)/i.test(`${args.join(' ')} ${input}`))
    return 'this SQL permanently removes data';
  if (['terraform', 'tofu'].includes(name) && args.includes('destroy')) return 'this destroys infrastructure';
  if (['npm', 'pnpm', 'yarn'].includes(name) && args[0] === 'publish' && !args.includes('--dry-run'))
    return 'this publishes a package publicly';
  if (name === 'gh' && args[0] === 'repo' && args[1] === 'delete') return 'this deletes a GitHub repository';
  if (name === 'docker' && args.includes('prune') && args.includes('--volumes')) return 'this deletes Docker volumes';

  const production = assessProduction(name, args);
  if (production) return production;

  if (hidden || NAME_ONLY.has(name) || hidesValues(name, args) || isMasked(name, args, redirected, next) || isScratchCopy(name, args, cwd, root)) return null;
  const pattern = patternIndex(name, args, reads);
  const sources = name === 'cp' || name === 'mv' ? args.slice(0, -1) : args;
  // Keys in a temporary folder are throwaway ones, made for a test.
  const isThrowaway = (word) => expandBraces(word).every((a) => a.endsWith('.pem') && !/[$\0{]/.test(a) && isTemp(path.resolve(cwd, expandHome(a))));
  if (sources.some((a, i) => i !== pattern && isSecretPath(a) && !isThrowaway(a) && !/^--env-file(-if-exists)?=/.test(a) && !/^--?(env-file|exclude)$/.test(sources[i - 1] ?? '')))
    return 'this reads a file that usually contains secrets';
  return null;
}

const MAX_VALUES = 20;
const MAX_VERSIONS = 60;
const VARIABLE = /\$(?:\{(\w+)\}|(\w+))/g;

// Fills in variables the same command line assigned from plain values, so
// `T=/tmp/x; rm -rf "$T"` is judged by its real target. Others stay as they are.
// A variable can have several possible values: the result is one version of the
// command per combination, so a safe value never hides a risky one.
function expand(source, variables) {
  const single = new Map([...variables].filter(([, values]) => values.length === 1).map(([name, [value]]) => [name, value]));
  const used = new Set();
  for (const word of source) for (const [, a, b] of word.matchAll(VARIABLE)) if (variables.has(a ?? b) && !single.has(a ?? b)) used.add(a ?? b);
  let choices = [single];
  for (const name of used) {
    const values = variables.get(name);
    // Too many combinations: vary one variable at a time.
    if (choices.length * values.length > MAX_VERSIONS) {
      return [fill(source, single), ...[...used].flatMap((only) => variables.get(only).map((value) => fill(source, new Map(single).set(only, value))))];
    }
    choices = choices.flatMap((choice) => values.map((value) => new Map(choice).set(name, value)));
  }
  return choices.map((choice) => fill(source, choice));
}

const fill = (words, choice) => words.map((word) => word.replace(VARIABLE, (all, a, b) => choice.get(a ?? b) ?? all));

// Whether anything besides a `for` header may change the variable: `d=`, `d+=`,
// `read d`, `unset d`, `printf -v d`. When in doubt the answer is yes.
function isChanged(name, commands) {
  const change = new RegExp(`^(-[a-zA-Z]+)?${name}$|(^|[^\\w$])${name}(\\+?=|\\[)`);
  return commands.some(({ words }) => words.some((word, i) => !(words[i - 1] === 'for') && change.test(word)));
}

const OPENS = /^(if|for|while|until|select|\{)$/;
const CLOSES = /^(fi|done|\})$/;
const MOVES = new Set(['cd', 'pushd', 'popd', 'eval']);
const MAX_FOLDERS = 8;

// Follows `cd` through a command line: for each command, every folder it may run in.
// When a `cd` might fail or not run, the folder before it stays possible too.
function followFolders(commands, initial, root) {
  const programOf = (words) => stripWrappers(words);
  const moves = commands.map(({ words }) => MOVES.has(programOf(words)[0]));
  if (!moves.includes(true)) return { at: () => initial, move() {}, all: () => initial };

  // Inside functions, loops and conditions the order of execution is unknown.
  const open = new Map();
  let traceable = true;
  for (const [i, { words, scopes }] of commands.entries()) {
    const scope = scopes.join();
    for (const word of words) {
      if (OPENS.test(word)) open.set(scope, (open.get(scope) ?? 0) + 1);
      else if (!/^([!]|then|do|else|elif)$/.test(word)) break;
    }
    const first = words.find((word) => !OPENS.test(word) && !/^([!]|then|do|else|elif)$/.test(word));
    if (['case', 'function'].includes(first) || (moves[i] && (open.get(scope) ?? 0) > 0)) traceable = false;
    if (CLOSES.test(words[0])) open.set(scope, (open.get(scope) ?? 0) - 1);
  }
  const fallback = [...new Set([...initial, root])];
  if (!traceable) return { at: () => fallback, move() {}, all: () => fallback };

  const union = (...lists) => [...new Set(lists.flat())];
  const everywhere = new Set(initial);
  const newChain = (dirs) => ({ before: dirs, seen: dirs, or: false, first: true, moved: false, sure: true });
  const frames = [{ scopes: '', dirs: initial, chain: newChain(initial) }];
  let removed = false;
  let lost = false; // after a move to an unknown folder

  const at = ({ scopes }) => {
    while (frames.length > 1 && !`${scopes.join()},`.startsWith(`${frames.at(-1).scopes},`)) frames.pop();
    const scope = scopes.join();
    if (frames.at(-1).scopes !== scope) frames.push({ scopes: scope, dirs: frames.at(-1).dirs, chain: newChain(frames.at(-1).dirs) });
    return frames.at(-1).dirs;
  };

  // What an operator means for the folder of the commands after it.
  const finish = (frame, after) => {
    const { chain } = frame;
    chain.first = false;
    // After `||` a command may have been skipped, so every folder of the chain stays possible.
    if (after === '||') {
      chain.or = true;
      frame.dirs = union(chain.seen, frame.dirs);
    }
    if (!['&&', '||', '|'].includes(after)) {
      if (after === '&') frame.dirs = chain.before;
      else if (chain.moved && !chain.sure) frame.dirs = union(chain.seen, frame.dirs);
      frame.chain = newChain(frame.dirs);
    }
  };

  const move = ({ words, scopes, piped, after, then }, versions) => {
    const frame = frames.at(-1);
    const { chain } = frame;
    const [name] = programOf(versions[0]);
    if (MOVES.has(name) && !piped && after !== '|') {
      const found = [];
      for (const words of versions) {
        const [, ...args] = programOf(words);
        const [target = '~', ...rest] = args.filter((a, i) => !(i === 0 && /^(-[LP]|--)$/.test(a)));
        const full = expandHome(target);
        // `2>/dev/null` leaves these words behind.
        const plain = name === 'cd' && words[0] !== '!' && target && !/^[-~$]|[$\0*?[{\n]/.test(full) && rest.every((a) => /^([12]|\/dev\/null)$/.test(a));
        if (!plain) { found.push(...fallback); chain.sure = false; lost = true; continue; }
        if (lost && !path.isAbsolute(full)) found.push(...fallback);
        for (const dir of frame.dirs) {
          const next = path.resolve(dir, full);
          const real = realPath(next);
          if (!real || removed) chain.sure = false;
          found.push(real ?? next);
        }
      }
      if (!chain.first) chain.sure = false;
      chain.moved = true;
      const unique = union(found, chain.or ? chain.seen : []);
      frame.dirs = unique.length > MAX_FOLDERS ? union(fallback, unique) : unique;
      chain.seen = union(chain.seen, frame.dirs);
    }
    if (['rm', 'mv', 'rmdir'].includes(name)) removed = true;
    finish(frame, after);
    // `cd x && { a; } &` runs as a whole in the background, including the `cd`.
    if (CLOSES.test(words[0]) && after === '&') frame.dirs = union(fallback, frame.dirs);
    for (const dir of frame.dirs) everywhere.add(dir);
    let level = scopes.length + ({ '(': 1, ')': -1 }[after] ?? 0);
    for (const operator of then) {
      if (operator === ')') level--;
      else if (level >= 0) {
        at({ scopes: scopes.slice(0, level) });
        finish(frames.at(-1), operator);
      }
    }
  };
  return { at, move, all: () => [...everywhere] };
}

function assessShell(text, dirs, root, depth = 0, hidden = false, inherited = new Map()) {
  if (depth > 5) return null;
  const { commands, nested } = parse(text);
  const folders = followFolders(commands, dirs, root);
  const variables = new Map(inherited);
  // Every value a variable had, plus "unknown", for $(...) bodies: their position is not tracked.
  const everything = new Map(inherited);
  const assign = (name, values) => {
    const unique = [...new Set(values)];
    const kept = unique.length <= MAX_VALUES + 2 && unique.every((v) => v.length < 4096) ? unique : [`$${name}`, ...unique.filter((v) => v.length < 4096 && isSecretPath(v)).slice(0, 1)];
    variables.set(name, kept);
    everything.set(name, [...new Set([`$${name}`, ...(everything.get(name) ?? []), ...kept])].slice(0, MAX_VERSIONS));
  };
  const loops = [];

  for (const [index, command] of commands.entries()) {
    const versions = expand(command.words, variables);
    const here = folders.at(command);
    folders.move(command, versions);
    const start = command.words.findIndex((word) => !/^([{!]|then|do|else)$/.test(word));
    const [keyword, name] = command.words.slice(Math.max(start, 0));

    if (keyword === 'done') {
      // The loop may not have run, so afterwards the old and unknown values count too.
      const loop = loops.pop();
      if (loop?.name) assign(loop.name, [`$${loop.name}`, ...loop.before, ...variables.get(loop.name)]);
    } else if (['while', 'until', 'select'].includes(keyword)) loops.push({});
    else if (keyword === 'for' && /^\w+$/.test(name ?? '')) {
      const before = variables.get(name) ?? [];
      const values = command.words.slice(Math.max(start, 0) + 3);
      const plain = values.length > 0 && values.length <= MAX_VALUES && !values.some((v) => !v || /[$\0*?[{\s]/.test(v)) && !isChanged(name, commands);
      loops.push({ name, before });
      assign(name, plain ? values : [`$${name}`, ...before]);
      if (plain) continue;
    }

    const assigned = (words) => (words[0] === 'export' ? words.slice(1) : words);
    if (versions.every((words) => assigned(words).every((word) => /^\w+=/.test(word)))) {
      const values = new Map();
      for (const words of versions) {
        const last = new Map(assigned(words).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
        for (const [key, value] of last) values.set(key, [...(values.get(key) ?? []), value]);
      }
      for (const [key, all] of values) assign(key, all);
      continue;
    }
    // Set earlier on the line, these still decide which repository git changes.
    const gitFolder = ['GIT_DIR', 'GIT_WORK_TREE'].filter((name) => variables.has(name)).map((name) => `${name}=`);
    for (const words of versions) {
      for (const dir of here) {
        const reason = assessCommand({ ...command, words: [...gitFolder, ...words] }, dir, root, hidden, commands[index + 1]);
        if (reason) return reason;
      }
    }
    const [program, ...args] = stripWrappers(command.words);
    if (program === 'read') for (const arg of args) if (variables.has(arg)) assign(arg, [`$${arg}`]);
  }
  for (const { body, captured } of nested) {
    const reason = assessShell(body, folders.all(), root, depth + 1, hidden || captured, everything);
    if (reason) return reason;
  }
  return null;
}

/** Every simple command in a command line, including `bash -c` and $(...) bodies. */
export function commandsIn(text, depth = 0) {
  if (depth > 5) return [];
  const { commands, nested } = parse(text);
  return [...commands.flatMap(({ words }) => {
    const stripped = stripWrappers(words);
    const at = SHELLS.has(path.posix.basename(stripped[0] ?? '')) ? stripped.findIndex((a) => /^-[a-z]*c$/.test(a)) : -1;
    return at > 0 && stripped[at + 1] ? commandsIn(stripped[at + 1], depth + 1) : stripped.length ? [stripped] : [];
  }), ...nested.flatMap(({ body }) => commandsIn(body, depth + 1))];
}

/** The shell command a tool call amounts to, or '' when it is not a command. */
export function commandOf(toolName, input) {
  if (toolName === 'Bash') return typeof input?.command === 'string' ? input.command : '';
  if (toolName !== 'mcp__lerd__exec') return '';
  const args = (Array.isArray(input?.args) ? input.args : []).map((a) => `'${String(a).replace(/'/g, "'\\''")}'`).join(' ');
  const program = { artisan: 'php artisan', composer: 'composer', vendor_run: `vendor/bin/${String(input?.bin ?? '').replace(/[^\w-]/g, '')}` }[input?.action];
  return program ? `${program} ${args}`.trim() : '';
}

/** Returns why a tool call needs confirmation, or null when it does not. */
export function assess(toolName, toolInput, cwd) {
  if (typeof toolName !== 'string' || !toolInput || typeof toolInput !== 'object') return null;
  const command = commandOf(toolName, toolInput);
  if (command) return assessShell(command, [cwd], cwd);
  if (toolName === 'Bash' || toolName.startsWith('mcp__')) return null;
  const file = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.path;
  return typeof file === 'string' && isSecretPath(file) ? 'this file usually contains secrets' : null;
}
