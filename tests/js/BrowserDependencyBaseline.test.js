import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const packageJson = JSON.parse(readFileSync(repositoryRoot + 'package.json', 'utf8'));
const lockfile = JSON.parse(readFileSync(repositoryRoot + 'package-lock.json', 'utf8'));

const reviewedStableDependencies = {
	'@fastify/deepmerge': '3.2.4',
	'@fortawesome/fontawesome-free': '7.3.1',
	'@mediapipe/tasks-vision': '1.2.2',
	bootstrap: '5.3.8',
	dompurify: '3.5.3',
	elasticlunr: '0.9.5',
	jquery: '4.0.0',
	'jquery-migrate': '4.0.2',
	'jquery-ui': '1.14.2',
	leaflet: '1.9.4',
	'leaflet-control-custom': '1.0.0',
	'leaflet-editable': '1.3.2',
	'leaflet-path-drag': '1.9.5',
	'leaflet-sidebar-v2': '3.2.3',
	mirador: '4.3.0',
	requirejs: '2.3.8',
	'requirejs-domready': '2.0.3',
	'requirejs-text': '2.0.16',
	'split-grid': '1.0.11',
	summernote: '0.9.1',
};

test('browser dependency policy pins the reviewed latest stable releases', () => {
	assert.deepEqual(packageJson.dependencies, reviewedStableDependencies);
	assert.equal(packageJson.dependencies['jquery-migrate'], '4.0.2');
	assert.equal(packageJson.engines.node, '^22.22.2 || ^24.15.0 || >=26.0.0');

	for (const [name, version] of Object.entries(reviewedStableDependencies)) {
		assert.equal(lockfile.packages[`node_modules/${name}`].version, version, `${name} lock version`);
	}
	assert.equal(lockfile.packages['node_modules/jquery-migrate'].version, '4.0.2');
});

test('checked-in browser assets are reproducible from the npm lockfile', () => {
	let result = spawnSync(process.execPath, ['scripts/sync-browser-vendor.mjs', '--check'], {
		cwd: repositoryRoot,
		encoding: 'utf8',
	});
	assert.equal(result.status, 0, result.stderr || result.stdout);

	let mainManifest = JSON.parse(readFileSync(repositoryRoot + 'public/libs/vendor-manifest.json', 'utf8'));
	let previewManifest = JSON.parse(readFileSync(repositoryRoot + 'public/app/previewer/yendapub/js/libs/vendor-manifest.json', 'utf8'));
	assert.deepEqual(mainManifest.packages, reviewedStableDependencies);
	assert.deepEqual(previewManifest, mainManifest);
});

test('Bootstrap 5 and jQuery 4 native APIs replace removed compatibility calls', () => {
	let clientSources = [
		'public/js/gui/LoginDialog.js',
		'public/js/gui/YLBaseTagsControl.js',
		'public/js/gui/YLEditorGUI.js',
		'public/js/gui/views/FlexMetadataEditorView.js',
		'public/app/previewer/yendapub/js/yenda.pub.main.js',
	].map((path) => readFileSync(repositoryRoot + path, 'utf8')).join('\n');

	assert.doesNotMatch(clientSources, /\.(?:modal|toast|tooltip|collapse)\s*\(/);
	assert.doesNotMatch(clientSources, /\.(?:bind|unbind|delegate|undelegate|live|die)\s*\(/);
	assert.match(clientSources, /bootstrap\.Tooltip/);
	assert.match(clientSources, /showModal/);
	assert.match(clientSources, /showToast/);
});

test('Bootstrap 5 compatibility styles preserve the compact metadata editor', () => {
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');

	assert.match(stylesheet, /\.yltextfield-rich \.field-title \{[^}]*color: #212529;[^}]*background-color: transparent;/s);
	assert.match(stylesheet, /\.ylflexmetadatacontrol \.language-widget > div \{[^}]*width: 90px;[^}]*flex-wrap: nowrap;/s);
	assert.match(stylesheet, /\.ylflexmetadatacontrol \.language-widget \.input-group-text,[^{]+\{[^}]*height: 31px;[^}]*background-color: #e9ecef;/s);
	assert.match(stylesheet, /\.ylflexmetadatacontrol \.language-widget \.language-value:disabled,[^{]+\{[^}]*color: #6c757d;[^}]*background-color: #e9ecef;/s);
	assert.match(stylesheet, /button:not\(\[disabled\]\)\.active,[^{]+\{[^}]*color: #173b63;[^}]*background-color: #dce8f3;/s);
});

test('development diagnostics do not add compatibility code to production', () => {
	let controller = readFileSync(repositoryRoot + 'src/Controller/YendaLegacyClientController.php', 'utf8');
	assert.match(controller, /\$debugBrowserScript = '';/);
	assert.match(controller, /\$debugBrowserScript = '<script src="libs\/jquery-migrate\.min\.js"><\/script>';/);
	assert.match(controller, /if \(\$debugAutoLogin !== null\)/);
	assert.match(controller, /<script src="js\/vendor\/SummernoteJQuery4Compat\.js"><\/script>\s*<script src="libs\/summernote\/summernote-bs5\.min\.js"><\/script>/s);

	assert.equal(existsSync(repositoryRoot + 'public/app/previewer/yendapub/js/libs/datatables.min.js'), false);
	assert.equal(existsSync(repositoryRoot + 'public/app/previewer/yendapub/js/libs/popper.min.js'), false);
});
