import fs from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';

// The published ZIPs import content-addressed modules from the desktop host.
// Preserve their filenames while forwarding each old import to the current
// module instance, including React and the launcher state.
const fingerprint = /-[\w-]{8}(?=\.(?:js|css)$)/;
const assetName = /(?<![\w.-])([\w.-]+-[\w-]{8}\.(?:js|css))(?![\w.-])/g;

export function publishedAssets(lock, manifestFiles) {
  const published = new Map();
  const current = new Map();
  for (const name of lock?.assets || []) {
    const key = name.replace(fingerprint, '');
    if (published.has(key)) throw Error('已发布扩展资源名称冲突：'+name);
    published.set(key, name);
  }
  for (const file of manifestFiles) {
    if (path.posix.dirname(file) !== 'assets') continue;
    const name = path.posix.basename(file);
    const old = published.get(name.replace(fingerprint, ''));
    if (!old) continue;
    if (current.has(old) && current.get(old) !== name) throw Error('当前扩展资源名称冲突：'+name);
    current.set(old, name);
  }
  for (const old of published.values()) if (!current.has(old)) throw Error('找不到已发布扩展依赖：'+old);
  const names = new Map([...current].map(([old,name]) => [name,old]));
  function filename(file) {
    if (path.posix.dirname(file) !== 'assets') return file;
    return 'assets/'+(names.get(path.posix.basename(file)) || path.posix.basename(file));
  }
  function content(file, bytes) {
    if (!lock || !/^assets\/[^/]+\.(?:js|css)$/.test(file)) return bytes;
    return Buffer.from(bytes.toString('utf8').replace(assetName, name => names.get(name) || name));
  }
  async function forwardCore(root, core) {
    for (const [old, name] of current) {
      if (old === name || !core.has('assets/'+name)) continue;
      const target = JSON.stringify('./'+name);
      let source;
      if (name.endsWith('.css')) {
        source = '@import '+target+';\n';
      } else {
        const contents = await fs.readFile(path.join(root,'assets',name),'utf8');
        const result = await build({stdin:{contents},format:'esm',write:false,metafile:true});
        const exports = Object.values(result.metafile.outputs)[0].exports;
        source = 'export * from '+target+';\n' + (exports.includes('default') ? 'export {default} from '+target+';\n' : '');
      }
      await fs.writeFile(path.join(root,'assets',old), source, {flag:'wx'});
    }
  }
  return {filename, content, forwardCore};
}
