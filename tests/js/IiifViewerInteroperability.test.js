import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import {CLIENT_BUILD, CLIENT_VERSION} from '../../public/js/util/ClientVersion.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const fixture = JSON.parse(readFileSync(join(repositoryRoot, 'tests/fixtures/iiif-viewer-interoperability.json'), 'utf8'));
const packageJson = JSON.parse(readFileSync(join(repositoryRoot, 'package.json'), 'utf8'));
const packageLock = JSON.parse(readFileSync(join(repositoryRoot, 'package-lock.json'), 'utf8'));
const clientVersion = readFileSync(join(repositoryRoot, 'public/js/util/ClientVersion.js'), 'utf8');
const allowedStatuses = new Set(['PASS', 'PARTIAL', 'UNSUPPORTED', 'VIEWER DEFECT', 'YENDA DEFECT', 'NOT APPLICABLE']);

test('F3-T2c records both maintained mandatory viewers and every matrix category', () => {
    assert.equal(fixture.schemaVersion, 1);
    assert.equal(fixture.slice, 'F3-T2c');
    assert.match(fixture.testDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(fixture.browser.realBrowser, true);
    assert.deepEqual(fixture.viewers.map((viewer) => [viewer.id, viewer.version]), [
        ['mirador', '4.1.0'],
        ['universal-viewer', '4.4.2'],
    ]);
    for (const viewer of fixture.viewers) {
        assert.equal(viewer.releaseChannel, 'stable');
        assert.equal(viewer.customYendaPlugin, false);
        assert.deepEqual(Object.keys(viewer.results), fixture.matrixCategories);
        for (const [category, result] of Object.entries(viewer.results)) {
            assert.ok(allowedStatuses.has(result.status), `${viewer.id}.${category} has an invalid status`);
            assert.ok(Array.isArray(result.evidence) && result.evidence.length > 0, `${viewer.id}.${category} has no evidence`);
            for (const evidenceId of result.evidence) {
                assert.equal(typeof fixture.evidence[evidenceId], 'string', `${evidenceId} is undefined`);
            }
        }
    }
});

test('normalized PASS results and remaining viewer limitations stay explicit', () => {
    const mirador = fixture.viewers.find((viewer) => viewer.id === 'mirador').results;
    assert.equal(mirador.rectangle.status, 'PASS');
    assert.equal(mirador.svgPolygon.status, 'PASS');
    assert.equal(mirador.multiPolygon.status, 'PASS');
    assert.equal(mirador.bodylessHighlighting.status, 'PASS');
    assert.equal(mirador.choiceHandling.status, 'UNSUPPORTED');
    assert.equal(mirador.tagging.status, 'VIEWER DEFECT');
    const universalViewer = fixture.viewers.find((viewer) => viewer.id === 'universal-viewer').results;
    for (const category of ['externalAnnotationPage', 'rectangle', 'svgPolygon', 'multiPolygon', 'descriptiveBody', 'choiceHandling', 'bodylessHighlighting', 'tagging', 'linkObject', 'linkView', 'linkLayer']) {
        assert.equal(universalViewer[category].status, 'UNSUPPORTED');
    }
    assert.deepEqual(fixture.yendaDefects, []);
    assert.equal(fixture.productionProjectionChanges.length, 2);
    assert.equal(fixture.normalization.choiceChanged, false);
    assert.equal(fixture.normalization.highlightingSemanticsChanged, false);
    assert.equal(fixture.normalization.linkingChanged, false);
    assert.equal(fixture.normalization.identifiersChanged, false);
});

test('current viewer pins and isolated harness preserve, but do not relabel, historical evidence', () => {
    const harnessPackage = JSON.parse(readFileSync(join(repositoryRoot, 'tests/interop/package.json')));
    const harnessLock = JSON.parse(readFileSync(join(repositoryRoot, 'tests/interop/package-lock.json')));
    assert.equal(packageJson.dependencies.mirador, '4.3.0');
    assert.equal(packageLock.packages['node_modules/mirador'].version, '4.3.0');
    assert.equal(packageLock.packages['node_modules/universalviewer'], undefined);
    assert.equal(harnessPackage.dependencies.universalviewer, '4.4.2');
    assert.equal(harnessLock.packages['node_modules/universalviewer'].version, '4.4.2');
    assert.equal(packageJson.scripts['iiif:viewer-harness'], 'node scripts/run-iiif-viewer-interop.mjs');
    assert.match(clientVersion, /CLIENT_VERSION = '\d+\.\d+\.\d+'/);
    assert.equal(CLIENT_VERSION.split('.')[0], fixture.yenda.version.split('.')[0], 'The evidence must apply to the same client major version.');
    assert.ok(CLIENT_BUILD >= fixture.yenda.build, 'Historical projection evidence must not be mistaken for current viewer qualification.');
});

test('test harness stays loopback-only while the production viewer accepts only same-origin immutable manifests', () => {
    const harness = readFileSync(join(repositoryRoot, 'scripts/run-iiif-viewer-interop.mjs'), 'utf8');
    const router = readFileSync(join(repositoryRoot, 'tests/interop/symfony-router.php'), 'utf8');
    assert.match(harness, /const host = '127\.0\.0\.1'/);
    assert.match(harness, /YENDA_CANONICAL_ORIGIN: origin/);
    assert.match(harness, /temporary synthetic/i);
    assert.match(router, /never part of public routing/i);
    for (const assertion of ['productionRouteAdded', 'corsChanged', 'authenticationChanged', 'imageApiAdded', 'publicationChanged', 'schemaChanged', 'legacyPersistenceChanged']) {
        assert.equal(fixture.harness[assertion], false, `${assertion} must remain false`);
    }
    const productionFiles = [
        join(repositoryRoot, 'src'),
        join(repositoryRoot, 'config'),
        join(repositoryRoot, 'migrations'),
        join(repositoryRoot, 'public'),
    ];
	const forbidden = /universalviewer|iiif:viewer-harness/i;
    for (const directory of productionFiles) {
        if (!existsSync(directory)) continue;
        for (const path of walk(directory)) {
            if (path.endsWith('ClientVersion.js')) continue;
			if (path.includes('/public/libs/')) continue;
            assert.doesNotMatch(readFileSync(path, 'utf8'), forbidden, `test viewer leaked into ${path}`);
        }
    }
	const productionViewer = readFileSync(join(repositoryRoot, 'public/app/iiif-viewer/viewer.js'), 'utf8');
	assert.match(productionViewer, /manifest\.origin !== window\.location\.origin/);
	assert.match(productionViewer, /\/revision\\\/.*\/object\\\/.*\/manifest/);
	assert.doesNotMatch(productionViewer, /fetch\(|http:\/\/|https:\/\//);
});

test('F3-T5 harness proves private preview and anonymous published Mirador interoperability', () => {
    const harness = readFileSync(join(repositoryRoot, 'scripts/run-iiif-viewer-interop.mjs'), 'utf8');
    const fixtureBuilder = readFileSync(join(repositoryRoot, 'tests/php/iiif_viewer_interop_fixture.php'), 'utf8');
    const viewer = readFileSync(join(repositoryRoot, 'tests/interop/viewer-common.js'), 'utf8');
    const mirador = readFileSync(join(repositoryRoot, 'tests/interop/mirador.html'), 'utf8');

	assert.match(harness, /YENDA_PUBLICATION_ENABLED:\s*'1'/);
	assert.match(harness, /YENDA_PUBLIC_IIIF_ENABLED:\s*'1'/);
    assert.match(fixtureBuilder, /allJsonResourceIds/);
    assert.match(fixtureBuilder, /\$resource\['id'\]\s*\?\?\s*\$resource\['@id'\]/);
    assert.match(fixtureBuilder, /allImageResourceIds/);
    assert.match(viewer, /anonymousManifestStatus/);
	assert.match(viewer, /anonymous\.status !== 404/);
    assert.match(viewer, /immutableResourceSet\(fixture\)/);
    assert.match(viewer, /expectedRevisionDigest:\s*fixture\.revisionDigest/);
    assert.match(viewer, /allResourceBytesEqualToValidated/);
    assert.match(viewer, /viewerReloadedAfterSeal\s*=\s*true/);
	assert.match(viewer, /publishPath/);
	assert.match(viewer, /sessionClearedBeforePublicViewer\s*=\s*true/);
	assert.match(viewer, /credentials:\s*'omit'/);
	assert.match(viewer, /anonymousPublishedManifestStatus/);
	assert.match(viewer, /allPublishedResourcesIdentical/);
	assert.match(viewer, /viewerReloadedAfterPublish\s*=\s*true/);
	assert.match(viewer, /exact previewed Revision anonymously after publication/i);
	assert.match(fixtureBuilder, /publishPath/);
    assert.match(mirador, /mountId/);
    assert.doesNotMatch(viewer + fixtureBuilder, /\/iiif\/3\/preview|previewToken/i);
});

function walk(directory) {
    return readdirSync(directory, {withFileTypes: true}).flatMap((entry) => {
        const path = join(directory, entry.name);
        return entry.isDirectory() ? walk(path) : [path];
    });
}
