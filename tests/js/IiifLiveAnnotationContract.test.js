import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const context = 'http://iiif.io/api/presentation/3/context.json';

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
	let command = spawnSync('php', ['tests/php/iiif_live_annotation_contract.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8',
		maxBuffer: 12 * 1024 * 1024
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Private live annotation contract failed.');
	audit = JSON.parse(command.stdout);
});

function selector(name) {
	return audit.direct[name].json.target.selector;
}

test('Layer geometry projects exact rectangles, fractional regions, outlines and compound selections without repair', () => {
	assert.deepEqual(selector('rectangle'), {
		type: 'FragmentSelector',
		conformsTo: 'http://www.w3.org/TR/media-frags/',
		value: 'xywh=10,20,40,40'
	});
	assert.doesNotMatch(selector('rectangle').value, /pixel:/);
	assert.equal(selector('fractional').type, 'SvgSelector');
	assert.equal(
		selector('fractional').value,
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10.5 20 L 50.5 20 L 50.5 60 L 10.5 60 Z"/></svg>'
	);
	for ( let name of ['polygon', 'circle', 'arrow', 'user'] ) {
		assert.equal(selector(name).type, 'SvgSelector');
		assert.match(selector(name).value, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 100 100"><path d="M [0-9.]+ [0-9.]+(?: L [0-9.]+ [0-9.]+){2,} Z"\/><\/svg>$/);
	}
	assert.equal(selector('polygon').value, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10 10 L 70 20 L 30 80 Z"/></svg>');
	assert.equal(selector('arrow').value, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10 40 L 50 40 L 50 20 L 90 50 L 50 80 L 50 60 L 10 60 Z"/></svg>');
	assert.equal(
		selector('multi').value,
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M 10 10 L 20 10 L 20 20 Z"/><path d="M 60 60 L 80 60 L 70 80 Z"/></svg>'
	);
	assert.equal((selector('multi').value.match(/<path /g) || []).length, 2);
	assert.equal((selector('multi').value.match(/ Z"\/>/g) || []).length, 2, 'Every generated path must be explicitly closed.');
	assert.equal(Array.isArray(audit.direct.multi.json.target), false, 'One Layer remains one SpecificResource target.');
	for ( let name of ['malformed', 'partial', 'empty', 'outOfBounds', 'duplicateSource', 'crossScoped'] ) {
		assert.equal(audit.direct[name].status, 404, `${name} must not become a partial or full-Canvas target.`);
	}
	for ( let document of Object.values(audit.direct).filter((entry) => entry.status === 200).map((entry) => entry.json) ) {
		let encoded = JSON.stringify(document);
		assert.doesNotMatch(encoded, /<script|onload=|onclick=|<style|<image|href=|transform=|<polygon|<g\b/i);
	}
});

test('Layer descriptions preserve field and language order as bounded plain TextualBody choices', () => {
	let annotation = audit.direct.fractional.json;
	assert.equal(annotation.motivation, 'describing');
	assert.equal(annotation.body.type, 'Choice');
	assert.deepEqual(annotation.body.items.map((body) => body.language), ['de', 'en']);
	assert.equal(annotation.body.items[0].format, 'text/plain');
	assert.equal(
		annotation.body.items[0].value,
		'Anmerkung: Erste Zeile\nzweite Zeile\nTitel: Fundstelle\nunknown: unsafe()Zusatz'
	);
	assert.equal(annotation.body.items[1].value, 'Note: Two lines\nTitle: Find');
	assert.doesNotMatch(JSON.stringify(annotation.body), /not_a_language|<strong>|<script>|target-uuid/);
	assert.equal(audit.direct.rectangle.json.motivation, 'highlighting');
	assert.equal(Object.hasOwn(audit.direct.rectangle.json, 'body'), false, 'A metadata-free highlight has no invented body.');
	let bounded = audit.direct.polygon.json.body;
	let text = bounded.type === 'Choice' ? bounded.items[0].value : bounded.value;
	assert.ok(Buffer.byteLength(text) <= 65536);
	assert.match(text, /Titel: Zweiter Datensatz/);
});

test('internal Object, View and Layer links use only mapped same-project IIIF destinations', () => {
	let objectLink = audit.direct.linkObjectLink.json;
	assert.deepEqual(objectLink.body, {
		id: `http://127.0.0.1:8099/api/iiif/3/live/project/${audit.ids.projectId}/object/${audit.ids.objectUuid}/manifest`,
		type: 'Manifest'
	});
	let viewLink = audit.direct.linkViewLink.json;
	assert.equal(viewLink.motivation, 'linking');
	assert.equal(viewLink.body.type, 'SpecificResource');
	assert.equal(viewLink.body.source.type, 'Canvas');
	assert.equal(viewLink.body.source.partOf[0].type, 'Manifest');
	assert.equal(Object.hasOwn(viewLink.body, 'selector'), false);
	for ( let name of ['linkLayerLink', 'sameCanvasLinkLink'] ) {
		let layerLink = audit.direct[name].json;
		assert.equal(layerLink.body.type, 'SpecificResource');
		assert.equal(layerLink.body.source.type, 'Canvas');
		assert.ok(layerLink.body.selector);
	}
	assert.notEqual(audit.direct.linkLayerLink.json.body.source.id, audit.direct.linkLayerLink.json.target.source.id);
	assert.equal(audit.direct.sameCanvasLinkLink.json.body.source.id, audit.direct.sameCanvasLinkLink.json.target.source.id);
	for ( let name of [
		'unsupportedLinkLink', 'unsupportedTextLinkLink', 'unsupportedInscriptionLinkLink',
		'unsupportedLightTableLinkLink', 'invalidLayerLinkLink', 'crossProjectLinkLink',
		'trashLinkLink', 'duplicateLinkLink', 'malformedLink'
	] ) {
		assert.equal(audit.direct[name].status, 404, `${name} must fail closed.`);
	}
});

test('direct Layer tags have stable tag-group UUID IDs, local multilingual labels and no inferred authority', () => {
	let tagOne = audit.direct.tagOne.json;
	assert.equal(tagOne.motivation, 'tagging');
	assert.match(tagOne.id, new RegExp(`/tag/${audit.ids.tagUuids.one}$`));
	assert.equal(tagOne.body.type, 'Choice');
	assert.deepEqual(tagOne.body.items.map((body) => [body.language, body.value]), [
		['de', 'Architektur'],
		['en', 'Architecture']
	]);
	assert.deepEqual(audit.direct.tagTwo.json.body, {
		type: 'TextualBody', value: 'Relief', format: 'text/plain', language: 'de'
	});
	assert.equal(audit.direct.tagDuplicate.status, 404);
	let tagAnnotations = audit.page.json.items.filter((annotation) => annotation.motivation === 'tagging');
	assert.equal(tagAnnotations.length, 2, 'Cross-project, duplicate, Object and View memberships must not leak into Layer tags.');
	assert.doesNotMatch(JSON.stringify(tagAnnotations), /authority|exactMatch|sameAs|https:\/\//i);
});

test('Canvas references one bounded research page while painting remains separate and every emitted Annotation dereferences', () => {
	let page = audit.page.json;
	assert.equal(page['@context'], context);
	assert.equal(page.type, 'AnnotationPage');
	assert.deepEqual(audit.canvas.json.annotations, [{id: page.id, type: 'AnnotationPage'}]);
	assert.equal(Object.hasOwn(audit.emptyCanvas.json, 'annotations'), false);
	assert.deepEqual(audit.emptyPage.json.items, []);
	assert.equal(audit.manifest.json.items.find((canvas) => canvas.id === audit.canvas.json.id).annotations[0].id, page.id);
	assert.deepEqual(page.items.slice(0, 9).map((annotation) => annotation.motivation), [
		'describing', 'tagging', 'tagging',
		'highlighting', 'linking',
		'highlighting', 'linking',
		'highlighting', 'linking'
	]);
	assert.ok(page.items.length >= 170, 'The high-Layer fixture must not be truncated.');
	assert.ok(audit.allDereference.length === page.items.length);
	assert.ok(audit.allDereference.every((response) => response.status === 200));
	for ( let index = 0; index < page.items.length; index++ ) {
		assert.deepEqual(audit.allDereference[index].json, {'@context': context, ...page.items[index]});
	}
	assert.ok(page.items.every((annotation) => annotation.target.source.id === audit.canvas.json.id));
	assert.deepEqual(audit.paintingAnnotation.json, {
		'@context': context,
		...audit.paintingPage.json.items[0]
	});
	assert.equal(audit.paintingAnnotation.json.motivation, 'painting');
	assert.equal(page.items.some((annotation) => annotation.motivation === 'painting'), false);
});

test('private annotation HTTP access, negotiation, query/memory bounds and read-only behavior remain fail-closed', () => {
	assert.deepEqual(audit.authorization, {
		anonymous: 401,
		guest: 200,
		user: 200,
		admin: 200,
		sysop: 200,
		foreign: 403
	});
	assert.equal(audit.page.contentType, 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"');
	assert.equal(audit.jsonContentType, 'application/json');
	assert.equal(audit.browserSession.status, 200);
	assert.match(audit.page.cacheControl, /no-store/);
	assert.match(audit.page.vary, /Authorization/);
	assert.match(audit.page.vary, /Cookie/);
	assert.equal(audit.page.cors, null);
	assert.deepEqual(audit.failureHttp, {unknownLayer: 404, wrongProject: 404, badAccept: 406, post: 405});
	assert.ok(audit.performance.pageQueryCount <= 16, `Layer page used ${audit.performance.pageQueryCount} queries.`);
	assert.ok(audit.performance.availabilityQueryCount <= 2, `Canvas availability used ${audit.performance.availabilityQueryCount} queries.`);
	assert.equal(audit.performance.annotationCount, audit.page.json.items.length);
	assert.ok(audit.performance.annotationCount >= 170);
	assert.ok(audit.performance.memoryPeakDelta < 16 * 1024 * 1024, `Layer page used ${audit.performance.memoryPeakDelta} bytes.`);
	assert.equal(audit.unchanged, true);
	assert.doesNotMatch(JSON.stringify(audit.page.json), /attacker\.invalid/);
});

test('F3-T2 remains additive: closed GET routes, no public/Image/Auth/import surface and no migration', () => {
	let controller = readFileSync(join(repositoryRoot, 'src/Controller/IiifLiveController.php'), 'utf8');
	let routePaths = [...controller.matchAll(/#\[Route\('([^']+)'/g)].map((match) => match[1]);
	assert.deepEqual(routePaths, [
		'/api/iiif/3/live',
		'/project/{projectId}/collection',
		'/project/{projectId}/object/{objectUuid}/manifest',
		'/project/{projectId}/view/{viewUuid}/canvas',
		'/project/{projectId}/view/{viewUuid}/annotation-page/painting',
		'/project/{projectId}/view/{viewUuid}/annotation-page/painting/annotation',
		'/project/{projectId}/view/{viewUuid}/annotation-page/layers',
		'/project/{projectId}/layer/{layerUuid}/annotation',
		'/project/{projectId}/layer/{layerUuid}/annotation/link',
		'/project/{projectId}/layer/{layerUuid}/annotation/tag/{tagUuid}',
		'/project/{projectId}/view/{viewUuid}/image/full.jpg'
	]);
	assert.equal((controller.match(/methods: \['GET'\]/g) || []).length, routePaths.length - 1);
	assert.doesNotMatch(controller, /\/public|\/preview|info\.json|ImageService|Bearer|import/i);
	for ( let path of walk(join(repositoryRoot, 'migrations')) ) {
		assert.doesNotMatch(path + '\n' + readFileSync(path, 'utf8'), /iiif/i, `${path} contains an IIIF migration.`);
	}
});
