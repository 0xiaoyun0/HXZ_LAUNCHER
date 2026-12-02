import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {crashReport,diagnosticText} from '../packages/engine/core/diagnostics.mjs';
import {playerError} from '../packages/engine/core/player-errors.mjs';
import * as progress from '../packages/engine/core/task-progress.mjs';

const screenReport = [
  '---- Minecraft Crash Report ----', 'Description: Rendering screen', '',
  'java.util.ConcurrentModificationException: null',
  '    at java.base/java.util.Vector.forEach(Vector.java:123)',
  '    at net.neoforged.neoforge.client.ClientHooks.drawScreen(ClientHooks.java:456)',
  '', '-- Screen render details --', 'Details:', '    Screen name: xaero.lib.client.gui.GuiUpdateAll',
  '', '-- System Details --', 'Installed mods: some.network.NetworkHandler'
].join('\n');

test('a fresh crash report takes precedence over incidental networking and optional mod warnings', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'hxz-crash-'));
  t.after(() => fs.rm(cwd, {recursive:true, force:true}));
  await fs.mkdir(path.join(cwd, 'crash-reports'));
  await fs.writeFile(path.join(cwd, 'crash-reports', 'crash-fixture.txt'), screenReport + '\n' + 'x'.repeat(300_000));
  const log = ['[WARN] Optional download failed: socket timeout', '[Network thread/INFO] online', '[WARN] incompatible mod in optional integration'];
  const report = await crashReport({cwd,id:'test',started:Date.now(),code:1,logs:log,secrets:[],java:'java',sessionKey:'one',version:'0.10.1'});
  assert.equal(report.issue?.code, 'renderScreen');
  assert.match(report.summary, /ConcurrentModificationException/);
  assert.match(report.summary, /xaero\.lib\.client\.gui\.GuiUpdateAll/);
  assert.doesNotMatch(report.summary, /socket timeout|optional integration/);
  assert.match(diagnosticText(report), /^HXZ Launcher 0\.10\.1 · 游戏异常诊断/);
  const task = progress.newTaskProgress();
  progress.updateTaskProgress(task, {phase:'游戏进程已退出',busy:false,failed:true,failure:'游戏退出码 1',exitSession:'one'});
  assert.equal(progress.applyTaskCrash(task, report), true);
  assert.deepEqual(task.crashIssue, report.issue);
  assert.equal(task.crashSummary, report.summary);
  progress.updateTaskProgress(task, {phase:'准备下一实例',busy:true});
  assert.equal(progress.applyTaskCrash(task, report), false);
  assert.equal(task.crashIssue, null);
});

test('a terminated game uses its causal evidence and prelaunch operations keep their network diagnoses', async t => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'hxz-crash-'));
  t.after(() => fs.rm(cwd, {recursive:true, force:true}));
  for (const [lines, code] of [
    [['[Network thread/INFO] ready', '[Render thread/FATAL] java.lang.IllegalStateException: bad frame'], 'crash'],
    [['[WARN] optional telemetry socket timeout'], 'crash'],
    [['[WARN] optional telemetry socket timeout', screenReport], 'renderScreen'],
    [['Exception in thread "Render thread" java.lang.OutOfMemoryError: Java heap space'], 'outOfHeap'],
    [['Exception in thread "main" net.neoforged.fml.ModLoadingException: failed to load'], 'mod'],
    [['Exception in thread "main" java.lang.UnsupportedClassVersionError: class file version'], 'java'],
    [['FATAL ERROR in native method: processing of -javaagent failed'], 'javaAgent'],
    [['Could not reserve enough space for object heap'], 'heap'],
    [['Exception in thread "main" java.net.UnknownHostException: sample.invalid'], 'network'],
    [['[WARN] java.net.UnknownHostException: optional.invalid', 'Exception in thread "Render thread" java.lang.IllegalStateException: bad frame'], 'crash']
  ]) {
    const report = await crashReport({cwd,id:'test',started:Date.now(),code:1,logs:lines,secrets:[],java:'java'});
    assert.equal(report.issue?.code, code, lines.join('\n'));
  }
  assert.equal(playerError('游戏退出码 1，请查看最后的错误日志', 'game.launch').code, 'crash');
  assert.equal(playerError('fetch failed: ECONNREFUSED', 'game.launch').code, 'network');
  assert.equal(playerError('fetch failed: ECONNREFUSED', 'install.update').code, 'download');
  assert.equal(playerError('fetch failed: ECONNREFUSED', 'account.login').code, 'skinNetwork');
  const native = await crashReport({cwd,id:'test',started:Date.now(),code:-1073741819,logs:['[Network thread/INFO] ready'],secrets:[],java:'java'});
  assert.equal(native.issue.code, 'nativeCrash');
});
