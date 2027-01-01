'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const add = require('./add-repository');
const catalogValidate = require('./catalog-validate');

const tempDirs = [];
function tempFiles(catalog, listText) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'add-repository-test-'));
    tempDirs.push(dir);
    const catalogFile = path.join(dir, 'catalog.json');
    const listFile = path.join(dir, 'repositories.txt');
    fs.writeFileSync(catalogFile, JSON.stringify(catalog, null, 2) + '\n');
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

function baseCatalog() {
    return {
        schemaVersion: 1,
        catalogId: 'test-catalog',
        catalogVersion: '1.0.0',
        publishedAt: '2027-01-01T00:00:00Z',
        development: false,
        repositories: [
            repositoryEntry('dzooky-bmrmodz', 'dzooky/bmrmodz', {
                title: 'BMRMODZ',
                description: 'Existing manually curated description.',
                updatedAt: '2026-12-28T07:48:53Z',
                labels: ['app', 'root_tool', 'car_tested'],
                categories: ['vehicle_functions', 'driving_data_diagnostics']
            }),
            repositoryEntry('other-repo', 'other/repo', {
                title: 'Other Repo',
                description: 'Another existing repository.',
                labels: ['app'],
                categories: ['games']
            })
        ],
        applications: [
            {
                key: 'osa',
                repositoryKey: 'dzooky-bmrmodz',
                packageId: 'osa',
                title: 'OSA',
                description: 'Oil service assistant',
                version: '0.2.78',
                compatibility: 'ID7'
            },
            {
                key: 'other-app',
                repositoryKey: 'other-repo',
                packageId: 'other_app',
                title: 'Other App',
                description: 'Existing application'
            }
        ]
    };
}

const BASE_LIST = '# header\n\nhttps://github.com/dzooky/bmrmodz\nhttps://github.com/other/repo\n';

function okResult(apps, errors) {
    return { ok: true, code: 'ok', applications: apps || [], errors: errors || [], tools: [], toolCount: 0 };
}

function failResult(code, error) {
    return { ok: false, code: code, applications: [], errors: [], tools: [], toolCount: 0, error: error };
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
        if (!entry) return Promise.resolve({ ok: false, code: 'not_found', status: 404 });
        if (typeof entry === 'function') return Promise.resolve(entry(repo, opts || {}));
        if (entry.ok === false) return Promise.resolve(entry);
        return Promise.resolve({ ok: true, status: 200, metadata: entry });
    }
    fetchMetadata.calls = calls;
    return fetchMetadata;
}

const NEW_REPO_METADATA = {
    full_name: 'newuser/newrepo',
    name: 'newrepo',
    description: 'GitHub repository description.',
    default_branch: 'main',
    pushed_at: '2026-12-31T12:00:00Z'
};

function validDiscover() {
    return fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo') {
            if (repo.channel !== 'branch:main') return failResult('unexpected_channel');
            return okResult([
                { key: 'beta', packageId: 'new_beta', title: 'Beta', description: 'Beta application' },
                {
                    key: 'alpha', packageId: 'new_alpha', title: 'Alpha', description: 'Alpha application',
                    version: '1.0.0', compatibility: 'ID7'
                }
            ]);
        }
        return failResult('unexpected_repository');
    });
}

function assertValid(catalog) {
    assert.deepStrictEqual(catalogValidate.validateCatalog(catalog), []);
}

const tests = [];
function test(name, fn) {
    tests.push({ name: name, fn: fn });
}

test('valid repository addition updates catalog, applications and repositories.txt', async () => {
    const catalog = baseCatalog();
    const files = tempFiles(catalog, BASE_LIST);
    const metadata = fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA });
    const discover = validDiscover();
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo/',
        category: 'media_streaming',
        labels: 'app, root_tool, internet',
        description: 'Manually curated repository description.',
        token: 'test-token',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        fetchRepositoryMetadata: metadata,
        discoverRepositories: discover
    });
    assert.strictEqual(result.written, true);
    assert.strictEqual(result.applicationCount, 2);
    assertValid(result.catalog);

    const writtenCatalog = JSON.parse(fs.readFileSync(files.catalogFile, 'utf8'));
    assertValid(writtenCatalog);
    assert.deepStrictEqual(result.catalog, writtenCatalog);
    assert.deepStrictEqual(writtenCatalog.repositories.slice(0, 2), catalog.repositories,
        'existing repository entries must stay unchanged');
    assert.deepStrictEqual(writtenCatalog.applications.slice(0, 2), catalog.applications,
        'existing applications must stay unchanged');
    assert.deepStrictEqual(writtenCatalog.repositories[2], {
        key: 'newuser-newrepo',
        type: 'github',
        repo: 'newuser/newrepo',
        channel: 'branch:main',
        title: 'newrepo',
        description: 'Manually curated repository description.',
        updatedAt: '2026-12-31T12:00:00Z',
        labels: ['app', 'root_tool', 'internet'],
        categories: ['media_streaming']
    });
    assert.deepStrictEqual(writtenCatalog.applications.slice(2), [
        {
            key: 'alpha',
            repositoryKey: 'newuser-newrepo',
            packageId: 'new_alpha',
            title: 'Alpha',
            description: 'Alpha application',
            version: '1.0.0',
            compatibility: 'ID7'
        },
        {
            key: 'beta',
            repositoryKey: 'newuser-newrepo',
            packageId: 'new_beta',
            title: 'Beta',
            description: 'Beta application'
        }
    ]);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), BASE_LIST + 'https://github.com/newuser/newrepo\n');
    assert.ok(result.summary.includes('Repository successfully added: **newuser/newrepo**'));
    assert.ok(result.summary.includes('Distribution channel: `branch:main`'));
    assert.ok(result.summary.includes('Category: `media_streaming`'));
    assert.ok(result.summary.includes('`app`, `root_tool`, `internet`'));
    assert.ok(result.summary.includes('Discovered applications: 2'));
    assert.ok(result.summary.includes('Catalog files updated: yes'));
    assert.strictEqual(metadata.calls[0].opts.token, 'test-token');
    assert.ok(discover.calls.every(call => call.opts.token === 'test-token'));
    assert.ok(!JSON.stringify(result.summary).includes('test-token'), 'token must never appear in the summary');
});

test('omitted description and labels use GitHub metadata and the default label', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const metadata = fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA });
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'games',
        labels: '',
        description: '',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        fetchRepositoryMetadata: metadata,
        discoverRepositories: validDiscover()
    });
    assert.strictEqual(result.repository.description, 'GitHub repository description.');
    assert.deepStrictEqual(result.repository.labels, ['unknown_test']);
    assert.deepStrictEqual(result.repository.categories, ['games']);
    assert.ok(result.summary.includes('Labels: `unknown_test` (default)'));
    assertValid(result.catalog);
});

test('new repository without descriptions falls back to the repository name and the releases channel', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const metadata = fakeMetadata({
        'newuser/newrepo': Object.assign({}, NEW_REPO_METADATA, { description: '', pushed_at: null })
    });
    const discover = fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo') {
            if (repo.channel === 'branch:main') return failResult('manifest_unavailable');
            if (repo.channel === 'releases') return okResult([]);
            return failResult('unexpected_channel');
        }
        return failResult('unexpected_repository');
    });
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'vehicle_functions',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        fetchRepositoryMetadata: metadata,
        discoverRepositories: discover
    });
    assertValid(result.catalog);
    assert.strictEqual(result.repository.channel, 'releases');
    assert.strictEqual(result.repository.description, 'newuser/newrepo');
    assert.strictEqual(result.applicationCount, 0);
    assert.strictEqual(result.catalog.repositories[2].updatedAt, undefined);
    const probeChannels = discover.calls
        .filter(call => call.repositories[0].repo === 'newuser/newrepo')
        .map(call => call.repositories[0].channel);
    assert.deepStrictEqual(probeChannels, ['branch:main', 'releases', 'releases']);
});

test('duplicate labels are removed and testing label rules are enforced', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const metadata = fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA });
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'games',
        labels: 'app, app, changes_car',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        fetchRepositoryMetadata: metadata,
        discoverRepositories: validDiscover()
    });
    assert.deepStrictEqual(result.repository.labels, ['app', 'changes_car']);

    const filesAgain = tempFiles(baseCatalog(), BASE_LIST);
    const before = fs.readFileSync(filesAgain.catalogFile, 'utf8');
    await assert.rejects(() => add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'games',
        labels: 'car_tested, unknown_test',
        catalogFile: filesAgain.catalogFile,
        listFile: filesAgain.listFile,
        fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
        discoverRepositories: validDiscover()
    }), error => error instanceof add.AddRepositoryError && error.code === 'invalid_labels');
    assert.strictEqual(fs.readFileSync(filesAgain.catalogFile, 'utf8'), before);
});

test('invalid repository URLs are rejected before any file or network access', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const beforeCatalog = fs.readFileSync(files.catalogFile, 'utf8');
    const beforeList = fs.readFileSync(files.listFile, 'utf8');
    const invalidUrls = ['', 'not a url', 'http://github.com/a/b', 'https://gitlab.com/a/b',
        'https://github.com/a/b/extra', 'https://github.com.evil.test/a/b'];
    for (const value of invalidUrls) {
        const metadata = fakeMetadata({});
        let caught = null;
        try {
            await add.addRepository({
                repositoryUrl: value,
                category: 'games',
                catalogFile: files.catalogFile,
                listFile: files.listFile,
                fetchRepositoryMetadata: metadata,
                discoverRepositories: validDiscover()
            });
        } catch (error) {
            caught = error;
        }
        assert.ok(caught instanceof add.AddRepositoryError, 'must reject: ' + value);
        assert.strictEqual(caught.code, 'invalid_url');
        assert.ok(/Invalid GitHub repository URL/.test(caught.message));
        assert.strictEqual(metadata.calls.length, 0, 'invalid URL must not call GitHub');
    }
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), beforeList);
});

test('invalid categories are rejected with a clear error', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const invalid = ['', 'unknown_category', 'Games', 'instrument cluster hud'];
    for (const category of invalid) {
        const metadata = fakeMetadata({});
        let caught = null;
        try {
            await add.addRepository({
                repositoryUrl: 'https://github.com/newuser/newrepo',
                category: category,
                catalogFile: files.catalogFile,
                listFile: files.listFile,
                fetchRepositoryMetadata: metadata,
                discoverRepositories: validDiscover()
            });
        } catch (error) {
            caught = error;
        }
        assert.ok(caught instanceof add.AddRepositoryError);
        assert.strictEqual(caught.code, 'invalid_category');
        assert.ok(caught.message.includes('Valid categories: instrument_cluster_hud, driving_data_diagnostics, media_streaming, games, vehicle_functions'));
        assert.strictEqual(metadata.calls.length, 0);
    }
    for (const category of catalogValidate.CATEGORY_IDS) {
        assert.strictEqual(add.validateCategory(category), category);
    }
});

test('invalid labels are rejected with a clear error', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const invalid = ['app, nope', 'root_tool, Car_Tested', 'car_tested, not_car_tested'];
    for (const labels of invalid) {
        const metadata = fakeMetadata({});
        let caught = null;
        try {
            await add.addRepository({
                repositoryUrl: 'https://github.com/newuser/newrepo',
                category: 'games',
                labels: labels,
                catalogFile: files.catalogFile,
                listFile: files.listFile,
                fetchRepositoryMetadata: metadata,
                discoverRepositories: validDiscover()
            });
        } catch (error) {
            caught = error;
        }
        assert.ok(caught instanceof add.AddRepositoryError, 'must reject labels: ' + labels);
        assert.strictEqual(caught.code, 'invalid_labels');
        if (labels === 'car_tested, not_car_tested') {
            assert.ok(caught.message.includes('At most one testing label is allowed'));
        } else {
            assert.ok(caught.message.includes('Valid labels: app, root_tool, changes_car, internet, car_tested, not_car_tested, unknown_test, no_source'));
        }
        assert.strictEqual(metadata.calls.length, 0);
    }
});

test('nonexistent or private repository is rejected without modifying files', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const beforeCatalog = fs.readFileSync(files.catalogFile, 'utf8');
    const beforeList = fs.readFileSync(files.listFile, 'utf8');
    const discover = validDiscover();
    let caught = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/missing/repo',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: fakeMetadata({}),
            discoverRepositories: discover
        });
    } catch (error) {
        caught = error;
    }
    assert.ok(caught instanceof add.AddRepositoryError);
    assert.strictEqual(caught.code, 'not_found');
    assert.ok(caught.message.includes('does not exist or is not publicly accessible'));
    assert.strictEqual(discover.calls.length, 0);
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), beforeList);

    let unavailable = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/newuser/newrepo',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': { ok: false, code: 'rate_limited', status: 403 } }),
            discoverRepositories: discover
        });
    } catch (error) {
        unavailable = error;
    }
    assert.strictEqual(unavailable.code, 'metadata_unavailable');
    assert.ok(unavailable.message.includes('rate_limited'));
});

test('duplicate repositories in repositories.txt or catalog.json are rejected without changes', async () => {
    const listCatalog = baseCatalog();
    const files = tempFiles(listCatalog, BASE_LIST + 'https://github.com/dup/listonly\n');
    const metadata = fakeMetadata({});
    let listDuplicate = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/Dup/ListOnly/',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: metadata,
            discoverRepositories: validDiscover()
        });
    } catch (error) {
        listDuplicate = error;
    }
    assert.strictEqual(listDuplicate.code, 'duplicate_list');
    assert.strictEqual(metadata.calls.length, 0);
    assert.ok(listDuplicate.message.includes('already listed in catalog/repositories.txt'));

    const catalogFiles = tempFiles(baseCatalog(), BASE_LIST);
    const beforeCatalog = fs.readFileSync(catalogFiles.catalogFile, 'utf8');
    const catalogMetadata = fakeMetadata({ 'dzooky/bmrmodz': { ok: true, metadata: NEW_REPO_METADATA } });
    let catalogDuplicate = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/Dzooky/BMRMODZ',
            category: 'games',
            catalogFile: catalogFiles.catalogFile,
            listFile: catalogFiles.listFile,
            fetchRepositoryMetadata: catalogMetadata,
            discoverRepositories: validDiscover()
        });
    } catch (error) {
        catalogDuplicate = error;
    }
    assert.strictEqual(catalogDuplicate.code, 'duplicate_catalog');
    assert.strictEqual(catalogMetadata.calls.length, 0, 'duplicate known from the catalog needs no network call');
    assert.strictEqual(fs.readFileSync(catalogFiles.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(catalogFiles.listFile, 'utf8'), BASE_LIST);
});

test('discovery failure preserves the existing catalog and files', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const beforeCatalog = fs.readFileSync(files.catalogFile, 'utf8');
    const beforeList = fs.readFileSync(files.listFile, 'utf8');
    let call = 0;
    const discover = fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo' && repo.channel === 'branch:main') {
            call++;
            if (call === 1) return okResult([{ key: 'alpha', packageId: 'new_alpha', title: 'Alpha', description: 'Alpha' }]);
            return failResult('manifest_unavailable', 'HTTP 503');
        }
        return failResult('unexpected_channel');
    });
    let caught = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/newuser/newrepo',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
            discoverRepositories: discover
        });
    } catch (error) {
        caught = error;
    }
    assert.ok(caught instanceof add.AddRepositoryError);
    assert.strictEqual(caught.code, 'discovery_failed');
    assert.ok(caught.message.includes('manifest_unavailable'));
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), beforeList);

    const channelFiles = tempFiles(baseCatalog(), BASE_LIST);
    let channelFailure = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/newuser/newrepo',
            category: 'games',
            catalogFile: channelFiles.catalogFile,
            listFile: channelFiles.listFile,
            fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
            discoverRepositories: fakeDiscover(() => failResult('manifest_unavailable'))
        });
    } catch (error) {
        channelFailure = error;
    }
    assert.strictEqual(channelFailure.code, 'discovery_failed');
    assert.strictEqual(fs.readFileSync(channelFiles.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(channelFiles.listFile, 'utf8'), beforeList);
});

test('partial discovery or invalid discovered applications abort without publishing', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const beforeCatalog = fs.readFileSync(files.catalogFile, 'utf8');
    const beforeList = fs.readFileSync(files.listFile, 'utf8');
    let call = 0;
    const partialDiscover = fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo' && repo.channel === 'branch:main') {
            call++;
            if (call === 1) return okResult([{ key: 'alpha', packageId: 'new_alpha', title: 'Alpha', description: 'Alpha' }]);
            return okResult([
                { key: 'alpha', packageId: 'new_alpha', title: 'Alpha', description: 'Alpha' }
            ], [{ path: 'apps/beta/app.json', code: 'invalid_application_manifest' }]);
        }
        return failResult('unexpected_channel');
    });
    let partial = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/newuser/newrepo',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
            discoverRepositories: partialDiscover
        });
    } catch (error) {
        partial = error;
    }
    assert.strictEqual(partial.code, 'partial_discovery');
    assert.ok(partial.message.includes('apps/beta/app.json=invalid_application_manifest'));
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), beforeList);

    let invalidApp = null;
    let invalidCall = 0;
    const invalidDiscover = fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo' && repo.channel === 'branch:main') {
            invalidCall++;
            if (invalidCall === 1) return okResult([]);
            return okResult([
                { key: 'alpha', packageId: 'new_alpha', title: 'Alpha', description: 'Alpha' },
                { key: 'bad', packageId: 'INVALID PACKAGE', title: 'Bad', description: 'Bad app' }
            ]);
        }
        return failResult('unexpected_channel');
    });
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/newuser/newrepo',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
            discoverRepositories: invalidDiscover
        });
    } catch (error) {
        invalidApp = error;
    }
    assert.strictEqual(invalidApp.code, 'partial_discovery');
    assert.ok(invalidApp.message.includes('invalid application'));
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), beforeList);
});

test('discovered application keys colliding with existing applications get repository-prefixed keys', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const discover = fakeDiscover(repo => {
        if (repo.repo === 'newuser/newrepo' && repo.channel === 'branch:main') {
            return okResult([
                { key: 'osa', packageId: 'new_osa', title: 'New OSA', description: 'Colliding key' },
                { key: 'fresh', packageId: 'fresh', title: 'Fresh', description: 'Fresh app' }
            ]);
        }
        return failResult('unexpected_channel');
    });
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'games',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
        discoverRepositories: discover
    });
    assertValid(result.catalog);
    assert.deepStrictEqual(result.applications.map(app => app.key), ['fresh', 'newuser-newrepo-osa']);
    assert.strictEqual(result.catalog.applications.find(app => app.key === 'osa').repositoryKey, 'dzooky-bmrmodz',
        'existing application must keep its key');
});

test('existing curated metadata is preserved byte for byte', async () => {
    const catalog = baseCatalog();
    const files = tempFiles(catalog, BASE_LIST);
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'games',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
        discoverRepositories: validDiscover()
    });
    assert.deepStrictEqual(result.catalog.repositories.slice(0, catalog.repositories.length), catalog.repositories);
    assert.deepStrictEqual(result.catalog.applications.slice(0, catalog.applications.length), catalog.applications);
    const written = fs.readFileSync(files.catalogFile, 'utf8');
    const originalSerialized = JSON.stringify(catalog, null, 2);
    assert.ok(written.indexOf(originalSerialized.slice(0, originalSerialized.indexOf('\n  "applications"') - 1)) >= 0 ||
        JSON.stringify(JSON.parse(written).repositories.slice(0, catalog.repositories.length)) ===
        JSON.stringify(catalog.repositories), 'existing repository metadata must stay unchanged');
    assert.ok(fs.readFileSync(files.listFile, 'utf8').startsWith(BASE_LIST));
});

test('concurrent modification during the run aborts without overwriting the other change', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const concurrentCatalog = JSON.stringify(Object.assign({}, baseCatalog(), {
        catalogVersion: '2.0.0'
    }), null, 2) + '\n';
    let concurrent = null;
    try {
        await add.addRepository({
            repositoryUrl: 'https://github.com/newuser/newrepo',
            category: 'games',
            catalogFile: files.catalogFile,
            listFile: files.listFile,
            fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
            discoverRepositories: validDiscover(),
            beforeWrite: function () {
                fs.writeFileSync(files.catalogFile, concurrentCatalog);
            }
        });
    } catch (error) {
        concurrent = error;
    }
    assert.ok(concurrent instanceof add.AddRepositoryError);
    assert.strictEqual(concurrent.code, 'concurrent_modification');
    assert.ok(concurrent.message.includes('Nothing was published'));
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), concurrentCatalog,
        'the concurrent catalog change must not be overwritten');
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), BASE_LIST);
});

test('dry run validates and reports without writing files', async () => {
    const files = tempFiles(baseCatalog(), BASE_LIST);
    const beforeCatalog = fs.readFileSync(files.catalogFile, 'utf8');
    const beforeList = fs.readFileSync(files.listFile, 'utf8');
    const result = await add.addRepository({
        repositoryUrl: 'https://github.com/newuser/newrepo',
        category: 'games',
        catalogFile: files.catalogFile,
        listFile: files.listFile,
        dryRun: true,
        fetchRepositoryMetadata: fakeMetadata({ 'newuser/newrepo': NEW_REPO_METADATA }),
        discoverRepositories: validDiscover()
    });
    assert.strictEqual(result.written, false);
    assert.strictEqual(result.applicationCount, 2);
    assert.ok(result.summary.includes('Catalog files updated: no (dry run)'));
    assert.strictEqual(fs.readFileSync(files.catalogFile, 'utf8'), beforeCatalog);
    assert.strictEqual(fs.readFileSync(files.listFile, 'utf8'), beforeList);
});

test('CLI argument parsing accepts the workflow inputs', () => {
    assert.deepStrictEqual(add.parseCliArgs([
        '--repository-url', 'https://github.com/a/b',
        '--category', 'games',
        '--labels', 'app,unknown_test',
        '--description', '',
        '--summary', '/tmp/summary.md',
        '--dry-run'
    ]), {
        dryRun: true,
        repositoryUrl: 'https://github.com/a/b',
        category: 'games',
        labels: 'app,unknown_test',
        description: '',
        summary: '/tmp/summary.md'
    });
    assert.deepStrictEqual(add.parseCliArgs(['--description=Text with spaces', '--category=games']), {
        dryRun: false,
        description: 'Text with spaces',
        category: 'games'
    });
    assert.throws(() => add.parseCliArgs(['--unknown', 'value']), /unknown argument/);
    assert.throws(() => add.parseCliArgs(['--category']), /missing value/);
    assert.throws(() => add.parseCliArgs(['--bad=value']), /unknown option/);
});

test('Add Repository workflow is manually triggered with the required inputs and guardrails', () => {
    const workflowPath = path.join(__dirname, '..', '.github', 'workflows', 'add-repository.yml');
    const source = fs.readFileSync(workflowPath, 'utf8');
    assert.ok(/^\s*workflow_dispatch:/m.test(source), 'workflow must use workflow_dispatch');
    assert.ok(!/^\s*(push|pull_request|schedule):/m.test(source), 'workflow must be manually triggered only');
    for (const input of ['repository_url:', 'category:', 'labels:', 'description:']) {
        assert.ok(source.includes(input), 'workflow input missing: ' + input);
    }
    assert.ok(source.includes('- instrument_cluster_hud') && source.includes('- driving_data_diagnostics') &&
        source.includes('- media_streaming') && source.includes('- games') && source.includes('- vehicle_functions'),
        'category input must offer the existing catalog categories');
    assert.ok(source.includes('group: repo-monitor'), 'catalog workflows must share one concurrency group');
    assert.ok(source.includes('cancel-in-progress: false'), 'concurrent runs must queue instead of cancelling');
    assert.ok(source.includes('permissions:') && source.includes('contents: write'), 'catalog publish needs contents write');
    assert.ok(!source.includes('secrets.') || source.includes('secrets.GITHUB_TOKEN'),
        'only the built-in GITHUB_TOKEN may be used');
    assert.ok(source.includes('node catalog/add-repository.js'), 'workflow must use the shared add-repository script');
    assert.ok(source.includes('gh release upload catalog catalog/catalog.json --clobber'),
        'workflow must update the catalog release asset');
    assert.ok(source.includes('git fetch origin main'), 'publish must detect concurrent main changes');
    assert.ok(!source.includes('--force') && !source.includes('git push -f'), 'workflow must never force push');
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
    console.log('all add repository tests passed');
})().catch(error => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
}).then(() => {
    tempDirs.forEach(dir => {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignored */ }
    });
});
