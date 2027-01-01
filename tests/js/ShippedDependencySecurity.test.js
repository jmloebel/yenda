import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import createDOMPurify from 'dompurify';
import {bundleMirador} from '../../scripts/bundle-mirador.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path) => readFileSync(root + path, 'utf8');
const json = (path) => JSON.parse(read(path));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pkg = json('package.json');
const lock = json('package-lock.json');
const evidence = json('public/libs/mirador-build.json');

test('shipped Mirador records actual locked source inputs and artifact hashes, not upstream bundle assumptions', () => {
	assert.equal(evidence.upstream.version, pkg.dependencies.mirador);
	assert.equal(evidence.esbuild, pkg.devDependencies.esbuild);
	assert.ok(Object.keys(evidence.packages).length > 50);
	for (const [path, dependency] of Object.entries(evidence.packages)) {
		assert.equal(lock.packages[path].version, dependency.version, path);
		assert.notEqual(lock.packages[path].dev, true, path);
		assert.doesNotMatch(dependency.name, /universalviewer|happy-dom|^xmldom$|^tar$/);
	}
	for (const [path, digest] of Object.entries(evidence.files)) assert.equal(hash(read(path)), digest, path);
	assert.equal(evidence.packages['node_modules/dompurify'].version, pkg.dependencies.dompurify);
	assert.notEqual(hash(read('node_modules/mirador/dist/mirador.min.js')), evidence.files['public/libs/mirador.min.js']);
	assert.match(read('public/libs/mirador.min.js'), /DOMPurify/);
});

test('the exact sanitizer source embedded in the viewer preserves benign rich text and rejects unsafe display HTML', () => {
	const map = json('public/libs/mirador.min.js.map');
	const indices = map.sources.flatMap((path, i) => path.includes('/dompurify/') ? [i] : []);
	const sourceMap = json(evidence.sanitizer.path + '.map');
	assert.equal(indices.length, sourceMap.sources.length);
	// esbuild composes DOMPurify's map, preserving its original TypeScript sources.
	for (const i of indices) {
		assert.match(map.sources[i], /^\.\.\/\.\.\/node_modules\/dompurify\/src\/[\w-]+\.ts$/);
		assert.equal(map.sourcesContent[i], read(map.sources[i].slice(6)));
	}
	assert.equal(hash(read(evidence.sanitizer.path)), evidence.sanitizer.sha256);
	assert.equal(evidence.sanitizer.version, '3.5.3');
	const dom = new JSDOM('');
	try {
		const purifier = createDOMPurify(dom.window);
		const benign = '<p><b>Bold</b> <i>italic</i> <u>underlined</u><br><sup>2</sup><sub>3</sub></p>';
		assert.equal(purifier.sanitize(benign), benign);
		const unsafe = '<img src=x onerror="alert(1)"><a href="javascript:alert(1)">link</a><script>alert(1)</script>';
		assert.doesNotMatch(purifier.sanitize(unsafe), /onerror|javascript:|<script/i);
	} finally { dom.window.close(); }
});

test('a stale sanitizer pin fails the actual source build instead of silently shipping embedded old code', async () => {
	await assert.rejects(bundleMirador(root, {...pkg, dependencies: {...pkg.dependencies, dompurify: '3.4.13'}}), /sanitizer source does not match/);
	await assert.rejects(bundleMirador(root, {...pkg, dependencies: {...pkg.dependencies, mirador: '4.1.0'}}), /pins do not match/);
	await assert.rejects(bundleMirador(root, {...pkg, devDependencies: {...pkg.devDependencies, esbuild: '0.25.12'}}), /pins do not match/);
});

test('release security checks include build tools and shipped debug/viewer libraries with no dev omission', () => {
	assert.equal(pkg.scripts['security:check'], 'npm run vendor:check && npm audit --include=dev --audit-level=low');
	assert.match(read('.github/workflows/release-oci.yml'), /npm run security:check/);
	assert.doesNotMatch(read('.github/workflows/release-oci.yml'), /npm audit --omit/);
	for (const name of ['mirador', 'jquery-migrate']) {
		assert.match(pkg.dependencies[name], /^\d+\.\d+\.\d+$/);
		assert.notEqual(lock.packages[`node_modules/${name}`].dev, true);
	}
	assert.match(read('scripts/sync-browser-vendor.mjs'), /Shipped assets require a runtime dependency pin/);
	assert.match(read('Dockerfile'), /COPY scripts\/bundle-mirador.mjs/);
});

test('advisory-affected Universal Viewer stays explicitly isolated from application installs and shipping', () => {
	for (const name of ['universalviewer', 'happy-dom', 'xmldom', 'tar', 'pdfjs-dist']) {
		assert.equal(lock.packages[`node_modules/${name}`], undefined, name);
	}
	assert.equal(json('tests/interop/package.json').dependencies.universalviewer, '4.4.2');
	assert.equal(json('tests/interop/package-lock.json').packages['node_modules/universalviewer'].version, '4.4.2');
	assert.match(pkg.scripts['iiif:viewer-install'], /--prefix tests\/interop --ignore-scripts/);
	assert.equal(pkg.scripts['iiif:viewer-audit'], 'npm audit --prefix tests/interop --audit-level=low');
	assert.match(read('scripts/run-iiif-viewer-interop.mjs'), /join\(harnessRoot, 'node_modules', 'universalviewer', 'dist'\)/);
	assert.match(read('scripts/run-iiif-viewer-interop.mjs'), /const miradorRoot = join\(repositoryRoot, 'public', 'libs'\)/);
	assert.match(read('.dockerignore'), /^tests$/m);
	assert.match(read('.gitignore'), /^\/tests\/interop\/node_modules\/$/m);
	assert.match(read('tests/interop/index.html'), /unresolved dependency advisories/);
});
