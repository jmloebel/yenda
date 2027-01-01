export const DEMO_PROJECT_PACKAGE_PROFILE = 'yenda-demo-petal-package-v1';
export const DEMO_PROJECT_PACKAGE_URL = '/app/demo/yenda-demo-v1/manifest.json';
export const DEMO_PROJECT_MAX_BYTES = 2 * 1024 * 1024;
export const DEMO_PROJECT_MAX_MEDIA = 12;

const MEDIA_TYPES = ['image/png', 'image/jpeg'];

export class DemoProjectPackageError extends Error {
	constructor(code, cause=null) {
		super(code);
		this.name = 'DemoProjectPackageError';
		this.code = code;
		if ( cause ) this.cause = cause;
	}
}

function validateRelativePath(path) {
	return typeof path === 'string'
		&& path.length > 0
		&& path.length <= 180
		&& !path.startsWith('/')
		&& !path.includes('\\')
		&& !path.split('/').includes('..');
}

async function fetchResource(fetchFunction, path, responseType='text') {
	let response;
	try {
		response = await fetchFunction(path, {credentials: 'same-origin', cache: 'no-store', redirect: 'error'});
	} catch (error) {
		throw new DemoProjectPackageError('package_unavailable', error);
	}
	if ( !response || response.ok !== true ) throw new DemoProjectPackageError('package_unavailable');
	try {
		return responseType === 'json' ? await response.json() : await response.text();
	} catch (error) {
		throw new DemoProjectPackageError('package_invalid', error);
	}
}

function decodeBase64(value) {
	if ( typeof value !== 'string' || value.length === 0 || value.length > DEMO_PROJECT_MAX_BYTES * 2 ) {
		throw new DemoProjectPackageError('package_invalid');
	}
	let binary;
	try { binary = globalThis.atob(value.replace(/\s+/g, '')); }
	catch (error) { throw new DemoProjectPackageError('package_invalid', error); }
	let bytes = new Uint8Array(binary.length);
	for ( let index = 0; index < binary.length; index++ ) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

async function sha256(bytes, cryptoObject) {
	if ( !cryptoObject || !cryptoObject.subtle || typeof cryptoObject.subtle.digest !== 'function' ) {
		throw new DemoProjectPackageError('integrity_unavailable');
	}
	let digest;
	try { digest = await cryptoObject.subtle.digest('SHA-256', bytes); }
	catch (error) { throw new DemoProjectPackageError('integrity_unavailable', error); }
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isValidMedia(media) {
	return !!media && validateRelativePath(media.path) && validateRelativePath(media.encodedPath)
		&& validateRelativePath(media.fileName) && !media.fileName.includes('/') && media.path.endsWith('/' + media.fileName)
		&& MEDIA_TYPES.includes(media.mimeType) && Number.isInteger(media.bytes) && media.bytes > 0
		&& /^[a-f0-9]{64}$/.test(String(media.sha256 || ''));
}

// Each image is named after the View it belongs to.
export function getDemoViewMedia(manifest, viewUUID) {
	return manifest.media.find((media) => media.fileName.replace(/\.[^.]+$/, '') === viewUUID) || null;
}

function validateManifest(manifest) {
	if ( !manifest || typeof manifest !== 'object' || Array.isArray(manifest)
		|| manifest.profile !== DEMO_PROJECT_PACKAGE_PROFILE || manifest.version !== 1
		|| !/^\d+\.\d+\.\d+$/.test(String(manifest.packageVersion || ''))
		|| !/^[a-z0-9][a-z0-9-]{2,80}$/.test(String(manifest.id || ''))
		|| !manifest.title || typeof manifest.title.de !== 'string' || manifest.title.de.trim() === ''
		|| typeof manifest.title.en !== 'string' || manifest.title.en.trim() === ''
		|| typeof manifest.attribution !== 'string' || manifest.attribution.trim() === ''
		|| !manifest.projectXml || !validateRelativePath(manifest.projectXml.path)
		|| !validateRelativePath(manifest.projectXml.fileName)
		|| !Number.isInteger(manifest.projectXml.bytes) || manifest.projectXml.bytes <= 0 || manifest.projectXml.bytes > DEMO_PROJECT_MAX_BYTES
		|| !/^[a-f0-9]{64}$/.test(String(manifest.projectXml.sha256 || ''))
		|| !Array.isArray(manifest.media) || manifest.media.length === 0 || manifest.media.length > DEMO_PROJECT_MAX_MEDIA
		|| !manifest.media.every(isValidMedia)
		|| new Set(manifest.media.map((media) => media.fileName)).size !== manifest.media.length
		|| manifest.media.reduce((bytes, media) => bytes + media.bytes, 0) > DEMO_PROJECT_MAX_BYTES
		|| !manifest.expectedGraph || !validateRelativePath(manifest.expectedGraph.fixture)
		|| !/^[a-f0-9]{64}$/.test(String(manifest.expectedGraph.fixtureSha256 || ''))
		|| !manifest.expectedUiJourney || !validateRelativePath(manifest.expectedUiJourney.fixture)
		|| !/^[a-f0-9]{64}$/.test(String(manifest.expectedUiJourney.fixtureSha256 || ''))
		|| !Number.isInteger(manifest.generatedAtUnixMs) || manifest.generatedAtUnixMs <= 0
		|| !manifest.license || manifest.license.url !== 'https://creativecommons.org/publicdomain/zero/1.0/'
		|| typeof manifest.license.label !== 'string' || manifest.license.label.trim() === ''
	) throw new DemoProjectPackageError('package_invalid');
}

function parseFixtureJSON(text) {
	try {
		let value = JSON.parse(text);
		if ( !value || typeof value !== 'object' || Array.isArray(value) ) throw new Error('Fixture root must be an object.');
		return value;
	} catch (error) {
		throw new DemoProjectPackageError('package_invalid', error);
	}
}

function canonicalJSON(value) {
	if ( Array.isArray(value) ) return '[' + value.map(canonicalJSON).join(',') + ']';
	if ( value && typeof value === 'object' ) {
		return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJSON(value[key])).join(',') + '}';
	}
	return JSON.stringify(value);
}

function validateExpectedFixtures(manifest, graph, journey) {
	let countKeys = ['languages', 'templates', 'groups', 'tags', 'members', 'texts', 'objects', 'views', 'layers'];
	let identityKeys = ['groups', 'tags', 'texts', 'objects', 'views', 'layers'];
	let identityToCount = {groups: 'groups', tags: 'tags', texts: 'texts', objects: 'objects', views: 'views', layers: 'layers'};
	let embeddedGraph = {
		profile: manifest.expectedGraph.profile,
		counts: manifest.expectedGraph.counts,
		identities: manifest.expectedGraph.identities
	};
	let requiredJourneySteps = ['groups', 'search', 'object', 'layers', 'link', 'preview'];
	let journeySteps = Array.isArray(journey && journey.steps) ? journey.steps : [];
	let journeyIDs = new Set(journeySteps.map((step) => step && step.id));
	let counts = graph && graph.counts;
	let identities = graph && graph.identities;
	let graphShapeValid = counts && identities
		&& canonicalJSON(Object.keys(counts).sort()) === canonicalJSON(countKeys.slice().sort())
		&& canonicalJSON(Object.keys(identities).sort()) === canonicalJSON(identityKeys.slice().sort())
		&& countKeys.every((key) => Number.isInteger(counts[key]) && counts[key] > 0)
		&& identityKeys.every((key) => Array.isArray(identities[key])
			&& identities[key].length === counts[identityToCount[key]]
			&& new Set(identities[key]).size === identities[key].length
			&& identities[key].every((uuid) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(String(uuid))));
	if ( !graph || graph.profile !== 'yenda-demo-expected-graph-v1'
		|| !graphShapeValid
		|| canonicalJSON(graph) !== canonicalJSON(embeddedGraph)
		|| manifest.media.length !== identities.views.length
		|| !identities.views.every((uuid) => getDemoViewMedia(manifest, uuid))
		|| manifest.expectedUiJourney.profile !== 'yenda-demo-expected-ui-journey-v1'
		|| !journey || journey.profile !== manifest.expectedUiJourney.profile
		|| journeySteps.length !== requiredJourneySteps.length
		|| !requiredJourneySteps.every((id) => journeyIDs.has(id))
		|| journeySteps.some((step) => !step || typeof step.expect !== 'string' || step.expect.trim() === '')
	) throw new DemoProjectPackageError('package_invalid');
}

function packageBaseURL(manifestURL) {
	let index = manifestURL.lastIndexOf('/');
	return index >= 0 ? manifestURL.slice(0, index + 1) : '';
}

export async function loadDemoProjectPackage({
	manifestURL=DEMO_PROJECT_PACKAGE_URL,
	fetchFunction=globalThis.fetch,
	cryptoObject=globalThis.crypto,
	FileClass=globalThis.File
}={}) {
	if ( typeof fetchFunction !== 'function' || typeof FileClass !== 'function' ) {
		throw new DemoProjectPackageError('package_unavailable');
	}
	let manifest = await fetchResource(fetchFunction, manifestURL, 'json');
	validateManifest(manifest);
	let baseURL = packageBaseURL(manifestURL);
	let [xmlText, graphText, journeyText, ...encodedMedia] = await Promise.all([
		fetchResource(fetchFunction, baseURL + manifest.projectXml.path),
		fetchResource(fetchFunction, baseURL + manifest.expectedGraph.fixture),
		fetchResource(fetchFunction, baseURL + manifest.expectedUiJourney.fixture),
		...manifest.media.map((media) => fetchResource(fetchFunction, baseURL + media.encodedPath))
	]);
	let encoder = new TextEncoder();
	let xmlBytes = encoder.encode(xmlText);
	let graphBytes = encoder.encode(graphText);
	let journeyBytes = encoder.encode(journeyText);
	if ( xmlBytes.byteLength !== manifest.projectXml.bytes || xmlBytes.byteLength > DEMO_PROJECT_MAX_BYTES
		|| graphBytes.byteLength > DEMO_PROJECT_MAX_BYTES || journeyBytes.byteLength > DEMO_PROJECT_MAX_BYTES
	) throw new DemoProjectPackageError('package_invalid');
	let [xmlHash, graphHash, journeyHash] = await Promise.all([
		sha256(xmlBytes, cryptoObject),
		sha256(graphBytes, cryptoObject),
		sha256(journeyBytes, cryptoObject)
	]);
	if ( xmlHash !== manifest.projectXml.sha256 ) throw new DemoProjectPackageError('integrity_failed');
	if ( graphHash !== manifest.expectedGraph.fixtureSha256 || journeyHash !== manifest.expectedUiJourney.fixtureSha256 ) {
		throw new DemoProjectPackageError('integrity_failed');
	}
	let expectedGraph = parseFixtureJSON(graphText);
	let expectedUiJourney = parseFixtureJSON(journeyText);
	validateExpectedFixtures(manifest, expectedGraph, expectedUiJourney);
	let companionFiles = await Promise.all(manifest.media.map(async (media, index) => {
		let mediaBytes = decodeBase64(encodedMedia[index]);
		if ( mediaBytes.byteLength !== media.bytes || await sha256(mediaBytes, cryptoObject) !== media.sha256 ) {
			throw new DemoProjectPackageError('integrity_failed');
		}
		let file = new FileClass([mediaBytes], media.fileName, {type: media.mimeType, lastModified: manifest.generatedAtUnixMs});
		try { Object.defineProperty(file, 'webkitRelativePath', {value: media.path, configurable: true}); }
		catch (_error) { /* File implementations may expose a fixed empty path; basename lookup remains supported. */ }
		return file;
	}));
	return {manifest, xmlText, companionFiles, expectedGraph, expectedUiJourney};
}
