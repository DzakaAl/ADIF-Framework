import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setup } from './support/created.mjs';

test('what an agent created outside the project is deleted without a question', () => {
  const s = setup();
  s.bash('mkdir -p ~/shop-qa/logs && echo hi > ~/shop-qa/logs/a.txt');
  s.bash('T=~/copy.txt; touch $T');
  s.bash('cd ~ && mkdir rel && touch rel/x');
  s.bash('cp -r ~/shop-qa ~/shop-copy');
  s.call('Write', { file_path: s.at('notes', 'n.md') }, () => { fs.mkdirSync(s.at('notes')); fs.writeFileSync(s.at('notes', 'n.md'), 'x'); });
  for (const command of ['rm -rf ~/shop-qa', `rm -rf "${s.at('shop-qa')}"`, 'rm -rf $HOME/shop-qa/logs 2>/dev/null', 'rm ~/copy.txt', 'rm -r ~/rel',
    'rm -rf ~/shop-qa ~/shop-copy && echo done', 'T=~/shop-qa; rm -rf "$T"', 'rm -rf ../../shop-qa', 'rm -rf ~/notes', 'rm ~/notes/n.md', 'rm -rf ~/shop-qa; ls ~'])
    assert.equal(s.decide(command), 'allow', command);
});

test('folders made by a script count, in every session and for every member', () => {
  const s = setup();
  fs.writeFileSync(path.join(s.cwd, 'make.sh'), 'mkdir -p ~/out/deep; echo 1 > ~/out/deep/f\nmkdir -p ~/Documents/thing\n');
  s.bash('sh make.sh');
  assert.equal(s.decide('rm -rf ~/out'), 'allow');
  const other = s.send({ hook_event_name: 'PreToolUse', session_id: 's2', agent_id: 'qa', agent_type: 'adif-qa', tool_name: 'Bash', tool_input: { command: 'rm -rf ~/out' } });
  assert.equal(other.hookSpecificOutput.permissionDecision, 'allow');
  assert.equal(s.decide('rm -rf ~/Documents/thing'), 'allow');
  // What the user makes while a command runs was not named by it.
  s.call('Bash', { command: 'npm test' }, () => { fs.mkdirSync(s.at('Dokumen')); fs.mkdirSync(s.at('Dokumen', 'laporan')); });
  assert.equal(s.decide('rm -rf ~/Dokumen/laporan'), 'ask');
});

test('a clone is deleted without a question', () => {
  const s = setup();
  s.user(() => spawnSync('bash', ['-c', 'git init -q ~/src && cd ~/src && echo a > f && git add f && git -c user.name=a -c user.email=a@b commit -qm x'], { env: s.env }));
  s.bash('git clone -q --no-hardlinks ~/src ~/one');
  s.bash('git clone -q file://$HOME/src ~/two');
  // macOS moves the birth time back along with an old date, so there ADIF still asks.
  assert.equal(s.decide('rm -rf ~/one ~/two'), process.platform === 'darwin' ? 'ask' : 'allow');
  assert.equal(s.decide('rm -rf ~/src'), 'ask');
});

test('files of the user are never approved', () => {
  const s = setup();
  s.user(() => {
    fs.mkdirSync(s.at('mine'));
    for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']) fs.writeFileSync(s.at('mine', name), 'old\n');
  });
  s.bash("sed -i 's/old/new/' ~/mine/a.txt");
  s.bash("cd ~/mine && sed -i 's/old/new/' b.txt");
  s.bash("sed -i 's/old/new/' ~/mine/*.txt");
  s.bash('echo x > ~/mine/d.txt');
  const e = s.at('mine', 'e.txt');
  s.call('Edit', { file_path: e }, () => { fs.writeFileSync(`${e}.tmp`, 'z'); fs.renameSync(`${e}.tmp`, e); });
  for (const name of ['a', 'b', 'c', 'd', 'e']) assert.equal(s.decide(`rm ~/mine/${name}.txt`), null, name);
  assert.equal(s.decide('rm -rf ~/mine'), 'ask');
});

test('a file of the user inside a folder of an agent protects that folder', () => {
  const s = setup();
  for (const name of ['one', 'two', 'three', 'four']) s.bash(`mkdir ~/${name} && touch ~/${name}/own`);
  s.user(() => { fs.writeFileSync(s.at('one', 'mine.txt'), 'x'); fs.writeFileSync(s.at('precious.txt'), 'x'); fs.mkdirSync(s.at('docs')); fs.writeFileSync(s.at('three', 'edited.txt'), 'old\n'); });
  s.bash('mv ~/precious.txt ~/two/');
  s.bash("sed -i 's/old/new/' ~/three/edited.txt");
  s.bash('mv ~/docs ~/moved');
  for (const name of ['one', 'two', 'three', 'moved']) assert.equal(s.decide(`rm -rf ~/${name}`), 'ask', name);
  assert.equal(s.decide('rm -rf ~/four'), 'allow');
  assert.equal(s.decide('rm -rf ~/four ~/one'), 'ask');
});

test('an old file moved from another disk is recognised by its date', () => {
  const s = setup();
  s.bash('mkdir ~/box');
  // A copy that keeps the old date is what `mv` leaves behind across disks.
  s.call('Bash', { command: 'mv /media/usb/photo.jpg ~/box/' }, () => { fs.writeFileSync(s.at('box', 'photo.jpg'), 'x'); fs.utimesSync(s.at('box', 'photo.jpg'), 1e9, 1e9); });
  assert.equal(s.decide('rm -rf ~/box'), 'ask');
});
