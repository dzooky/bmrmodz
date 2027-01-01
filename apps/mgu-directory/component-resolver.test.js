'use strict';

const assert = require('assert').strict || require('assert');
const resolver = require('./component-resolver');

function main() {
  assert.deepStrictEqual(resolver.normalizeSource({ type: 'github', repo: ' Owner/Repo ', channel: ' branch:main ', url: 'ignored' }),
    { type: 'github', repo: 'Owner/Repo', channel: 'branch:main' });
  assert.deepStrictEqual(resolver.normalizeSource({ type: 'github', repo: 'Owner/Repo', channel: null }),
    { type: 'github', repo: 'Owner/Repo' });
  assert.deepStrictEqual(resolver.normalizeSource({ type: 'github', repo: 'Owner/Repo', channel: '  ' }),
    { type: 'github', repo: 'Owner/Repo' });
  assert.deepStrictEqual(resolver.normalizeSource({ type: 'https', url: ' https://example.org/catalog.json ', repo: 'ignored', channel: 'ignored' }),
    { type: 'https', url: 'https://example.org/catalog.json' });
  assert.strictEqual(resolver.normalizeSource({ type: 'file', path: '/tmp/x' }), null);
  assert.strictEqual(resolver.normalizeSource({ type: 'github', repo: '' }), null);
  assert.strictEqual(resolver.normalizeSource(null), null);

  assert.deepStrictEqual(resolver.sourceInput({ type: 'github', repo: 'Owner/Repo', channel: 'branch:main' }),
    { type: 'github', repo: 'Owner/Repo', channel: 'branch:main' });
  assert.deepStrictEqual(resolver.sourceInput({ type: 'github', repo: 'Owner/Repo', channel: null, url: null }),
    { type: 'github', repo: 'Owner/Repo' });
  assert.deepStrictEqual(resolver.sourceInput({ type: 'https', url: 'https://example.org/catalog.json' }),
    { type: 'https', url: 'https://example.org/catalog.json' });
  assert.strictEqual(resolver.sourceKey({ type: 'github', repo: 'Owner/Repo' }), 'github:owner/repo');
  assert.strictEqual(resolver.sourceKey({ type: 'https', url: 'https://example.org/x' }), 'https:https://example.org/x');
  assert.strictEqual(resolver.normalizeRepositoryIdentity(' Owner/Repo/ '), 'owner/repo');
  assert.strictEqual(resolver.normalizeRepositoryIdentity('owner/repo///'), 'owner/repo');
  assert.strictEqual(resolver.normalizeRepositoryIdentity('bmrmodz'), '');
  assert.strictEqual(resolver.normalizeRepositoryIdentity('https://github.com/Owner/Repo/'), 'owner/repo');
  assert.strictEqual(resolver.normalizeRepositoryIdentity('https://github.com/Owner/Repo?tab=readme'), 'owner/repo');
  assert.strictEqual(resolver.normalizeRepositoryIdentity('github.com/Owner/Repo/'), 'owner/repo');
  assert.strictEqual(resolver.normalizeRepositoryIdentity(' / '), '');
  assert.strictEqual(resolver.normalizeRepositoryIdentity(null), '');
  assert.deepStrictEqual(resolver.normalizeSource({ type: 'github', repo: ' Owner/Repo/ ' }),
    { type: 'github', repo: 'Owner/Repo' });
  assert.deepStrictEqual(resolver.sourceInput({ type: 'github', repo: 'Owner/Repo/', channel: 'branch:main' }),
    { type: 'github', repo: 'Owner/Repo', channel: 'branch:main' });
  assert.strictEqual(resolver.sourceKey({ type: 'github', repo: ' Owner/Repo/ ' }), 'github:owner/repo');
  assert.strictEqual(resolver.sameSource({ type: 'github', repo: 'owner/repo' }, { type: 'github', repo: 'OWNER/REPO' }), true);
  assert.strictEqual(resolver.sameSource({ type: 'github', repo: 'owner/repo/' }, { type: 'github', repo: 'OWNER/REPO' }), true);
  assert.strictEqual(resolver.sameSource({ type: 'github', repo: 'owner/repo', channel: 'main' }, { type: 'github', repo: 'owner/repo' }), false);

  const sources = [
    { id: 's1', type: 'github', label: 'Other/Repo', status: 'ok' },
    { id: 's2', type: 'github', label: 'Owner/Repo', status: 'ok' },
    { id: 's3', type: 'https', label: 'https://example.org/catalog.json', status: 'ok' },
    { id: 's4', type: 'github', label: ' DZOOKY/BMRMODZ/ ', status: 'ok' },
    { id: 's5', type: 'github', label: 'BMRMODZ', status: 'ok' }
  ];
  assert.strictEqual(resolver.findMatchingSource(sources, { type: 'github', repo: 'owner/repo' }).id, 's2');
  assert.strictEqual(resolver.findMatchingSource(sources, { type: 'github', repo: 'dzooky/bmrmodz' }).id, 's4');
  assert.strictEqual(resolver.findMatchingSource(sources, { type: 'github', repo: 'bmrmodz' }), null,
    'repository display names must not be used as identity');
  assert.strictEqual(resolver.findMatchingSource(sources, { type: 'https', url: 'https://example.org/catalog.json' }).id, 's3');
  assert.strictEqual(resolver.findMatchingSource(sources, { type: 'github', repo: 'missing/repo' }), null);
  assert.strictEqual(resolver.findMatchingSource([{ id: 's6', type: 'github', label: '', repo: 'Owner/Repo/' }],
    { type: 'github', repo: 'owner/repo' }).id, 's6');
  assert.strictEqual(resolver.findMatchingSource([{ id: 's7', type: 'github', label: 'https://github.com/Owner/Repo/' }],
    { type: 'github', repo: 'owner/repo' }).id, 's7');

  assert.strictEqual(resolver.listedIdOf({ id: 'foo2', listedId: 'foo' }), 'foo');
  assert.strictEqual(resolver.listedIdOf({ id: 'foo', listedId: null }), 'foo');
  assert.strictEqual(resolver.listedIdOf({ id: 'foo@src', listedId: 'foo' }), 'foo');

  const collisionState = {
    sources: [{ id: 'src-a', type: 'github', label: 'Owner/Repo', status: 'ok' }],
    components: [
      { id: 'foo', source: 'src-other', listedId: null, title: 'Foo', installed: null, status: 'available' },
      { id: 'foo2', source: 'src-a', listedId: 'foo', title: 'Foo', installed: null, status: 'available' },
      { id: 'bar', source: 'src-a', listedId: null, title: 'Bar', installed: null, status: 'available' }
    ]
  };
  const resolved = resolver.resolveComponent(collisionState, 'src-a', 'foo');
  assert.strictEqual(resolved.ok, true);
  assert.strictEqual(resolved.row.id, 'foo2', 'collision row must use the exact components[].id');
  assert.strictEqual(resolved.row.listedId, 'foo');
  assert.strictEqual(resolver.resolveComponent(collisionState, 'src-a', 'bar').row.id, 'bar');
  assert.strictEqual(resolver.resolveComponent(collisionState, 'src-a', 'missing').code, 'component_not_found');
  assert.strictEqual(resolver.resolveComponent(collisionState, 'src-other', 'foo').row.id, 'foo');

  const ambiguousState = {
    components: [
      { id: 'foo', source: 'src-a', listedId: 'foo' },
      { id: 'foo@src-a', source: 'src-a', listedId: 'foo' }
    ]
  };
  assert.strictEqual(resolver.resolveComponent(ambiguousState, 'src-a', 'foo').code, 'ambiguous_component');

  const base = { id: 'c', source: 'src-a', listedId: 'c', installed: null, status: 'available', blocked: null, compat: 'yes', error: null, queued: false, pendingReboot: false, nextStart: null };
  assert.strictEqual(resolver.classifyComponent(base, {}).state, 'available');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { error: 'failed' }), {}).state, 'error');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { blocked: 'conflict' }), {}).state, 'blocked');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { compat: 'no' }), {}).state, 'incompatible');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { installed: '1.0.0', status: 'installed' }), {}).state, 'installed');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { installed: '1.0.0', status: 'update' }), {}).update, true);
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { installed: '1.0.0', pendingReboot: true }), {}).state, 'restart_required');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { nextStart: 'install' }), {}).state, 'restart_required');
  assert.strictEqual(resolver.classifyComponent(Object.assign({}, base, { queued: true }), {}).state, 'installing');
  assert.strictEqual(resolver.classifyComponent(BaseWithoutInstalled(), { busy: { id: 'c', op: 'install', phase: 'download' } }).state, 'installing');
  assert.strictEqual(resolver.classifyComponent(BaseWithoutInstalled(), { busy: { id: 'other', op: 'install', phase: 'download' } }).state, 'available');
  console.log('all component-resolver tests passed');
}

function BaseWithoutInstalled() {
  return { id: 'c', source: 'src-a', listedId: 'c', installed: null, status: 'available', blocked: null, compat: 'yes', error: null, queued: false, pendingReboot: false, nextStart: null };
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
