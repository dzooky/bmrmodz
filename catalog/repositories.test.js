'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const repositories = require('./repositories');
const catalogValidate = require('./catalog-validate');

function test(name, fn) {
    try {
        fn();
        console.log('ok - ' + name);
    } catch (error) {
        console.error('FAIL - ' + name);
        throw error;
    }
}

test('parseRepositoryUrl accepts GitHub repository URLs', () => {
    assert.deepStrictEqual(repositories.parseRepositoryUrl('https://github.com/dzooky/bmrmodz'), {
        ok: true,
        repo: 'dzooky/bmrmodz',
        url: 'https://github.com/dzooky/bmrmodz'
    });
    assert.strictEqual(repositories.parseRepositoryUrl('  https://github.com/dzooky/bmrmodz/  ').repo, 'dzooky/bmrmodz');
    assert.strictEqual(repositories.parseRepositoryUrl('https://github.com/dzooky/bmrmodz.git').repo, 'dzooky/bmrmodz');
    assert.strictEqual(repositories.parseRepositoryUrl('HTTPS://GitHub.com/dzooky/bmrmodz').repo, 'dzooky/bmrmodz');
    assert.strictEqual(repositories.parseRepositoryUrl('https://github.com/PenguinDukeYDAuto/idrive7-EVAHUD').repo,
        'PenguinDukeYDAuto/idrive7-EVAHUD');
});

test('parseRepositoryUrl rejects non-GitHub or malformed URLs', () => {
    const invalid = [
        '',
        'dzooky/bmrmodz',
        'http://github.com/dzooky/bmrmodz',
        'https://gitlab.com/dzooky/bmrmodz',
        'https://github.com.evil.example/dzooky/bmrmodz',
        'https://github.com/dzooky/bmrmodz/extra',
        'https://github.com/dzooky/bmrmodz?tab=readme',
        'https://github.com/dzooky/bmrmodz#readme',
        'https://user@github.com/dzooky/bmrmodz',
        'https://github.com:443/dzooky/bmrmodz',
        'https://github.com/dzooky',
        'https://github.com//bmrmodz',
        'git@github.com:dzooky/bmrmodz.git',
        'https://github.com/dzooky/bmrmodz bmrmodz',
        'https://github.com/-bad/repo',
        null,
        42
    ];
    invalid.forEach(value => {
        const parsed = repositories.parseRepositoryUrl(value);
        assert.strictEqual(parsed.ok, false, 'must reject: ' + String(value));
        assert.strictEqual(parsed.code, 'invalid_url');
    });
});

test('parseRepositoryList ignores blanks and comments, deduplicates and reports invalid lines', () => {
    const text = [
        '# comment line',
        '',
        '   # indented comment',
        'https://github.com/dzooky/bmrmodz',
        'https://github.com/Dzooky/BMRMODZ/',
        'https://github.com/robertnisipeanu/idrive-apps',
        'not a url',
        'https://gitlab.com/foo/bar',
        '   ',
        'https://github.com/PenguinDukeYDAuto/idrive7-EVAHUD'
    ].join('\r\n');
    const parsed = repositories.parseRepositoryList(text);
    assert.deepStrictEqual(parsed.entries.map(entry => entry.repo), [
        'dzooky/bmrmodz',
        'robertnisipeanu/idrive-apps',
        'PenguinDukeYDAuto/idrive7-EVAHUD'
    ]);
    assert.deepStrictEqual(parsed.entries.map(entry => entry.line), [4, 6, 10]);
    assert.strictEqual(parsed.duplicates.length, 1);
    assert.strictEqual(parsed.duplicates[0].line, 5);
    assert.strictEqual(parsed.duplicates[0].firstLine, 4);
    assert.strictEqual(parsed.duplicates[0].repo, 'Dzooky/BMRMODZ');
    assert.deepStrictEqual(parsed.invalid, [
        { line: 7, text: 'not a url', code: 'invalid_url' },
        { line: 8, text: 'https://gitlab.com/foo/bar', code: 'invalid_url' }
    ]);
});

test('parseRepositoryList handles non-string input', () => {
    assert.deepStrictEqual(repositories.parseRepositoryList(null), { entries: [], invalid: [], duplicates: [] });
    assert.deepStrictEqual(repositories.parseRepositoryList(''), { entries: [], invalid: [], duplicates: [] });
});

test('parseRepositoryReference accepts URLs and owner/repository references', () => {
    assert.strictEqual(repositories.parseRepositoryReference('https://github.com/dzooky/bmrmodz'), 'dzooky/bmrmodz');
    assert.strictEqual(repositories.parseRepositoryReference('dzooky/bmrmodz'), 'dzooky/bmrmodz');
    assert.strictEqual(repositories.parseRepositoryReference('  owner-1/repo.js  '), 'owner-1/repo.js');
    assert.strictEqual(repositories.parseRepositoryReference('https://gitlab.com/a/b'), null);
    assert.strictEqual(repositories.parseRepositoryReference('https://github.com/a/b/extra'), null);
    assert.strictEqual(repositories.parseRepositoryReference(''), null);
    assert.strictEqual(repositories.parseRepositoryReference(null), null);
});

test('makeRepositoryKey derives unique lower-case catalog keys', () => {
    assert.strictEqual(repositories.makeRepositoryKey('dzooky/bmrmodz', []), 'dzooky-bmrmodz');
    assert.strictEqual(repositories.makeRepositoryKey('PenguinDukeYDAuto/idrive7-EVAHUD', []), 'penguindukeydauto-idrive7-evahud');
    assert.strictEqual(repositories.makeRepositoryKey('owner/repo.name', []), 'owner-repo-name');
    assert.strictEqual(repositories.makeRepositoryKey('owner/repo', ['owner-repo']), 'owner-repo-2');
    assert.strictEqual(repositories.makeRepositoryKey('owner/repo', ['owner-repo', 'owner-repo-2']), 'owner-repo-3');
    const long = repositories.makeRepositoryKey('a'.repeat(39) + '/' + 'b'.repeat(100), []);
    assert.ok(long.length <= 64, 'key must fit the 64-character limit');
    assert.ok(/^[a-z0-9][a-z0-9-]{0,63}$/.test(long));
    const collision = repositories.makeRepositoryKey('a'.repeat(39) + '/' + 'b'.repeat(100), [long]);
    assert.ok(collision.length <= 64 && collision !== long && /^[a-z0-9][a-z0-9-]{0,63}$/.test(collision));
});

test('buildRepositoryEntry uses the catalog schema defaults', () => {
    const usedKeys = new Set(['existing-key']);
    const entry = repositories.buildRepositoryEntry({
        repo: 'newuser/newrepo',
        metadata: {
            name: 'newrepo',
            description: '  Repository description  ',
            pushed_at: '2026-12-30T10:00:00Z'
        },
        channel: 'branch:main',
        usedKeys: usedKeys
    });
    assert.deepStrictEqual(entry, {
        key: 'newuser-newrepo',
        type: 'github',
        repo: 'newuser/newrepo',
        channel: 'branch:main',
        title: 'newrepo',
        description: 'Repository description',
        updatedAt: '2026-12-30T10:00:00Z',
        labels: ['unknown_test'],
        categories: ['vehicle_functions']
    });
    assert.ok(!usedKeys.has('newuser-newrepo'), 'helpers must not mutate the used key set');

    const fallback = repositories.buildRepositoryEntry({
        repo: 'owner/repo',
        metadata: { name: '', description: '', pushed_at: 'not-a-date' },
        channel: 'releases',
        usedKeys: usedKeys
    });
    assert.strictEqual(fallback.title, 'repo');
    assert.strictEqual(fallback.description, 'owner/repo');
    assert.strictEqual(fallback.updatedAt, undefined);
    assert.ok(!Object.prototype.hasOwnProperty.call(fallback, 'updatedAt'));

    const catalog = {
        schemaVersion: 1,
        catalogId: 'test-catalog',
        catalogVersion: '1.0.0',
        publishedAt: '2027-01-01T00:00:00Z',
        development: false,
        repositories: [entry, fallback],
        applications: []
    };
    assert.deepStrictEqual(catalogValidate.validateCatalog(catalog), []);
});

test('planNewRepositories only returns repositories missing from the catalog', () => {
    const catalog = {
        repositories: [
            { key: 'dzooky-bmrmodz', type: 'github', repo: 'dzooky/bmrmodz', channel: 'branch:main' },
            { key: 'https-one', type: 'https', url: 'https://example.test/catalog.json' }
        ]
    };
    const parsed = repositories.parseRepositoryList([
        'https://github.com/Dzooky/BMRMODZ',
        'https://github.com/new/one',
        'https://github.com/NEW/one/',
        'https://github.com/another/two'
    ].join('\n'));
    assert.deepStrictEqual(repositories.planNewRepositories(catalog, parsed), ['new/one', 'another/two']);
});

test('removeFromList removes only matching URL lines and keeps comments', () => {
    const text = '# header\n\nhttps://github.com/owner/repo\nhttps://github.com/other/app\nhttps://github.com/OWNER/REPO/\n# footer\n';
    const result = repositories.removeFromList(text, 'owner/repo');
    assert.strictEqual(result.removed, 2);
    assert.strictEqual(result.text, '# header\n\nhttps://github.com/other/app\n# footer\n');
});

test('removeRepositoryFromCatalog removes the entry and its applications only', () => {
    const catalog = {
        schemaVersion: 1,
        development: false,
        repositories: [
            { key: 'a-one', type: 'github', repo: 'a/one', title: 'A', description: 'A', categories: ['games'] },
            { key: 'b-two', type: 'github', repo: 'b/two', title: 'B', description: 'B', categories: ['games'] }
        ],
        applications: [
            { key: 'app-a', repositoryKey: 'a-one', packageId: 'app_a', title: 'App A', description: 'A' },
            { key: 'app-b', repositoryKey: 'b-two', packageId: 'app_b', title: 'App B', description: 'B' }
        ]
    };
    const removed = repositories.removeRepositoryFromCatalog(catalog, 'B/TWO');
    assert.strictEqual(removed.removedRepositories, 1);
    assert.deepStrictEqual(removed.removedKeys, ['b-two']);
    assert.strictEqual(removed.removedApplications, 1);
    assert.deepStrictEqual(removed.catalog.repositories.map(repo => repo.key), ['a-one']);
    assert.deepStrictEqual(removed.catalog.applications.map(app => app.key), ['app-a']);
    assert.strictEqual(catalog.repositories.length, 2, 'input catalog must not be mutated');

    const missing = repositories.removeRepositoryFromCatalog(catalog, 'missing/repo');
    assert.strictEqual(missing.removedRepositories, 0);
    assert.strictEqual(missing.removedApplications, 0);
    assert.strictEqual(missing.catalog.repositories.length, 2);
});

test('catalog/repositories.txt lists all existing catalog repositories (migration)', () => {
    const catalogPath = path.join(__dirname, 'catalog.json');
    const listPath = path.join(__dirname, 'repositories.txt');
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    assert.deepStrictEqual(catalogValidate.validateCatalog(catalog), [],
        'published catalog must pass the Repo Explorer schema');
    const listText = fs.readFileSync(listPath, 'utf8');
    const parsed = repositories.parseRepositoryList(listText);
    assert.deepStrictEqual(parsed.invalid, [], 'repositories.txt must contain no invalid lines');
    assert.deepStrictEqual(parsed.duplicates, [], 'repositories.txt must contain no duplicate URLs');
    const catalogUrls = new Set(catalog.repositories
        .filter(repo => repo.type === 'github')
        .map(repo => 'https://github.com/' + repo.repo));
    assert.ok(catalog.repositories.length >= 30, 'the 30 existing catalog repositories must stay preserved');
    assert.ok(parsed.entries.length >= 30, 'repositories.txt must list the existing catalog repositories');
    parsed.entries.forEach(entry => {
        assert.ok(catalogUrls.has(entry.url), 'listed repository missing from the catalog: ' + entry.url);
    });
    assert.ok(catalog.repositories.some(repo => repo.key === 'bmrmodz-dev'), 'bmrmodz-dev must stay in the catalog');
    assert.deepStrictEqual(repositories.planNewRepositories(catalog, parsed), [],
        'all listed repositories must already exist in the catalog');
});

console.log('all repository list tests passed');
