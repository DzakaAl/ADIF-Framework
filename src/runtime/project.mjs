import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MANIFESTS = ['package.json', 'pyproject.toml', 'requirements.txt', 'composer.json', 'go.mod', 'Cargo.toml', 'Gemfile', 'pom.xml', 'build.gradle', 'build.gradle.kts'];
const FRAMEWORKS = { next: 'Next.js', nuxt: 'Nuxt', react: 'React', vue: 'Vue', svelte: 'Svelte', '@angular/core': 'Angular', express: 'Express', '@nestjs/core': 'NestJS', astro: 'Astro', typescript: 'TypeScript' };
const CHECK_SCRIPTS = ['test', 'typecheck', 'type-check', 'lint', 'check', 'build'];

const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}; } catch { return {}; }
};

// The repository root, or the nearest folder with a manifest outside a repository.
function findRoot(cwd) {
  let nearest = null;
  for (let dir = path.resolve(cwd); dir !== os.homedir(); dir = path.dirname(dir)) {
    if (!nearest && MANIFESTS.some((name) => fs.existsSync(path.join(dir, name)))) nearest = dir;
    if (fs.existsSync(path.join(dir, '.git'))) return nearest ?? dir;
    if (dir === path.dirname(dir)) break;
  }
  return nearest ?? path.resolve(cwd);
}

/** Only fixed vocabulary is returned: repository text must not reach the prompt. */
export function detectProject(cwd) {
  const root = findRoot(cwd);
  const has = (name) => fs.existsSync(path.join(root, name));
  const stack = [];
  const checks = [];

  if (has('package.json')) {
    const pkg = readJson(path.join(root, 'package.json'));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const manager = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock') || has('bun.lockb') ? 'bun' : 'npm';
    stack.push(`Node.js (${manager})`, ...Object.keys(FRAMEWORKS).filter((d) => d in deps).map((d) => FRAMEWORKS[d]));
    for (const name of CHECK_SCRIPTS) {
      const script = pkg.scripts?.[name];
      if (typeof script === 'string' && !script.includes('no test specified')) checks.push(`${manager} run ${name}`);
    }
  }
  if (has('pyproject.toml') || has('requirements.txt')) {
    stack.push('Python');
    if (has('tests') || has('test') || has('pytest.ini')) checks.push('pytest');
  }
  if (has('composer.json')) {
    stack.push(has('artisan') ? 'PHP (Laravel)' : 'PHP');
    if (has('artisan')) checks.push('php artisan test');
    else if (has('phpunit.xml') || has('phpunit.xml.dist')) checks.push('vendor/bin/phpunit');
  }
  if (has('go.mod')) { stack.push('Go'); checks.push('go test ./...'); }
  if (has('Cargo.toml')) { stack.push('Rust'); checks.push('cargo test'); }
  if (has('Gemfile')) { stack.push('Ruby'); if (has('spec')) checks.push('bundle exec rspec'); }
  if (has('pom.xml')) { stack.push('Java (Maven)'); checks.push('mvn test'); }
  if (has('build.gradle') || has('build.gradle.kts')) { stack.push('JVM (Gradle)'); checks.push('gradle test'); }
  return { root, stack, checks };
}

export function describeProject({ stack, checks }) {
  if (!stack.length) return '';
  const lines = [`ADIF project scan: ${stack.join(', ')}.`];
  lines.push(checks.length ? `Available checks: ${checks.map((c) => `\`${c}\``).join(', ')}.` : 'No automated checks were detected.');
  return lines.join('\n');
}
