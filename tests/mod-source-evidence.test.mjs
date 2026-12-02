import test from 'node:test';
import assert from 'node:assert/strict';
import {hasPinnedModSource, resolveModSourceEvidence} from '../packages/engine/core/mod-source-evidence.mjs';

const iris = {id:'irisveil', version:'0.3.0', sourceURLs:[
  {kind:'issues',url:'https://github.com/leon-o/iris-veil-compat/issues'},
  {kind:'homepage',url:'https://github.com/leon-o/iris-veil-compat'},
]};
const irisDigest = 'a1927c93535088a079f7b001d69db54795c36fd19ec9f044ea310c8eb3fadee5';

test('an installed Iris & Veil release can be identified down to the author-distributed artifact', () => {
  const evidence = resolveModSourceEvidence({...iris, sha256:irisDigest});
  assert.equal(evidence.repository, 'https://github.com/leon-o/iris-veil-compat');
  assert.equal(evidence.source.verification, 'published-file');
  assert.equal(evidence.source.tag, '1.21.1+0.3.0-beta');
  assert.equal(evidence.source.commit, '062cd7f2ff90736e89e2576a5a0a88cd412ef117');
  assert.equal(evidence.source.url, evidence.repository + '/tree/' + evidence.source.commit);
  assert.equal(evidence.fix, null);
  assert.deepEqual(evidence.declaredURLs.map(item => item.kind), ['issues','homepage']);
});

test('a matching version declaration identifies upstream only; a repack stays unverified', () => {
  assert.equal(resolveModSourceEvidence(iris).source.verification, 'upstream-version');
  assert.equal(resolveModSourceEvidence({...iris, sha256:'0'.repeat(64)}).source, null);
  assert.equal(resolveModSourceEvidence({...iris, version:'0.3.1'}).source, null);
  assert.equal(resolveModSourceEvidence({...iris, sourceURLs:['https://github.com/another/fork']}).source, null);
  assert.equal(hasPinnedModSource(iris), true);
  assert.equal(hasPinnedModSource({...iris, version:'0.3.0-beta'}), false);
});

test('Sodium without a manifest repository needs the exact NeoForge artifact digest', () => {
  const sodium = {id:'sodium',version:'0.8.12+mc1.21.1'};
  assert.equal(resolveModSourceEvidence(sodium), null);
  const info = resolveModSourceEvidence({...sodium, sha256:'2F9E69EC9521E657100EF83B3BDF3F18DBA6078D57F9853722D7643A577B2266'});
  assert.equal(info.source.releaseURL, 'https://modrinth.com/mod/sodium/version/S3DUMfBo');
  assert.equal(info.source.tag, 'mc1.21.1-0.8.12');
  assert.equal(info.source.verification, 'published-file');
  assert.equal(info.fix, null);
});

test('unknown mod declarations work offline without promoting issues, branches or query strings to verified sources', () => {
  const example = {id:'other', version:'1', sourceURLs:[
    {kind:'source',url:'https://github.com/Example/other.git'},
    {kind:'homepage',url:'https://github.com/example/other'},
    'https://github.com/Example/other/issues/12?token=do-not-forward#resolved',
    'https://github.com.evil.example/Example/other', 'https://github.com@evil.example/Example/other',
    'http://github.com/Example/other', 'https://github.com/settings/profile',
    'https://github.com/Example/%2e%2e', 'https://github.com:8443/Example/other',
  ]};
  const result = resolveModSourceEvidence(example);
  assert.deepEqual(result.declaredURLs.map(link => link.url), [
    'https://github.com/Example/other','https://github.com/Example/other/issues',
  ]);
  assert.equal(result.source,null);
  assert.equal(result.fix,null);
  assert.equal(resolveModSourceEvidence({...example, sourceURLs:'bad'}), null);
});
