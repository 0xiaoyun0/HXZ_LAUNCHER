import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

export async function buildTrialBox(worker) {
  const dir=path.join(worker,'resources','repair-trial');
  await fs.mkdir(dir,{recursive:true});
  const csc=path.join(process.env.SystemRoot,'Microsoft.NET','Framework','v4.0.30319','csc.exe');
  const exe=path.join(dir,'TrialBox.exe');
  await promisify(execFile)(csc,['/nologo','/target:exe','/platform:anycpu','/optimize+','/out:'+exe,path.resolve('resources/repair-trial/TrialBox.cs')],{windowsHide:true});
  return exe;
}
