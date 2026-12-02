// Release tags and commits were checked against the author's repository. The
// digest identifies one distributed JAR, not every loader build of that version.
const releases = new Map([
  ['irisveil', new Map([['0.3.0', {
    repository: 'leon-o/iris-veil-compat',
    tag: '1.21.1+0.3.0-beta',
    commit: '062cd7f2ff90736e89e2576a5a0a88cd412ef117',
    sha256: 'a1927c93535088a079f7b001d69db54795c36fd19ec9f044ea310c8eb3fadee5',
    releaseURL: 'https://github.com/leon-o/iris-veil-compat/releases/tag/1.21.1%2B0.3.0-beta',
  }]])],
  ['sodium', new Map([['0.8.12+mc1.21.1', {
    repository: 'CaffeineMC/sodium',
    tag: 'mc1.21.1-0.8.12',
    commit: '53306ac4db8f9fae1655c81539ffcd79e4afc4fb',
    sha256: '2f9e69ec9521e657100ef83b3bdf3f18dba6078d57f9853722d7643a577b2266',
    releaseURL: 'https://modrinth.com/mod/sodium/version/S3DUMfBo',
  }]])],
]);

const reservedOwners = new Set('about account apps collections copilot dashboard discussions enterprise events explore features github-copilot issues join login logout marketplace notifications organizations orgs pricing pulls search security sessions settings sponsors topics trending users'.split(' '));
const declaredLabels = {source:'模组清单声明的源码仓库', issues:'模组清单声明的问题跟踪页', homepage:'模组清单声明的项目页'};

function declaredLink(entry) {
  const raw = typeof entry === 'string' ? entry : entry?.url;
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  // Keep only the repository identity and tracker root. A query, issue title,
  // branch or fragment from an installed JAR cannot become a release/fix claim.
  const match = /^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)(?:\/(issues|tree|blob|releases|wiki|discussions)(?:\/[^?#\s\\]*)?)?\/?(?:[?#][^\s\\]*)?$/i.exec(raw);
  if (!match) return null;
  const [,owner,name,section] = match;
  const repo = name.replace(/\.git$/i,'');
  if (reservedOwners.has(owner.toLowerCase()) || !/^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(owner) ||
      !repo || repo === '.' || repo === '..' || repo.length > 100) return null;
  const repository = 'https://github.com/' + owner + '/' + repo;
  let kind = 'homepage';
  if (section?.toLowerCase() === 'issues' || entry?.kind === 'issues') kind = 'issues';
  else if (entry?.kind === 'source' || /^(tree|blob)$/i.test(section || '')) kind = 'source';
  return {kind, label:declaredLabels[kind], repository, url:repository + (kind === 'issues' ? '/issues' : '')};
}

export function hasPinnedModSource({id, version}) {
  return releases.get(id)?.has(version) === true;
}

// Synchronous and offline. Callers provide declarations from the same installed
// JAR; its digest is optional, and only a pinned ID/version needs to be hashed.
export function resolveModSourceEvidence({id, version, sourceURLs, sha256}) {
  const links = new Map();
  for (const entry of Array.isArray(sourceURLs) ? sourceURLs.slice(0, 32) : []) {
    const link = declaredLink(entry);
    if (!link) continue;
    const key = link.url.toLowerCase();
    if (!links.has(key) || link.kind === 'source') links.set(key, link);
  }
  const declaredURLs = [...links.values()];
  const declared = declaredURLs.find(link => link.kind === 'source') || declaredURLs[0];
  const release = releases.get(id)?.get(version);
  let source = null;
  let repository = declared?.repository;
  if (release) {
    const upstream = 'https://github.com/' + release.repository;
    const matchesArtifact = typeof sha256 === 'string' && sha256.toLowerCase() === release.sha256;
    const declaresUpstream = declaredURLs.some(link => link.repository.toLowerCase() === upstream.toLowerCase());
    if (matchesArtifact || (sha256 == null && declaresUpstream)) {
      repository = upstream;
      source = {
        verification:matchesArtifact ? 'published-file' : 'upstream-version',
        label:matchesArtifact ? '与已安装发布文件对应的版本源码' : '清单所声明项目的同版本源码',
        url:upstream + '/tree/' + release.commit,
        commit:release.commit, tag:release.tag, releaseURL:release.releaseURL,
      };
    }
  }
  return repository ? {repository, declaredURLs, source, fix:null} : null;
}
