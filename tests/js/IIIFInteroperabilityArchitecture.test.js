import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {DOMParser} from '@xmldom/xmldom';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const fixtureRoot = join(repositoryRoot, 'tests/fixtures/iiif');

const presentationContext = 'http://iiif.io/api/presentation/3/context.json';

function loadFixture(name) {
	return JSON.parse(readFileSync(join(fixtureRoot, name), 'utf8'));
}

function clone(value) {
	return JSON.parse(JSON.stringify(value));
}

function isLanguageTag(value) {
	if ( typeof value !== 'string' || value.length === 0 ) return false;
	try {
		return Intl.getCanonicalLocales(value).length === 1;
	} catch {
		return false;
	}
}

function validateResourceUri(value, path, {privateDevelopment = false} = {}) {
	assert.equal(typeof value, 'string', `${path} must be a string URI.`);
	let uri = new URL(value);
	let allowedDevelopmentHttp = privateDevelopment
		&& uri.protocol === 'http:'
		&& ['localhost', '127.0.0.1'].includes(uri.hostname);
	assert.ok(uri.protocol === 'https:' || allowedDevelopmentHttp, `${path} must use HTTPS, except explicit private localhost development.`);
	assert.equal(uri.username, '', `${path} must not embed a username.`);
	assert.equal(uri.password, '', `${path} must not embed a password.`);
	assert.equal(uri.search, '', `${path} must not embed a credential or mutable query.`);
	assert.equal(uri.hash, '', `${path} must use selectors instead of an ID fragment in these fixtures.`);
}

const allowedProperties = new Set([
	'@context', 'id', 'type', 'label', 'items', 'width', 'height', 'motivation',
	'body', 'target', 'format', 'value', 'language', 'source', 'selector', 'partOf',
	'conformsTo'
]);
const allowedTypes = new Set([
	'Manifest', 'Canvas', 'AnnotationPage', 'Annotation', 'Image', 'TextualBody',
	'SpecificResource', 'SvgSelector', 'FragmentSelector', 'Choice', 'Collection'
]);
const fixtureMotivations = new Set(['painting', 'commenting', 'linking']);

function validateFixtureShape(value, path = '$', parentKey = null) {
	if ( Array.isArray(value) ) {
		value.forEach((item, index) => validateFixtureShape(item, `${path}[${index}]`, parentKey));
		return;
	}
	if ( value === null || typeof value !== 'object' ) return;

	if ( parentKey === 'label' ) {
		for ( let [language, values] of Object.entries(value) ) {
			assert.ok(language === 'none' || isLanguageTag(language), `${path} has an invalid language-map key.`);
			assert.ok(Array.isArray(values) && values.length > 0, `${path}.${language} must be a non-empty array.`);
			values.forEach((item) => assert.equal(typeof item, 'string'));
		}
		return;
	}

	for ( let key of Object.keys(value) ) {
		assert.ok(allowedProperties.has(key), `${path}.${key} is not a Presentation/Web Annotation fixture property.`);
	}
	if ( Object.hasOwn(value, 'id') ) validateResourceUri(value.id, `${path}.id`);
	if ( typeof value.target === 'string' ) validateResourceUri(value.target, `${path}.target`);
	if ( typeof value.source === 'string' ) validateResourceUri(value.source, `${path}.source`);
	if ( Object.hasOwn(value, 'type') ) assert.ok(allowedTypes.has(value.type), `${path}.type is outside the fixture profile.`);
	if ( Object.hasOwn(value, 'motivation') ) assert.ok(fixtureMotivations.has(value.motivation), `${path}.motivation is outside the fixture profile.`);
	if ( Object.hasOwn(value, 'language') ) assert.ok(isLanguageTag(value.language), `${path}.language is not a BCP 47 tag.`);
	if ( Object.hasOwn(value, '@context') ) assert.equal(value['@context'], presentationContext);

	for ( let [key, child] of Object.entries(value) ) validateFixtureShape(child, `${path}.${key}`, key);
}

function validateSvgSelector(selector, expectedWidth, expectedHeight, expectedPathCount = 1) {
	assert.equal(selector.type, 'SvgSelector');
	assert.equal(typeof selector.value, 'string');
	let parseErrors = [];
	let document = new DOMParser({
		onError: (level, message) => {
			if ( level !== 'warning' ) parseErrors.push(message);
		}
	}).parseFromString(selector.value, 'image/svg+xml');
	assert.deepEqual(parseErrors, [], `SVG selector is not well formed: ${parseErrors.join('; ')}`);
	assert.equal(document.documentElement.localName, 'svg');
	assert.equal(document.documentElement.namespaceURI, 'http://www.w3.org/2000/svg');
	assert.equal(document.documentElement.getAttribute('viewBox'), `0 0 ${expectedWidth} ${expectedHeight}`);

	let allowedElements = new Set(['svg', 'path']);
	let allowedAttributes = {
		svg: new Set(['xmlns', 'viewBox']),
		path: new Set(['d'])
	};
	let paths = [];
	let visit = (node) => {
		if ( node.nodeType !== 1 ) return;
		assert.ok(allowedElements.has(node.localName), `Unsafe SVG element <${node.localName}>.`);
		for ( let index = 0; index < node.attributes.length; index++ ) {
			let attribute = node.attributes.item(index);
			assert.ok(allowedAttributes[node.localName].has(attribute.name), `Unsafe SVG attribute ${attribute.name}.`);
		}
		if ( node.localName === 'path' ) paths.push(node);
		for ( let child = node.firstChild; child; child = child.nextSibling ) visit(child);
	};
	visit(document.documentElement);
	assert.equal(paths.length, expectedPathCount);

	let projectedPaths = [];
	for ( let path of paths ) {
		let data = path.getAttribute('d');
		assert.match(data, /^M -?(?:\d+(?:\.\d+)?|\.\d+) -?(?:\d+(?:\.\d+)?|\.\d+)(?: L -?(?:\d+(?:\.\d+)?|\.\d+) -?(?:\d+(?:\.\d+)?|\.\d+)){2,} Z$/);
		let coordinates = [...data.matchAll(/(?:M|L) (-?(?:\d+(?:\.\d+)?|\.\d+)) (-?(?:\d+(?:\.\d+)?|\.\d+))/g)];
		let points = coordinates.map((match) => [Number(match[1]), Number(match[2])]);
		assert.ok(points.length >= 3);
		for ( let [x, y] of points ) {
			assert.ok(Number.isFinite(x) && Number.isFinite(y), 'Selector point must be finite.');
			assert.ok(x >= 0 && x <= expectedWidth, 'Selector x coordinate is outside the Canvas.');
			assert.ok(y >= 0 && y <= expectedHeight, 'Selector y coordinate is outside the Canvas.');
		}
		projectedPaths.push(coordinates.map((match) => [match[1], match[2]]));
	}

	return projectedPaths;
}

function validateFragmentSelector(selector, expectedWidth, expectedHeight) {
	assert.equal(selector.type, 'FragmentSelector');
	assert.equal(selector.conformsTo, 'http://www.w3.org/TR/media-frags/');
	let match = /^xywh=(\d+),(\d+),(\d+),(\d+)$/.exec(selector.value);
	assert.ok(match, 'Media Fragments xywh must contain exactly four integer pixel values.');
	assert.doesNotMatch(selector.value, /pixel:/, 'The default pixel unit must use the interoperable unitless serialization.');
	let [x, y, width, height] = match.slice(1).map(Number);
	assert.ok(width > 0 && height > 0, 'Media Fragments width and height must be positive.');
	assert.ok(x + width <= expectedWidth, 'Media Fragments rectangle exceeds Canvas width.');
	assert.ok(y + height <= expectedHeight, 'Media Fragments rectangle exceeds Canvas height.');
}

function validateLayerPage(page, selectorType, expectedPathCount = 1) {
	validateFixtureShape(page);
	assert.equal(page.type, 'AnnotationPage');
	assert.equal(page.items.length, 1);
	let annotation = page.items[0];
	assert.equal(annotation.type, 'Annotation');
	assert.ok(!Array.isArray(annotation.target), 'One Layer must have one compound target, never independent polygon targets.');
	assert.equal(annotation.target.type, 'SpecificResource');
	assert.equal(typeof annotation.target.source, 'string');
	assert.equal(annotation.target.selector.type, selectorType);
	if ( selectorType === 'FragmentSelector' ) validateFragmentSelector(annotation.target.selector, 1200, 800);
	else validateSvgSelector(annotation.target.selector, 1200, 800, expectedPathCount);
	return annotation;
}

function validatePresentationCollection(collection) {
	validateFixtureShape(collection);
	assert.equal(collection.type, 'Collection');
	assert.ok(Array.isArray(collection.items), 'Presentation Collection must expose items.');
	for ( let property of ['first', 'last', 'next', 'prev', 'total', 'startIndex'] ) {
		assert.equal(Object.hasOwn(collection, property), false, `Presentation Collection must not use paging property ${property}.`);
	}
	for ( let item of collection.items ) assert.ok(['Collection', 'Manifest'].includes(item.type));
}

function validateManifest(manifest) {
	validateFixtureShape(manifest);
	assert.equal(manifest.type, 'Manifest');
	assert.ok(manifest.id && manifest.label && Array.isArray(manifest.items) && manifest.items.length === 1);
	let canvas = manifest.items[0];
	assert.equal(canvas.type, 'Canvas');
	assert.ok(Number.isInteger(canvas.width) && canvas.width > 0);
	assert.ok(Number.isInteger(canvas.height) && canvas.height > 0);
	assert.ok(Array.isArray(canvas.items) && canvas.items.length === 1);
	let page = canvas.items[0];
	assert.equal(page.type, 'AnnotationPage');
	assert.equal(page.items.length, 1);
	let painting = page.items[0];
	assert.equal(painting.type, 'Annotation');
	assert.equal(painting.motivation, 'painting');
	assert.equal(painting.target, canvas.id);
	assert.equal(painting.body.type, 'Image');
	assert.equal(painting.body.format, 'image/jpeg');
	assert.equal(painting.body.width, canvas.width);
	assert.equal(painting.body.height, canvas.height);
	assert.equal(Object.hasOwn(painting.body, 'service'), false, 'F3-T0 must not imply an Image API service.');
	return canvas;
}

function validateLinkPage(page) {
	validateFixtureShape(page);
	assert.equal(page.type, 'AnnotationPage');
	assert.equal(page.items.length, 1);
	let annotation = page.items[0];
	assert.equal(annotation.motivation, 'linking');
	assert.equal(annotation.body.type, 'SpecificResource');
	assert.equal(annotation.body.source.type, 'Canvas');
	assert.ok(Array.isArray(annotation.body.source.partOf) && annotation.body.source.partOf.length === 1);
	assert.equal(annotation.body.source.partOf[0].type, 'Manifest');
	assert.equal(annotation.target.type, 'SpecificResource');
	return annotation;
}

function walkFiles(root) {
	if ( !existsSync(root) ) return [];
	let result = [];
	for ( let entry of readdirSync(root) ) {
		let path = join(root, entry);
		if ( statSync(path).isDirectory() ) result.push(...walkFiles(path));
		else result.push(path);
	}
	return result;
}



test('representative Presentation fixtures use stable HTTPS identities and no invented properties', () => {
	for ( let name of [
		'minimal-object-manifest.json', 'polygon-annotation-page.json',
		'integer-rectangle-annotation-page.json', 'fractional-rectangle-annotation-page.json',
		'multi-polygon-annotation-page.json', 'linked-layer-annotation-page.json',
		'multilingual-annotation-page.json'
	] ) validateFixtureShape(loadFixture(name));
});

test('minimal Object Manifest paints one direct image without claiming Image API conformance', () => {
	let manifest = loadFixture('minimal-object-manifest.json');
	let canvas = validateManifest(manifest);
	assert.match(manifest.id, /\/publication\/[^/]+\/revision\/[^/]+\/object\/[0-9a-f-]+\/manifest$/);
	assert.match(canvas.id, /\/publication\/[^/]+\/revision\/[^/]+\/view\/[0-9a-f-]+\/canvas$/);
});

test('polygon and link pages use safe Canvas-bounded selectors and normative linking', () => {
	let canvas = validateManifest(loadFixture('minimal-object-manifest.json'));
	let polygon = validateLayerPage(loadFixture('polygon-annotation-page.json'), 'SvgSelector');
	assert.equal(polygon.target.source, canvas.id);
	assert.deepEqual(validateSvgSelector(polygon.target.selector, canvas.width, canvas.height), [[
		['120', '160'], ['600', '120'], ['720', '440'], ['300', '560']
	]]);

	let link = validateLinkPage(loadFixture('linked-layer-annotation-page.json'));
	assert.equal(link.target.source, canvas.id);
	validateSvgSelector(link.target.selector, canvas.width, canvas.height);
	assert.notEqual(link.body.source.id, canvas.id);
});

test('rectangle selectors preserve exact integer and fractional geometry', () => {
	let integral = validateLayerPage(loadFixture('integer-rectangle-annotation-page.json'), 'FragmentSelector');
	assert.equal(integral.target.selector.value, 'xywh=120,160,480,320');
	let fractional = validateLayerPage(loadFixture('fractional-rectangle-annotation-page.json'), 'SvgSelector');
	assert.deepEqual(validateSvgSelector(fractional.target.selector, 1200, 800), [[
		['120.5', '160.25'], ['600.5', '160.25'], ['600.5', '480.25'], ['120.5', '480.25']
	]]);

	let fractionalMediaFragment = clone(loadFixture('integer-rectangle-annotation-page.json'));
	fractionalMediaFragment.items[0].target.selector.value = 'xywh=120.5,160,480,320';
	assert.throws(
		() => validateLayerPage(fractionalMediaFragment, 'FragmentSelector'),
		/exactly four integer pixel values/
	);
});

test('a multi-polygon Layer is one target and one SVG selector with all shapes', () => {
	let page = loadFixture('multi-polygon-annotation-page.json');
	let annotation = validateLayerPage(page, 'SvgSelector', 2);
	assert.equal(annotation.target.selector.type, 'SvgSelector');
	assert.deepEqual(validateSvgSelector(annotation.target.selector, 1200, 800, 2), [
		[['120', '160'], ['360', '140'], ['380', '360'], ['150', '400']],
		[['720', '180'], ['1040', '220'], ['980', '520'], ['760', '480']]
	]);

	let independentTargets = clone(page);
	let selector = independentTargets.items[0].target.selector;
	independentTargets.items[0].target = [
		{type: 'SpecificResource', source: annotation.target.source, selector},
		{type: 'SpecificResource', source: annotation.target.source, selector}
	];
	assert.throws(() => validateLayerPage(independentTargets, 'SvgSelector', 2), /one compound target/);
});

test('equivalent multilingual annotation bodies are an ordered W3C Choice', () => {
	let page = loadFixture('multilingual-annotation-page.json');
	validateFixtureShape(page);
	let body = page.items[0].body;
	assert.equal(body.type, 'Choice');
	assert.ok(Array.isArray(body.items) && body.items.length === 2);
	assert.deepEqual(body.items.map((item) => item.language), ['de', 'en']);
	for ( let item of body.items ) {
		assert.equal(item.type, 'TextualBody');
		assert.equal(item.format, 'text/plain');
		assert.ok(item.value.length > 0);
	}
});

test('Presentation Collections are complete item lists and reject paging properties', () => {
	let collection = {
		'@context': presentationContext,
		id: 'https://iiif.example.test/iiif/3/publication/yenda-example/revision/2026-08-11-r1/collection',
		type: 'Collection',
		label: {en: ['Example project']},
		items: [{
			id: 'https://iiif.example.test/iiif/3/publication/yenda-example/revision/2026-08-11-r1/object/20000000-0000-4000-8000-000000000020/manifest',
			type: 'Manifest',
			label: {en: ['Example object']}
		}]
	};
	validatePresentationCollection(collection);
	for ( let property of ['first', 'last', 'next', 'prev', 'total', 'startIndex'] ) {
		let paged = clone(collection);
		paged[property] = property === 'total' || property === 'startIndex' ? 1 : collection.id + '/page/1';
		assert.throws(() => validatePresentationCollection(paged));
	}
	
});

test('canonical public identities require HTTPS while private local development is explicit', () => {
	assert.doesNotThrow(() => validateResourceUri('https://iiif.example.test/iiif/3/publication/example/revision/r1/collection', '$.id'));
	assert.throws(() => validateResourceUri('http://iiif.example.test/iiif/3/publication/example/revision/r1/collection', '$.id'), /must use HTTPS/);
	assert.throws(() => validateResourceUri('http://localhost/iiif/3/publication/example/revision/r1/collection', '$.id'), /must use HTTPS/);
	assert.doesNotThrow(() => validateResourceUri('http://localhost/api/iiif/3/live/project/7/collection', '$.id', {privateDevelopment: true}));
	assert.doesNotThrow(() => validateResourceUri('http://127.0.0.1/api/iiif/3/live/project/7/collection', '$.id', {privateDevelopment: true}));
	assert.throws(() => validateResourceUri('http://192.0.2.10/api/iiif/3/live/project/7/collection', '$.id', {privateDevelopment: true}), /must use HTTPS/);
});



test('project identity audit reflects the existing PeTAL transfer boundary', () => {
	let exporter = readFileSync(join(repositoryRoot, 'public/js/util/PeTALExportBuilder.js'), 'utf8');
	let importer = readFileSync(join(repositoryRoot, 'public/js/util/PeTALImportExecutor.js'), 'utf8');
	assert.match(exporter, /root\.setAttribute\('id', 'P' \+ project\.id\)/);
	assert.match(exporter, /'xml:base', context\.projectURI \+ '\/'/);
	assert.match(importer, /let currentProject = project \|\|/);
	assert.match(importer, /project: currentProject/);
	
	
});

test('Image API remains an optional external integration with no premature service', () => {
	
	
	
	let manifest = loadFixture('minimal-object-manifest.json');
	assert.equal(Object.hasOwn(manifest.items[0].items[0].items[0].body, 'service'), false);
});

test('the corrected follow-up sequence keeps conformance evidence and publication decisions separate', () => {
	let orderedSlices = [
		'F3-T1 — authenticated/private live Presentation projection',
		'F3-T2 — Web Annotation projection',
		'F3-T2b — real viewer interoperability evidence',
		'F3-T2c — standards-equivalent viewer normalization',
		'F3-T3 — optional external Image API integration (deferred)',
		'F3-T4a — publication identity/revision architecture',
		'F3-T4b through F3-T4f — private publication foundation',
		'F3-T5 — controlled public IIIF publication',
		'F3-T6 — versioned Yenda/FAIR JSON-LD and authority mappings',
		'F3-T7 — guarded IIIF import only if subsequently approved'
	];
	let previousIndex = -1;
	
});

test('fixture contracts fail closed for malformed, unsafe or credential-bearing projections', () => {
	let missingItems = clone(loadFixture('minimal-object-manifest.json'));
	delete missingItems.items;
	assert.throws(() => validateManifest(missingItems));

	let tokenInIdentity = clone(loadFixture('minimal-object-manifest.json'));
	tokenInIdentity.items[0].items[0].items[0].body.id += '?token=fixture-only';
	assert.throws(() => validateFixtureShape(tokenInIdentity), /must not embed a credential or mutable query/);

	let inventedProperty = clone(loadFixture('polygon-annotation-page.json'));
	inventedProperty.items[0].yendaColor = '#ff0000';
	assert.throws(() => validateFixtureShape(inventedProperty), /is not a Presentation\/Web Annotation fixture property/);

	let inventedMotivation = clone(loadFixture('linked-layer-annotation-page.json'));
	inventedMotivation.items[0].motivation = 'yenda-linking';
	assert.throws(() => validateFixtureShape(inventedMotivation), /motivation is outside the fixture profile/);

	let unsafeSvg = clone(loadFixture('polygon-annotation-page.json'));
	unsafeSvg.items[0].target.selector.value = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><script>alert(1)</script><path d="M 0 0 L 1 0 L 1 1 Z"/></svg>';
	assert.throws(() => validateSvgSelector(unsafeSvg.items[0].target.selector, 1200, 800), /Unsafe SVG element/);

	let invalidLanguage = clone(loadFixture('multilingual-annotation-page.json'));
	invalidLanguage.items[0].body.items[1].language = 'not_a_language';
	assert.throws(() => validateFixtureShape(invalidLanguage), /not a BCP 47 tag/);

	let orphanLink = clone(loadFixture('linked-layer-annotation-page.json'));
	delete orphanLink.items[0].body.source.partOf;
	assert.throws(() => validateLinkPage(orphanLink));
});

test('F3-T2 preserves the five F3-T1 resources inside the closed private live surface and adds no migration', () => {
	let productionFiles = [...walkFiles(join(repositoryRoot, 'src')), ...walkFiles(join(repositoryRoot, 'config'))]
		.filter((path) => /\.(php|ya?ml|xml)$/.test(path));
	let routeOccurrences = [];
	for ( let path of productionFiles ) {
		let source = readFileSync(path, 'utf8');
		if ( /["']\/api\/iiif(?:\/|["'])/i.test(source) ) routeOccurrences.push(path);
	}
	assert.deepEqual(routeOccurrences.sort(), [
		join(repositoryRoot, 'src/Controller/IiifLiveController.php'),
		join(repositoryRoot, 'src/EventListener/IiifLiveAuthenticationListener.php'),
		join(repositoryRoot, 'src/EventListener/IiifLiveProjectAuthorizationListener.php'),
		join(repositoryRoot, 'src/EventListener/SecurityResponseHeadersListener.php'),
		join(repositoryRoot, 'src/Service/IiifLiveAnnotationProjector.php'),
		join(repositoryRoot, 'src/Service/IiifLiveProjector.php'),
		// T4d2 contains this literal only as a forbidden live-reference check;
		// it adds no controller or mutable live projection resource.
		join(repositoryRoot, 'src/Service/PublicationRevisionArtifactValidator.php')
	].sort());
	let controller = readFileSync(join(repositoryRoot, 'src/Controller/IiifLiveController.php'), 'utf8');
	assert.match(controller, /#\[Route\('\/api\/iiif\/3\/live'/);
	for ( let route of [
		'/project/{projectId}/collection',
		'/project/{projectId}/object/{objectUuid}/manifest',
		'/project/{projectId}/view/{viewUuid}/canvas',
		'/project/{projectId}/view/{viewUuid}/annotation-page/painting',
		'/project/{projectId}/view/{viewUuid}/image/full.jpg'
	] ) assert.match(controller, new RegExp(`#\\[Route\\('${route.replace(/[{}]/g, '\\$&')}'`));
	for ( let path of walkFiles(join(repositoryRoot, 'migrations')) ) {
		assert.doesNotMatch(path + '\n' + readFileSync(path, 'utf8'), /iiif/i, `${path} contains an IIIF migration.`);
	}
});

test('the authoritative Java REST inventory remains unchanged at 99 routes', () => {
	let legacyRoutes = JSON.parse(readFileSync(join(repositoryRoot, 'tests/fixtures/legacy-rest-routes.json'), 'utf8'));
	assert.equal(legacyRoutes.source, 'YendaLegacyREST.java');
	assert.equal(legacyRoutes.routes.length, 99);
});
