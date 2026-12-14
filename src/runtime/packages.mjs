// Optional check of packages before they are installed, using free public data
// from deps.dev, Packagist and OSV. Only package names and versions are sent.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commandsIn } from './guard.mjs';

const TIMEOUT = 5000;
const MAX_PACKAGES = 8;
const DAY = 24 * 60 * 60 * 1000;
const VALUE_FLAGS = new Set(['--workspace', '--filter', '-C', '--dir', '--prefix', '--registry', '-r', '-c', '--requirement', '--constraint', '-i', '--index-url', '--features', '-F', '-p', '--package', '-t', '--target', '-e', '--editable', '--python']);
const NODE = { npm: ['install', 'i', 'add'], pnpm: ['add', 'install', 'i'], yarn: ['add'], bun: ['add', 'install', 'i'] };

function splitSpec(system, spec) {
  const match = {
    npm: /^(@[\w.-]+\/[\w.-]+|[\w][\w.-]*)(?:@(.+))?$/,
    cargo: /^([\w-]+)(?:@(.+))?$/,
    pypi: /^([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?(?:==([\w.]+))?(?:[<>=!~].*)?$/,
    packagist: /^([a-z0-9][\w.-]*\/[\w.-]+)(?:[:=](.+))?$/i,
  }[system].exec(spec);
  if (!match) return null;
  const exact = /^v?\d+(\.\d+){1,3}([-+][\w.+-]+)?$/.test(match[2] ?? '');
  return { system, name: match[1], version: exact ? match[2] : null };
}

export function packagesIn(command) {
  const found = [];
  for (const words of commandsIn(command)) {
    let [program, ...args] = words;
    program = path.posix.basename(program);
    let system = null;
    if (NODE[program]?.includes(args[0])) { system = 'npm'; args = args.slice(1); }
    else if (program === 'uv' && args[0] === 'add') { system = 'pypi'; args = args.slice(1); }
    else if (program === 'poetry' && args[0] === 'add') { system = 'pypi'; args = args.slice(1); }
    else if (program === 'cargo' && args[0] === 'add') { system = 'cargo'; args = args.slice(1); }
    else if (program === 'composer' || (program === 'lerd' && args[0] === 'composer')) {
      const at = args.indexOf('require');
      if (at >= 0) { system = 'packagist'; args = args.slice(at + 1); }
    } else {
      const at = args.indexOf('install');
      const isPip = /^pip[\d.]*$/.test(program) || (program === 'uv' && args[0] === 'pip') || (/^python[\d.]*$/.test(program) && args[0] === '-m' && args[1] === 'pip');
      if (isPip && at >= 0) { system = 'pypi'; args = args.slice(at + 1); }
    }
    if (!system) continue;
    for (let i = 0; i < args.length; i++) {
      if (VALUE_FLAGS.has(args[i]) || (program === 'npm' && args[i] === '-w')) { i++; continue; }
      const spec = !args[i].startsWith('-') && !/^(\.|\/|~)|:\/\/|^(file|link|workspace|git\+?\w*|github):|\.(whl|tgz|gz|zip)$/.test(args[i]) && splitSpec(system, args[i]);
      if (spec) found.push(spec);
    }
  }
  return found;
}

// Names from a private registry must not be sent to public services.
function privateScopes(cwd) {
  const scopes = new Set();
  for (const file of [path.join(cwd, '.npmrc'), path.join(os.homedir(), '.npmrc')]) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const [, scope, url] of text.matchAll(/^\s*(?:(@[\w.-]+):)?registry\s*=\s*(\S+)/gm))
      if (!/^https?:\/\/registry\.(npmjs\.org|yarnpkg\.com)/.test(url)) scopes.add(scope ?? '*');
  }
  return scopes;
}

async function request(url, body) {
  const response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return response.json();
}

async function describe({ system, name, version }) {
  if (system === 'packagist') {
    const data = await request(`https://repo.packagist.org/p2/${name.toLowerCase()}.json`);
    const releases = data?.packages?.[name.toLowerCase()];
    if (!releases?.length) return null;
    const release = releases.find((r) => r.version.replace(/^v/, '') === version?.replace(/^v/, '')) ?? releases[0];
    return { version: version ?? release.version, licenses: releases[0].license ?? [], deprecated: Boolean(releases[0].abandoned), latest: releases[0].time, first: releases.length > 3 ? null : releases.at(-1).time };
  }
  const base = `https://api.deps.dev/v3/systems/${system}/packages/${encodeURIComponent(name)}`;
  const data = await request(base);
  if (!data?.versions?.length) return null;
  const chosen = data.versions.find((v) => (version ? v.versionKey.version === version : v.isDefault)) ?? data.versions.at(-1);
  const dates = data.versions.map((v) => v.publishedAt).filter(Boolean).sort();
  const resolved = version ?? chosen.versionKey.version;
  const detail = await request(`${base}/versions/${encodeURIComponent(resolved)}`);
  return { version: resolved, licenses: detail?.licenses ?? [], deprecated: Boolean(chosen.isDeprecated), latest: dates.at(-1), first: dates[0] };
}

const ECOSYSTEM = { npm: 'npm', pypi: 'PyPI', cargo: 'crates.io', packagist: 'Packagist' };

async function inspect(pkg) {
  const info = await describe(pkg);
  if (!info) return { problems: [`${pkg.name} was not found in the public registry; the name may be wrong or invented`], notes: [] };
  const label = `${pkg.name}@${info.version}`;
  const { vulns = [] } = (await request('https://api.osv.dev/v1/query', { version: info.version.replace(/^v/, ''), package: { name: pkg.name, ecosystem: ECOSYSTEM[pkg.system] } })) ?? {};
  const problems = [];
  const notes = [];
  if (vulns.some((v) => v.id.startsWith('MAL-'))) problems.push(`${label} is reported as MALWARE`);
  else if (vulns.length) problems.push(`${label} has ${vulns.length} known vulnerabilit${vulns.length === 1 ? 'y' : 'ies'} (${vulns.slice(0, 3).map((v) => v.id).join(', ')})`);
  if (info.deprecated) problems.push(`${label} is deprecated or abandoned`);
  if (info.first && Date.now() - Date.parse(info.first) < 30 * DAY) problems.push(`${pkg.name} was first published less than 30 days ago`);
  if (info.latest && Date.now() - Date.parse(info.latest) > 3 * 365 * DAY) notes.push(`${pkg.name} has had no release for over three years`);
  const licenses = info.licenses.filter((l) => /^[\w .()+-]{1,80}$/.test(l));
  if (!licenses.length) notes.push(`${label} has no recognised license`);
  else if (licenses.some((l) => /\bA?GPL/.test(l) && !/LGPL/.test(l) && !/\bOR\b/i.test(l))) notes.push(`${label} uses a copyleft license (${licenses.join(', ')})`);
  return { problems, notes };
}

/** Returns problems that need confirmation and notes worth telling the agent. */
export async function reviewPackages(command, cwd) {
  const requested = packagesIn(command);
  const scopes = requested.some((p) => p.system === 'npm') ? privateScopes(cwd) : new Set();
  const isPublic = ({ system, name }) => system !== 'npm' || !(scopes.has('*') || scopes.has(name.split('/')[0]));
  const packages = requested.filter(isPublic).slice(0, MAX_PACKAGES);
  const results = await Promise.allSettled(packages.map(inspect));
  const review = { problems: [], notes: [] };
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') {
      review.problems.push(...result.value.problems);
      review.notes.push(...result.value.notes);
    } else review.notes.push(`${packages[i].name} could not be checked`);
  });
  const skipped = requested.length - packages.length;
  if (skipped) review.notes.push(`${skipped} package(s) were not checked`);
  return review;
}
