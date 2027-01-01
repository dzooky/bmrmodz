'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const monitor = require('./repo-monitor');
const catalogValidate = require('./catalog-validate');

const tempDirs = [];
function tempFiles(catalog, listText) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-monitor-test-'));
    tempDirs.push(dir);
    const catalogFile = path.join(dir, 'catalog.json');
    const listFile = path.join(dir, 'repositories.txt');
    fs.writeFileSync(catalogFile, monitor.serializeCatalog(catalog));
    fs.writeFileSync(listFile, listText);
    return { dir: dir, catalogFile: catalogFile, listFile: listFile };
}

function repositoryEntry(key, repo, extra) {
    return Object.assign({
        key: key,
        type: 'github',
        repo: repo,
        channel: 'branch:main',
        title: key,
        description: 'Description of ' + key,
        labels: ['app', 'unknown_test'],
        categories: ['vehicle_functions']
    }, extra || {});
}

function catalogWith(repositories, applications) {
    return {
        schemaVersion: 1,
        catalogId: 'test-catalog',
        catalogVersion: '1.0.0',
        publishedAt: '2027-01-01T00:00:00Z',
        development: false,
        repositories: repositories,
        applications: applications || []
    };
}

function applicationEntry(key, repositoryKey, version) {
    const app = {
        key: key,
        repositoryKey: repositoryKey,
        packageId: key.replace(/-/g, '_'),
        title: 'Title ' + key,
        description: 'Description ' + key
    };
    if (version) app.version = version;
    return app;
}

function fakeDiscover(handler) {
    const calls = [];
    function discover(repositories, opts) {
        calls.push({
            repositories: repositories.map(repo => ({ key: repo.key, repo: repo.repo, channel: repo.channel })),
            opts: opts || {}
        });
        const out = {};
        repositories.forEach(repo => {
            out[repo.key] = handler(repo, opts || {});
        });
        return Promise.resolve(out);
    }
    discover.calls = calls;
    return discover;
}

function fakeMetadata(map) {
    const calls = [];
    function fetchMetadata(repo, opts) {
        calls.push({ repo: repo, opts: opts || {} });
        const entry = map[repo] || map[repo.toLowerCase()];
        if (!entry) return Promise.resolve({ ok: false, code: 'not_found' });
        if (typeof entry === 'function') return Promise.resolve(entry(repo, opts || {}));
        if (entry && entry.ok === false) return Promise.resolve(entry);
        return Promise.resolve({ ok: true, metadata: entry });
    }
    fetchMetadata.calls = calls;
    return fetchMetadata;
}

function okApps(apps) {
    return { ok: true, code: 'ok', applications: apps || [], errors: [], tools: [], toolCount: 0 };
}

function failed(code, error) {
    return { ok: false, code: code, applications: [], errors: [], tools: [], toolCount: 0, error: error };
}

function readCatalog(file) {
    return fs.readFileSync(file, 'utf8');
}

function assertValid(catalog) {
    assert.deepStrictEqual(catalogValidate.validateCatalog(catalog), []);
}

const tests = [];
function test(name, fn) {
    tests.push({ name: name, fn: fn });
}

test('unchanged catalog with matching repositories.txt stays byte-identical', async () => {
    const app = {
        key: 'osa',
        repositoryKey: 'dzooky-bmrmodz',
        packageId: 'osa',
        title: 'OSA',
        description: 'Oil service',
        version: '0.2.78',
        compatibility: 'ID7'
    };
    const catalog = catalogWith([repositoryEntry('dzooky-bmrmodz', 'dzooky/bmrmodz')], [app]);
    const files = tempFiles(catalog, '# list\n\nhttps://github.com/dzooky/bmrmodz\n');
    const before = readCatalog(files.catalogFile);
    const discover = fakeDiscover(() => okApps([{
        key: 'osa', packageId: 'osa', title: 'OSA', description: 'Oil service',
        version: '0.2.78', compatibility: 'ID7'
    }]));
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: fakeMetadata({})
    });
    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.written, false);
    assert.strictEqual(readCatalog(files.catalogFile), before);
    assert.strictEqual(result.report.added.length, 0);
    assert.strictEqual(result.report.discoveryFailed.length, 0);
    assert.strictEqual(result.catalog.applications.length, 1);
    assertValid(result.catalog);
});

test('new repository from repositories.txt is added with schema defaults and discovered applications', async () => {
    const appA = applicationEntry('osa', 'dzooky-bmrmodz', '0.2.78');
    const catalog = catalogWith([repositoryEntry('dzooky-bmrmodz', 'dzooky/bmrmodz')], [appA]);
    const files = tempFiles(catalog, [
        '# Repo Explorer repository list',
        'https://github.com/dzooky/bmrmodz',
        'https://github.com/newuser/newrepo'
    ].join('\n') + '\n');
    const discover = fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo') {
            if (repo.channel !== 'branch:main') return failed('manifest_unavailable');
            return okApps([{
                key: 'newapp', packageId: 'newapp', title: 'New App',
                description: 'New app desc', version: '1.2.3', compatibility: 'ID7'
            }]);
        }
        return okApps([{
            key: 'osa', packageId: 'osa', title: 'Title osa',
            description: 'Description osa', version: '0.2.78'
        }]);
    });
    const metadata = fakeMetadata({
        'newuser/newrepo': {
            full_name: 'newuser/newrepo', name: 'newrepo', description: 'New repo desc',
            default_branch: 'main', pushed_at: '2026-12-30T10:00:00Z'
        }
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: metadata,
        token: 'test-token'
    });
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.written, true);
    assertValid(result.catalog);
    assert.deepStrictEqual(result.report.added, [{ repo: 'newuser/newrepo', key: 'newuser-newrepo', channel: 'branch:main' }]);
    assert.deepStrictEqual(result.catalog.repositories[1], {
        key: 'newuser-newrepo',
        type: 'github',
        repo: 'newuser/newrepo',
        channel: 'branch:main',
        title: 'newrepo',
        description: 'New repo desc',
        updatedAt: '2026-12-30T10:00:00Z',
        labels: ['unknown_test'],
        categories: ['vehicle_functions']
    });
    assert.deepStrictEqual(result.catalog.repositories[0], catalog.repositories[0],
        'existing repository metadata must be preserved');
    assert.deepStrictEqual(result.catalog.applications[1], {
        key: 'newapp',
        repositoryKey: 'newuser-newrepo',
        packageId: 'newapp',
        title: 'New App',
        description: 'New app desc',
        version: '1.2.3',
        compatibility: 'ID7'
    });
    assert.strictEqual(result.catalog.applications[0].key, 'osa');
    assert.strictEqual(metadata.calls.length, 1, 'metadata is fetched only for new repositories');
    assert.strictEqual(metadata.calls[0].repo, 'newuser/newrepo');
    assert.strictEqual(metadata.calls[0].opts.token, 'test-token');
    assert.ok(discover.calls.every(call => call.opts.token === 'test-token'),
        'discovery receives the GitHub token');
    assert.ok(discover.calls.some(call => call.repositories.length === 1 &&
        call.repositories[0].channel === 'branch:main'), 'branch channel is probed first');
    const written = JSON.parse(readCatalog(files.catalogFile));
    assert.deepStrictEqual(written, result.catalog);
    assert.ok(result.summary.includes('Added repositories: 1'));
    assert.ok(result.summary.includes('newuser/newrepo'));
    assert.strictEqual(readCatalog(files.listFile), [
        '# Repo Explorer repository list',
        'https://github.com/dzooky/bmrmodz',
        'https://github.com/newuser/newrepo'
    ].join('\n') + '\n', 'repositories.txt is never rewritten by a monitor run');
});

test('new repository falls back to the releases channel when branch discovery fails', async () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, 'https://github.com/rel/only\n');
    const discover = fakeDiscover(repo => {
        if (repo.repo === 'rel/only') {
            if (repo.channel === 'branch:main') return failed('manifest_unavailable');
            if (repo.channel === 'releases') return okApps([]);
            return failed('unexpected_channel');
        }
        return okApps([]);
    });
    const metadata = fakeMetadata({
        'rel/only': {
            full_name: 'rel/only', name: 'only', description: 'Release only repository',
            default_branch: 'main', pushed_at: null
        }
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: metadata
    });
    assertValid(result.catalog);
    assert.deepStrictEqual(result.report.added, [{ repo: 'rel/only', key: 'rel-only', channel: 'releases' }]);
    assert.strictEqual(result.catalog.repositories[1].channel, 'releases');
    assert.strictEqual(result.catalog.repositories[1].updatedAt, undefined);
    const probeChannels = discover.calls
        .filter(call => call.repositories.length === 1 && call.repositories[0].repo === 'rel/only')
        .map(call => call.repositories[0].channel);
    assert.deepStrictEqual(probeChannels, ['branch:main', 'releases']);
});

test('missing GitHub metadata is reported and does not block other repositories', async () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, [
        'https://github.com/missing/repo',
        'https://github.com/good/repo'
    ].join('\n') + '\n');
    const discover = fakeDiscover(() => okApps([]));
    const metadata = fakeMetadata({
        'missing/repo': { ok: false, code: 'not_found', status: 404 },
        'good/repo': { full_name: 'good/repo', name: 'repo', description: 'Good repository', default_branch: 'main' }
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: metadata
    });
    assertValid(result.catalog);
    assert.deepStrictEqual(result.report.added.map(item => item.repo), ['good/repo']);
    assert.deepStrictEqual(result.report.unavailable, [
        { repo: 'missing/repo', stage: 'metadata', code: 'not_found', error: undefined }
    ]);
    assert.strictEqual(result.catalog.repositories.length, 2);
    assert.ok(result.summary.includes('missing/repo'));
    assert.ok(result.summary.includes('not_found'));
});

test('a repository with no working discovery channel is reported and not added', async () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, 'https://github.com/broken/repo\n');
    const discover = fakeDiscover(repo => {
        if (repo.repo === 'broken/repo') return failed('manifest_unavailable');
        return okApps([]);
    });
    const metadata = fakeMetadata({
        'broken/repo': { full_name: 'broken/repo', name: 'repo', description: 'Broken', default_branch: 'main' }
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: metadata
    });
    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.written, false);
    assert.deepStrictEqual(result.report.added, []);
    assert.deepStrictEqual(result.report.unavailable, [
        { repo: 'broken/repo', stage: 'discovery', code: 'manifest_unavailable' }
    ]);
    assert.strictEqual(result.catalog.repositories.length, 1);
});

test('a repository missing from repositories.txt stays in the catalog', async () => {
    const appA = applicationEntry('app-a', 'a-one');
    const appB = applicationEntry('app-b', 'b-two');
    const catalog = catalogWith([
        repositoryEntry('a-one', 'a/one'),
        repositoryEntry('b-two', 'b/two')
    ], [appA, appB]);
    const files = tempFiles(catalog, 'https://github.com/a/one\n');
    const discover = fakeDiscover(repo => {
        if (repo.key === 'a-one') return okApps([{ key: 'app-a', packageId: 'app_a', title: 'Title app-a', description: 'Description app-a' }]);
        return okApps([{ key: 'app-b', packageId: 'app_b', title: 'Title app-b', description: 'Description app-b' }]);
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: fakeMetadata({})
    });
    assert.strictEqual(result.changed, false);
    assert.deepStrictEqual(result.catalog.repositories.map(repo => repo.key), ['a-one', 'b-two']);
    assert.deepStrictEqual(result.catalog.applications.map(app => app.key), ['app-a', 'app-b']);
    assert.strictEqual(result.report.added.length, 0);
    assert.strictEqual(result.report.unavailable.length, 0);
});

test('failed discovery preserves the previous applications of that repository', async () => {
    const appA = applicationEntry('app-a', 'a-one', '1.0.0');
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], [appA]);
    const files = tempFiles(catalog, 'https://github.com/a/one\n');
    const discover = fakeDiscover(() => failed('manifest_unavailable', 'HTTP 503'));
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: fakeMetadata({})
    });
    assert.strictEqual(result.changed, false);
    assert.strictEqual(result.written, false);
    assert.deepStrictEqual(result.catalog.applications, [appA]);
    assert.deepStrictEqual(result.report.discoveryFailed, [{
        key: 'a-one', repo: 'a/one', code: 'manifest_unavailable', error: 'HTTP 503'
    }]);
    assert.ok(result.summary.includes('manifest_unavailable'));
});

test('invalid list lines and duplicate URLs are reported while valid entries are still processed', async () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, [
        'https://github.com/a/one',
        'https://github.com/A/ONE/',
        'not-a-url',
        'https://github.com/new/good',
        'https://example.com/a/one'
    ].join('\n') + '\n');
    const discover = fakeDiscover(() => okApps([]));
    const metadata = fakeMetadata({
        'new/good': { full_name: 'new/good', name: 'good', description: 'Good', default_branch: 'main' }
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: metadata
    });
    assertValid(result.catalog);
    assert.deepStrictEqual(result.report.added.map(item => item.repo), ['new/good']);
    assert.deepStrictEqual(result.report.invalidLines, [
        { line: 3, text: 'not-a-url', code: 'invalid_url' },
        { line: 5, text: 'https://example.com/a/one', code: 'invalid_url' }
    ]);
    assert.strictEqual(result.report.duplicates.length, 1);
    assert.strictEqual(result.report.duplicates[0].line, 2);
    assert.ok(result.summary.includes('Invalid repositories.txt lines'));
    assert.ok(result.summary.includes('Duplicate URLs ignored'));
});

test('dry run computes the updated catalog without writing files', async () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, 'https://github.com/new/good\n');
    const before = readCatalog(files.catalogFile);
    const discover = fakeDiscover(() => okApps([]));
    const metadata = fakeMetadata({
        'new/good': { full_name: 'new/good', name: 'good', description: 'Good', default_branch: 'main' }
    });
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: metadata,
        dryRun: true
    });
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.written, false);
    assert.strictEqual(readCatalog(files.catalogFile), before);
    assert.strictEqual(result.catalog.repositories.length, 2);
});

test('invalid applications are skipped and duplicate keys become unique', async () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, 'https://github.com/a/one\n');
    const discover = fakeDiscover(() => okApps([
        { key: 'good', packageId: 'good', title: 'Good', description: 'Good app' },
        { key: 'good', packageId: 'good', title: 'Second', description: 'Second app' },
        { key: 'bad key', packageId: 'bad', title: 'Bad', description: 'Bad app' },
        { key: 'badpkg', packageId: 'INVALID PACKAGE', title: 'Bad', description: 'Bad package' },
        { key: 'notitle', packageId: 'notitle', title: '', description: 'No title' }
    ]));
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: fakeMetadata({})
    });
    assertValid(result.catalog);
    assert.deepStrictEqual(result.catalog.applications.map(app => app.key), ['good', 'a-one-good']);
    assert.deepStrictEqual(result.report.ignoredApplications, [{ repositoryKey: 'a-one', count: 3 }]);
});

test('duplicate application keys across repositories get repository-prefixed keys', async () => {
    const catalog = catalogWith([
        repositoryEntry('a-one', 'a/one'),
        repositoryEntry('b-two', 'b/two')
    ], []);
    const files = tempFiles(catalog, 'https://github.com/a/one\nhttps://github.com/b/two\n');
    const discover = fakeDiscover(repo => okApps([{
        key: 'shared',
        packageId: 'shared',
        title: 'Shared ' + repo.key,
        description: 'Shared app'
    }]));
    const result = await monitor.runMonitor({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        discoverRepositories: discover,
        fetchRepositoryMetadata: fakeMetadata({})
    });
    assertValid(result.catalog);
    assert.deepStrictEqual(result.catalog.applications.map(app => app.key), ['shared', 'b-two-shared']);
    assert.deepStrictEqual(result.catalog.applications.map(app => app.repositoryKey), ['a-one', 'b-two']);
});

test('explicit removal deletes the catalog entry, its applications and the list line', () => {
    const appA = applicationEntry('app-a', 'a-one');
    const appB = applicationEntry('app-b', 'b-two');
    const catalog = catalogWith([
        repositoryEntry('a-one', 'a/one'),
        repositoryEntry('b-two', 'b/two')
    ], [appA, appB]);
    const listText = '# header\n\nhttps://github.com/a/one\nhttps://github.com/b/two\n# footer\n';
    const files = tempFiles(catalog, listText);
    const result = monitor.removeRepository({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        remove: 'https://github.com/b/two'
    });
    assert.strictEqual(result.changed, true);
    assert.strictEqual(result.writtenCatalog, true);
    assert.strictEqual(result.writtenList, true);
    const writtenCatalog = JSON.parse(readCatalog(files.catalogFile));
    assertValid(writtenCatalog);
    assert.deepStrictEqual(writtenCatalog.repositories.map(repo => repo.key), ['a-one']);
    assert.deepStrictEqual(writtenCatalog.applications.map(app => app.key), ['app-a']);
    assert.strictEqual(readCatalog(files.listFile), '# header\n\nhttps://github.com/a/one\n# footer\n');
    assert.strictEqual(result.report.removedRepositories, 1);
    assert.strictEqual(result.report.removedApplications, 1);
    assert.strictEqual(result.report.removedListLines, 1);
    assert.ok(result.summary.includes('b/two'));
});

test('explicit removal accepts owner/repository and is a safe no-op when unknown', () => {
    const catalog = catalogWith([repositoryEntry('a-one', 'a/one')], []);
    const files = tempFiles(catalog, 'https://github.com/a/one\nhttps://github.com/list/only\n');
    const before = readCatalog(files.catalogFile);
    const result = monitor.removeRepository({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        remove: 'list/only'
    });
    assert.strictEqual(result.report.removedRepositories, 0);
    assert.strictEqual(result.report.removedApplications, 0);
    assert.strictEqual(result.report.removedListLines, 1);
    assert.strictEqual(readCatalog(files.catalogFile), before);
    assert.strictEqual(readCatalog(files.listFile), 'https://github.com/a/one\n');
    assert.throws(() => monitor.removeRepository({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        remove: 'not a repository!'
    }), /invalid repository reference/);
    const dry = monitor.removeRepository({
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        remove: 'a/one',
        dryRun: true
    });
    assert.strictEqual(dry.changed, true);
    assert.strictEqual(dry.writtenCatalog, false);
    assert.strictEqual(dry.writtenList, false);
    assert.strictEqual(JSON.parse(readCatalog(files.catalogFile)).repositories.length, 1);
});

test('CLI argument parsing accepts monitor and removal options', () => {
    assert.deepStrictEqual(monitor.parseCliArgs(['--remove', 'owner/repo', '--dry-run', '--summary=/tmp/summary.md']), {
        dryRun: true,
        remove: 'owner/repo',
        summary: '/tmp/summary.md'
    });
    assert.deepStrictEqual(monitor.parseCliArgs(['--catalog', 'catalog.json', '--list', 'repositories.txt']), {
        dryRun: false,
        catalog: 'catalog.json',
        list: 'repositories.txt'
    });
    assert.throws(() => monitor.parseCliArgs(['--unknown']), /unknown argument/);
    assert.throws(() => monitor.parseCliArgs(['--remove']), /missing value/);
    assert.throws(() => monitor.parseCliArgs(['--dry-run=yes']), /unknown option/);
});

(async () => {
    for (const item of tests) {
        try {
            await item.fn();
            console.log('ok - ' + item.name);
        } catch (error) {
            console.error('FAIL - ' + item.name);
            throw error;
        }
    }
    console.log('all repo monitor tests passed');
})().catch(error => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
}).then(() => {
    tempDirs.forEach(dir => {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignored */ }
    });
});
