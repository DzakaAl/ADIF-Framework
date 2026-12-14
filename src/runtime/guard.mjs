// Recognises destructive commands and secret-file access. This is pattern
// matching on tool input: a safety net for mistakes, not a security sandbox.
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
  let current = { words: [], piped: false, input: '' };
  let word = null;
  const endWord = () => { if (word !== null) current.words.push(word); word = null; };
  const endCommand = (piped = false) => {
    endWord();
    if (current.words.length) commands.push(current);
    current = { words: [], piped, input: '' };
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
      endWord();
    } else if (c === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) {
      endWord();
    } else if (c === '|') {
      if (text[i + 1] === '|') { i++; endCommand(); } else endCommand(true);
    } else if (';&()'.includes(c)) {
      endCommand();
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

function isBroadDelete(target, cwd) {
  if (target.startsWith('\0')) return false;
  if (/^(~|\$)/.test(target)) return true;
  const resolved = path.resolve(cwd, target.replace(/\/?\*+$/, '') || (target.startsWith('/') ? '/' : '.'));
  if (path.basename(resolved) === '.git') return true;
  const tmp = [os.tmpdir(), '/tmp', '/var/tmp'];
  if (tmp.some((dir) => resolved.startsWith(dir + path.sep))) return false;
  return !resolved.startsWith(path.resolve(cwd) + path.sep);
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

function assessGit(args) {
  let i = 0;
  while (args[i]?.startsWith('-')) i += ['-C', '-c', '--git-dir', '--work-tree'].includes(args[i]) ? 2 : 1;
  const [sub, ...rest] = args.slice(i);
  if (sub === 'push') {
    if (hasFlag(rest, 'f') || rest.some((a) => a.startsWith('--force') || a === '--mirror' || /^\+\S/.test(a)))
      return 'force push rewrites remote history';
    if (hasFlag(rest, 'd', '--delete')) return 'this deletes a remote branch or tag';
  }
  if (sub === 'reset' && rest.includes('--hard')) return 'git reset --hard discards uncommitted work';
  if (sub === 'clean' && hasFlag(rest, 'f', '--force') && !hasFlag(rest, 'n', '--dry-run'))
    return 'git clean permanently deletes untracked files';
  if ((sub === 'checkout' || sub === 'restore') && rest.includes('.') && !rest.includes('--staged'))
    return `git ${sub} . discards uncommitted work`;
  if (sub === 'add' && rest.some(isSecretPath)) return 'this stages a file that usually contains secrets';
  return null;
}

const SENSITIVE = /KEY|SECRET|TOKEN|PASS|PWD|PRIVATE|CREDENTIAL|MNEMONIC|SEED|AUTH|DSN|DATABASE|DB_URL|REDIS_URL|WEBHOOK/;

// Reads that show only names, counts or masked values.
function hidesValues(name, args) {
  if (name === 'wc') return true;
  if (name === 'grep' && args.some((a) => /^-[a-zA-Z]*[qcl]/.test(a) || a === '--quiet' || a === '--count')) return true;
  if (name === 'grep' && args.some((a) => /^-[a-zA-Z]*o/.test(a)) && args.some((a) => /^\^\[A-Z[^=.]*=?$/.test(a))) return true;
  if (name === 'grep' && !args.some((a) => /^-[a-zA-Z]*[vefAB]|^--(invert|regexp|file|after|before|context)|^-\d|^-[a-zA-Z]*C/.test(a))) {
    const pattern = args.find((a) => !a.startsWith('-')) ?? '';
    const names = pattern.match(/[A-Z][A-Z0-9_]{3,}/g) ?? [];
    const covered = pattern.split('|').every((part) => /[A-Z][A-Z0-9_]{3,}/.test(part));
    return names.length > 0 && covered && names.every((n) => !n.endsWith('_') && !SENSITIVE.test(n));
  }
  if (name === 'cut') return args.some((a) => /^-d=?$/.test(a)) && (args.includes('-f1') || args.join(' ').includes('-f 1'));
  if (name === 'sed' && args.some((a) => /^-i|^--in-place/.test(a))) return true;
  if (name === 'sed') return args.some((a) => /^s(.)=\.[*+]\1=?[^\\&]*\1g?$/.test(a));
  if (name === 'awk') return args.includes('-F=') && args.some((a) => /^\{\s*print \$1\s*\}$/.test(a));
  return false;
}

function assessCommand({ words, piped, input }, cwd, hidden) {
  const [program, ...args] = stripWrappers(words);
  if (!program) return null;
  const name = path.posix.basename(program);

  if (SHELLS.has(name)) {
    const at = args.findIndex((a) => /^-[a-z]*c$/.test(a));
    const script = at >= 0 ? args[at + 1] : input;
    if (script) return assessShell(script, cwd);
    if (piped && !args.some((a) => !a.startsWith('-'))) return 'this pipes generated or downloaded content into a shell';
    return null;
  }
  if (name === 'rm' && (hasFlag(args, 'r', '--recursive') || hasFlag(args, 'R'))) {
    if (args.some((a) => !a.startsWith('-') && isBroadDelete(a, cwd)))
      return 'recursive delete reaches outside the project or removes all of it';
  }
  if (name === 'git') return assessGit(args);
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

  if (hidden || NAME_ONLY.has(name) || hidesValues(name, args)) return null;
  const sources = name === 'cp' || name === 'mv' ? args.slice(0, -1) : args;
  if (sources.some((a, i) => isSecretPath(a) && !/^--?env-file$/.test(sources[i - 1] ?? '')))
    return 'this reads a file that usually contains secrets';
  return null;
}

// Fills in variables the same command line assigned from plain values, so
// `T=/tmp/x; rm -rf "$T"` is judged by its real target. Others stay as they are.
function expand(word, variables) {
  return word.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => variables.get(a ?? b) ?? all);
}

function assessShell(text, cwd, depth = 0, hidden = false) {
  if (depth > 5) return null;
  const { commands, nested } = parse(text);
  const variables = new Map();
  for (const command of commands) {
    const words = command.words.map((word) => expand(word, variables));
    const assigned = words[0] === 'export' ? words.slice(1) : words;
    if (assigned.every((word) => /^\w+=/.test(word))) {
      for (const word of assigned) variables.set(word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1));
      continue;
    }
    const reason = assessCommand({ ...command, words }, cwd, hidden);
    if (reason) return reason;
  }
  for (const { body, captured } of nested) {
    const reason = assessShell(body, cwd, depth + 1, hidden || captured);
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
  if (command) return assessShell(command, cwd);
  if (toolName === 'Bash' || toolName.startsWith('mcp__')) return null;
  const file = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.path;
  return typeof file === 'string' && isSecretPath(file) ? 'this file usually contains secrets' : null;
}
