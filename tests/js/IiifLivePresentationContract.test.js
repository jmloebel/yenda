import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const context = 'http://iiif.io/api/presentation/3/context.json';

function contract() {
	let command = spawnSync('php', ['tests/php/iiif_live_presentation_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8',
		maxBuffer: 8 * 1024 * 1024
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Private live IIIF contract failed.');
	return JSON.parse(command.stdout);
}

function walk(root) {
	if ( !existsSync(root) ) return [];
	let files = [];
	for ( let entry of readdirSync(root) ) {
		let path = join(root, entry);
		if ( statSync(path).isDirectory() ) files.push(...walk(path));
		else files.push(path);
	}
	return files;
}

let audit;
test.before(() => {
	audit = contract();
});

test('private live resources require an exact project role and support session or Basic authentication', () => {
	assert.equal(audit.anonymous.status, 401);
	assert.match(audit.anonymous.cacheControl, /no-store/);
	assert.match(audit.anonymous.wwwAuthenticate, /^Basic /);
	assert.deepEqual(audit.authorization, {
		guest: 200,
		user: 200,
		admin: 200,
		sysop: 200,
		'foreign-guest': 403,
		'foreign-user': 403,
		'foreign-admin': 403,
		unknownProject: 404
	});
	assert.deepEqual(audit.browserSession, {
		active: 200,
		staleBasicIgnored: 200,
		logout: 204,
		revoked: 401,
		revokedChallenge: null
	});
});

test('the complete Project Collection uses configured stable IDs and excludes unrepresentable records', () => {
	let collection = audit.collection.json;
	assert.equal(collection['@context'], context);
	assert.equal(collection.type, 'Collection');
	assert.deepEqual(collection.label, {de: ['Privates Forschungsprojekt'], en: ['IIIF research project']});
	assert.equal(collection.items.length, audit.expectedCollectionItems);
	assert.equal(new Set(collection.items.map((item) => item.id)).size, collection.items.length);
	for ( let item of collection.items ) {
		assert.equal(item.type, 'Manifest');
		assert.match(item.id, new RegExp(`^http://127\\.0\\.0\\.1:8099/api/iiif/3/live/project/${audit.ids.projectId}/object/[0-9a-f-]+/manifest$`, 'i'));
		assert.ok(item.label && Object.keys(item.label).length > 0);
		assert.doesNotMatch(item.id, /attacker\.invalid|[?#]/);
	}
	assert.equal(collection.items.some((item) => item.id.includes('000000000099')), false, 'Ambiguous UUIDs must not be first-match resources.');
	assert.ok(collection.items.some((item) => item.id === audit.importOnlyManifestId), 'An otherwise eligible Object that exists only in Import remains research content.');
	assert.equal(audit.emptyCollectionItems, 0);
	for ( let property of ['first', 'last', 'next', 'prev', 'total', 'startIndex'] ) {
		assert.equal(Object.hasOwn(collection, property), false);
	}
});

test('Object Manifest preserves legacy interleaved order, default start and multilingual titles', () => {
	let manifest = audit.manifest.json;
	assert.equal(manifest['@context'], context);
	assert.equal(manifest.type, 'Manifest');
	assert.deepEqual(manifest.label, {de: ['Fundstück A'], en: ['Find A']});
	assert.deepEqual(manifest.items.map((canvas) => canvas.id), [
		`http://127.0.0.1:8099/api/iiif/3/live/project/${audit.ids.projectId}/view/${audit.ids.defaultViewUuid}/canvas`,
		`http://127.0.0.1:8099/api/iiif/3/live/project/${audit.ids.projectId}/view/${audit.ids.firstViewUuid}/canvas`
	]);
	assert.deepEqual(manifest.start, {id: manifest.items[0].id, type: 'Canvas'});
	assert.equal(audit.collection.json.items.find((item) => item.id === manifest.id)?.id, manifest.id);
	assert.equal(Object.hasOwn(manifest, 'annotations'), false, 'F3-T1 must not expose Layer annotations.');
	assert.equal(audit.manifestVariants.singleView.items.length, 1);
	assert.deepEqual(audit.manifestVariants.singleView.label, {none: ['Object 20000000-0000-4000-8000-000000000001']});
	assert.equal(Object.hasOwn(audit.manifestVariants.singleView, 'start'), false, 'A missing default View must not invent start.');
	assert.equal(Object.hasOwn(audit.manifestVariants.inscriptionDefault, 'start'), false, 'A default Inscription is not a Canvas start.');
	assert.equal(audit.manifestVariants.foreignChildStatus, 422, 'A foreign child must not enter an otherwise authorized Manifest.');
});

test('Canvas and painting page form a dereferenceable direct-image painting graph', () => {
	let canvas = audit.canvas.json;
	let page = audit.painting.json;
	assert.equal(canvas['@context'], context);
	assert.equal(canvas.type, 'Canvas');
	assert.deepEqual([canvas.width, canvas.height], [24, 12]);
	assert.equal(canvas.items.length, 1);
	assert.equal(canvas.items[0].id, page.id);
	assert.deepEqual(audit.manifest.json.items[0], Object.fromEntries(Object.entries(canvas).filter(([key]) => key !== '@context')));
	assert.deepEqual(canvas.items[0], Object.fromEntries(Object.entries(page).filter(([key]) => key !== '@context')));
	assert.equal(page['@context'], context);
	assert.equal(page.type, 'AnnotationPage');
	assert.equal(page.items.length, 1);
	let painting = page.items[0];
	assert.equal(painting.type, 'Annotation');
	assert.equal(painting.motivation, 'painting');
	assert.equal(painting.target, canvas.id);
	assert.deepEqual(painting.body, {
		id: `http://127.0.0.1:8099/api/iiif/3/live/project/${audit.ids.projectId}/view/${audit.ids.defaultViewUuid}/image/full.jpg`,
		type: 'Image',
		format: 'image/jpeg',
		width: 24,
		height: 12
	});
	assert.equal(Object.hasOwn(painting.body, 'service'), false, 'No IIIF Image API service is claimed.');
	assert.equal(audit.image.status, 200);
	assert.equal(audit.image.contentType, 'image/jpeg');
	assert.equal(audit.image.sha256, audit.image.expectedSha256);
});

test('private HTTP behavior negotiates JSON-LD safely and fails closed', () => {
	assert.equal(audit.collection.contentType, 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"');
	assert.equal(audit.http.jsonContentType, 'application/json');
	assert.equal(audit.http.notAcceptable, 406);
	assert.equal(audit.http.cors, null);
	for ( let response of [audit.collection, audit.manifest, audit.canvas, audit.painting, audit.image] ) {
		assert.match(response.cacheControl, /no-store/);
		assert.match(response.vary, /Authorization/);
		assert.match(response.vary, /Cookie/);
	}
	assert.deepEqual(audit.failurePaths, {
		missingManifest: 422,
		invalidManifest: 422,
		noViewManifest: 422,
		missingCanvas: 404,
		unknown: 404,
		duplicate: 404,
		trashedManifest: 404,
		trashedCanvas: 404,
		crossProjectCanvas: 404,
		wrongTypeManifest: 422,
		wrongTypeCanvas: 404,
		duplicateViewCanvas: 404,
		invalidObjectUuid: 404,
		unsupportedMethod: 405
	});
});

test('large-project projection stays bounded and leaves authoritative data and media unchanged', () => {
	assert.equal(audit.performance.collectionQueryCount, 7);
	assert.ok(audit.performance.manifestQueryCount <= 7);
	assert.ok(audit.performance.canvasQueryCount <= 5);
	assert.ok(audit.performance.memoryPeakDelta < 16 * 1024 * 1024, `Projection used ${audit.performance.memoryPeakDelta} bytes.`);
	assert.ok(audit.performance.unitOfWorkSize <= 1, 'Only the authenticated user may be managed; the research graph must remain scalar.');
	assert.equal(audit.unchanged, true);
});

test('F3-T2 leaves all five F3-T1 routes and their live behavior in place without a schema migration', () => {
	let controller = readFileSync(join(repositoryRoot, 'src/Controller/IiifLiveController.php'), 'utf8');
	let routePaths = [...controller.matchAll(/#\[Route\('([^']+)'/g)].map((match) => match[1]);
	for ( let path of [
		'/project/{projectId}/collection',
		'/project/{projectId}/object/{objectUuid}/manifest',
		'/project/{projectId}/view/{viewUuid}/canvas',
		'/project/{projectId}/view/{viewUuid}/annotation-page/painting',
		'/project/{projectId}/view/{viewUuid}/image/full.jpg'
	] ) assert.ok(routePaths.includes(path), `Missing accepted F3-T1 route ${path}.`);
	for ( let path of walk(join(repositoryRoot, 'migrations')) ) {
		assert.doesNotMatch(path + '\n' + readFileSync(path, 'utf8'), /iiif/i);
	}
});
