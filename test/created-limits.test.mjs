import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pause, setup } from './support/created.mjs';

test('a path that the user made again is not approved', () => {
  const s = setup();
  s.bash('mkdir ~/again && touch ~/again.txt');
  fs.rmSync(s.at('again'), { recursive: true });
  fs.rmSync(s.at('again.txt'));
  s.user(() => { fs.mkdirSync(s.at('again')); fs.writeFileSync(s.at('again.txt'), 'x'); });
  assert.equal(s.decide('rm -rf ~/again'), 'ask');
  assert.equal(s.decide('rm ~/again.txt'), null);
});

test('only a plain deletion is approved', () => {
  const s = setup();
  s.user(() => { fs.mkdirSync(s.at('docs')); fs.symlinkSync(s.at('docs'), s.at('link')); });
  s.bash('mkdir ~/own && touch ~/own/f && ln -s ~/docs ~/own/link && git init -q ~/own/repo');
  assert.equal(s.decide('rm -rf ~/own'), 'allow');
  for (const command of ['mv ~/docs ~/own/; rm -rf ~/own', 'rm -rf ~/own/*', 'rm -rf ~/own $X', 'rm -rf $X/own', 'sudo rm -rf ~/own', 'rm -rf ~/own/../docs', 'rm -rf ~/own/link/../docs',
    'HOME=/etc; rm -rf ~/own', 'cd /; rm -rf ../own ~', 'rm -rf ~', 'rm -rf ~/own/repo/.git', 'rm -rf ~/{own,docs}', 'rm -rf ~/own "$(ls)"', 'rm -rf ~/own | sh', 'T=~/own; T=~/docs; rm -rf $T',
    'if true; then rm -rf ~/own; fi', 'rm -rf ~/work', 'rm -rf ~/link/', 'rm -rf ~/docs'])
    assert.notEqual(s.decide(command), 'allow', command);
  assert.equal(s.decide('rm -rf node_modules'), null);
});

test('unfinished calls prove nothing, failed ones count', () => {
  const s = setup();
  s.bash('mkdir ~/open', { end: null });
  assert.equal(s.decide('rm -rf ~/open'), 'ask');
  s.bash('mkdir ~/failed; false', { end: 'PostToolUseFailure' });
  assert.equal(s.decide('rm -rf ~/failed'), 'allow');
  s.bash('sleep 0.01');
  s.call('Bash', { command: 'sleep 5' }, () => fs.mkdirSync(s.at('meanwhile')));
  assert.equal(s.decide('rm -rf ~/meanwhile'), 'ask');
});

test('time spent on a permission prompt is not counted', () => {
  const s = setup();
  s.call('Bash', { command: 'npm install' }, () => { fs.mkdirSync(s.at('early')); pause(300); }, { duration_ms: 1 });
  assert.equal(s.decide('rm -rf ~/early'), 'ask');
});

test('a background command claims only what exists when its call returns', () => {
  const s = setup();
  s.bash('mkdir ~/own');
  s.bash('mkdir ~/started', { input: { run_in_background: true } });
  assert.equal(s.decide('rm -rf ~/started'), 'allow');
  s.user(() => fs.writeFileSync(s.at('own', 'mine.md'), 'x'));
  assert.equal(s.decide('rm -rf ~/own'), 'ask');
});

test('a file of the user stays protected after a script or a glob replaces it', () => {
  const s = setup();
  for (const name of ['one', 'two']) s.bash(`mkdir ~/${name} && echo a > ~/${name}/own.md`);
  s.bash('cp ~/nothing ~/notes.txt');
  s.user(() => { for (const file of ['one/mine.md', 'two/mine.md', 'notes.txt']) fs.writeFileSync(s.at(file), 'old'); });
  fs.writeFileSync(path.join(s.cwd, 'fmt.sh'), 'for f in one/mine.md notes.txt; do cp ../../$f ../../$f.t; mv ../../$f.t ../../$f; done');
  s.bash('sh fmt.sh');
  s.bash("sed -i 's/old/new/' ~/two/*.md");
  for (const command of ['rm -rf ~/one', 'rm -rf ~/two']) assert.equal(s.decide(command), 'ask', command);
  assert.equal(s.decide('rm ~/notes.txt'), null);
});

test('a path the user made again stays protected after a script replaces it', () => {
  const s = setup();
  s.bash('echo a > ~/f.txt');
  s.bash('rm ~/f.txt');
  s.user(() => fs.writeFileSync(s.at('f.txt'), 'mine'));
  fs.writeFileSync(path.join(s.cwd, 'x.sh'), 'cp ../../f.txt ../../t; mv ../../t ../../f.txt');
  s.bash('sh x.sh');
  assert.equal(s.decide('rm ~/f.txt'), null);
});

test('work of the user in a file an agent made protects it', () => {
  const s = setup();
  s.bash('mkdir ~/app && echo a > ~/app/main.js');
  s.user(() => fs.appendFileSync(s.at('app', 'main.js'), 'hours of work'));
  assert.equal(s.decide('rm -rf ~/app'), 'ask');
  s.bash('echo b >> ~/app/main.js');
  assert.equal(s.decide('rm -rf ~/app'), 'ask');
});

test('members that work at the same time do not spoil each other', () => {
  const s = setup();
  s.bash('mkdir ~/shared');
  s.call('Bash', { command: 'node build.js' }, () => {
    fs.writeFileSync(s.at('shared', 'one'), '1');
    s.bash('touch ~/shared/two', { session_id: 's2' });
    fs.writeFileSync(s.at('shared', 'three'), '3');
  });
  assert.equal(s.decide('rm -rf ~/shared'), 'allow');
});

test('links, redirects, subshells and other folders are not approved', () => {
  const s = setup();
  s.user(() => { fs.mkdirSync(s.at('docs')); fs.writeFileSync(s.at('docs', 'p'), 'x'); fs.mkdirSync(s.at('other', 'a', 'b'), { recursive: true }); fs.mkdirSync(s.at('other', 'own')); });
  s.bash('ln -s ~/docs ~/shortcut; mkdir ~/own; ln -s ~/docs ~/own/link');
  assert.equal(s.decide('rm ~/shortcut'), 'allow');
  for (const command of ['rm -rf ~/shortcut/', 'rm -rf ~/own/link/', 'rm -rf ~/shortcut/p', 'rm -rf ~/own; echo hi 2> ~/docs/p', 'rm -rf ~/own && ls 2>~/docs/p', 'true 2> ~/docs/p; rm -rf ~/own',
    '(T=~/own); rm -rf $T/docs', 'T=~/own | rm -rf $T/docs', 'T=~/own & rm -rf $T/docs', 'false && T=~/own; rm -rf $T/docs', "test -v 'a[$(rm -rf ~/docs)]'; rm -rf ~/own"])
    assert.notEqual(s.decide(command), 'allow', command);
  const from = (agent) => s.send({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf ../../own', workdir: s.at('other', 'a', 'b') } }, agent)?.hookSpecificOutput?.permissionDecision;
  for (const agent of ['claude', 'opencode', 'codex']) assert.notEqual(from(agent), 'allow', agent);
  assert.notEqual(s.decide('rm -rf ../../own', 'opencode'), 'allow');
});

test('a damaged or missing log falls back to asking', () => {
  const s = setup();
  s.user(() => fs.mkdirSync(s.at('x')));
  assert.equal(s.decide('rm -rf ~/x'), 'ask');
  s.bash('mkdir ~/y');
  fs.appendFileSync(s.at('.adif', 'state', 'created.jsonl'), 'not json\n{"k":\nnull\n');
  s.bash('mkdir ~/z');
  assert.equal(s.decide('rm -rf ~/x'), 'ask');
  assert.equal(s.decide('rm -rf ~/z'), 'allow');
});

test('the log holds no contents or failed names', () => {
  const s = setup();
  s.bash('TOKEN=verysecret; echo hunter2 > ~/plain');
  assert.doesNotMatch(fs.readFileSync(s.at('.adif', 'state', 'created.jsonl'), 'utf8'), /verysecret|hunter2/);
});

test('each agent gets the approval in its own form', () => {
  const s = setup();
  s.bash('mkdir ~/own');
  assert.equal(s.decide('rm -rf ~/own', 'codex'), null);
  const request = { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf ~/own' } };
  assert.deepEqual(s.send(request, 'codex').hookSpecificOutput.decision, { behavior: 'allow' });
  assert.equal(s.send({ ...request, tool_input: { command: 'rm -rf ~/work' } }, 'codex'), null);
  assert.equal(s.decide('rm -rf ~/own', 'opencode'), 'allow');
  const agy = (name, command) => s.send({ hookEventName: name, conversationId: 'c', toolCall: { id: '7', name: 'run_command', args: { CommandLine: command } } }, 'antigravity');
  agy('PreToolUse', 'mkdir ~/agy');
  fs.mkdirSync(s.at('agy'));
  agy('PostToolUse', 'mkdir ~/agy');
  assert.equal(agy('PreToolUse', 'rm -rf ~/agy').decision, 'auto_approve');
  assert.equal(agy('PreToolUse', 'rm -rf ~/work').decision, 'force_ask');
});

test('a refused or interrupted call hides nothing', () => {
  const s = setup();
  for (const name of ['one', 'two']) s.bash(`mkdir ~/${name} && echo a > ~/${name}/x`);
  assert.equal(s.decide('git push --force'), 'ask');
  s.user(() => { fs.writeFileSync(s.at('one', 'mine.md'), 'old'); fs.appendFileSync(s.at('two', 'x'), 'work'); });
  fs.writeFileSync(path.join(s.cwd, 'fmt.sh'), 'cp ../../one/mine.md ../../one/t; mv ../../one/t ../../one/mine.md');
  s.bash('sh fmt.sh');
  s.bash('echo b >> ~/two/x');
  assert.equal(s.decide('rm -rf ~/one'), 'ask');
  assert.equal(s.decide('rm -rf ~/two'), 'ask');
});

test('an old file that an unread script brings in is not approved, an unpacked archive is', () => {
  const s = setup();
  const old = (...parts) => { fs.writeFileSync(s.at(...parts), 'x'); fs.utimesSync(s.at(...parts), 1e9, 1e9); };
  s.bash('mkdir ~/box ~/unpacked');
  s.call('Bash', { command: 'tar -xf a.tar -C ~/unpacked' }, () => old('unpacked', 'a'));
  s.call('Bash', { command: 'npm run organize' }, () => old('box', 'photo.jpg'));
  // macOS moves the birth time back along with an old date, so there ADIF still asks.
  assert.equal(s.decide('rm -rf ~/unpacked'), process.platform === 'darwin' ? 'ask' : 'allow');
  assert.equal(s.decide('rm -rf ~/box'), 'ask');
});

test('a file of the user in vendor stays protected', () => {
  const s = setup();
  s.bash('mkdir -p ~/own/vendor');
  s.user(() => fs.writeFileSync(s.at('own', 'vendor', 'mine'), 'x'));
  s.bash('sed -i s/x/y/ ~/own/vendor/*');
  assert.equal(s.decide('rm -rf ~/own'), 'ask');
});

test('a notebook edit is recorded from start to end', () => {
  const s = setup();
  const file = s.at('n.ipynb');
  s.call('NotebookEdit', { notebook_path: file }, () => fs.writeFileSync(file, '{}'));
  assert.equal(s.decide('rm ~/n.ipynb'), 'allow');
});
