#!/usr/bin/env node

import { constants } from 'node:fs';
import { access, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleMirador } from './bundle-mirador.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checkOnly = process.argv.includes('--check');
const packageJson = JSON.parse(await readFile(resolve(projectRoot, 'package.json'), 'utf8'));
const previewRoot = 'public/app/previewer/yendapub/js/libs';

const managedRoots = [
	'public/libs/fontawesome',
	'public/libs/images',
	'public/libs/leaflet',
	'public/libs/mediapipe',
	'public/libs/summernote',
	`${previewRoot}/fontawesome`,
	`${previewRoot}/leaflet`,
];

const obsoletePaths = [
	'public/img/icons/.DS_Store',
	'public/libs/.DS_Store',
	'public/libs/bootstrap-4.4.1',
	'public/libs/jquery-3.4.1.min.js',
	'public/libs/jquery-ui-1.12.1.custom',
	'public/libs/summernote-0.8.16',
	`${previewRoot}/bootstrap.bundle.js`,
	`${previewRoot}/bootstrap.bundle.js.map`,
	`${previewRoot}/bootstrap.min.js`,
	`${previewRoot}/bootstrap.min.js.map`,
	`${previewRoot}/datatables.min.css`,
	`${previewRoot}/datatables.min.js`,
	`${previewRoot}/elasticlunr.min.js.css`,
	`${previewRoot}/popper.min.js`,
];

const copies = new Map();
const generated = new Map();

function copy(source, destination) {
	const name = source.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1];
	if (!name || !packageJson.dependencies[name]) {
		throw new Error(`Shipped assets require a runtime dependency pin: ${source}`);
	}
	copies.set(destination, source);
}

function copyBoth(source, mainDestination, previewDestination) {
	copy(source, mainDestination);
	copy(source, previewDestination);
}

copy('node_modules/jquery/dist/jquery.min.js', 'public/libs/jquery.min.js');
copy('node_modules/jquery-migrate/dist/jquery-migrate.min.js', 'public/libs/jquery-migrate.min.js');
copy('node_modules/jquery-ui/dist/jquery-ui.min.js', 'public/libs/jquery-ui.min.js');
copy('node_modules/bootstrap/dist/css/bootstrap.min.css', 'public/libs/bootstrap.min.css');
copy('node_modules/bootstrap/dist/css/bootstrap.min.css.map', 'public/libs/bootstrap.min.css.map');
copy('node_modules/bootstrap/dist/js/bootstrap.bundle.min.js', 'public/libs/bootstrap.bundle.min.js');
copy('node_modules/bootstrap/dist/js/bootstrap.bundle.min.js.map', 'public/libs/bootstrap.bundle.min.js.map');
copy('node_modules/split-grid/dist/split-grid.min.js', 'public/libs/split-grid.min.js');
copy('node_modules/split-grid/dist/split-grid.min.js.map', 'public/libs/split-grid.min.js.map');
for (const [path, bytes] of await bundleMirador(projectRoot, packageJson)) generated.set(path, bytes);
copy('node_modules/mirador/LICENSE', 'public/libs/mirador.LICENSE.txt');
copy('node_modules/@fastify/deepmerge/LICENSE', 'public/libs/mirador-merge.LICENSE.txt');

const jqueryUiCssOrder = [
	'core.css',
	'accordion.css',
	'autocomplete.css',
	'button.css',
	'checkboxradio.css',
	'controlgroup.css',
	'datepicker.css',
	'dialog.css',
	'draggable.css',
	'menu.css',
	'progressbar.css',
	'resizable.css',
	'selectable.css',
	'selectmenu.css',
	'sortable.css',
	'slider.css',
	'spinner.css',
	'tabs.css',
	'tooltip.css',
	'theme.css',
];
const jqueryUiCss = (
	await Promise.all(
		jqueryUiCssOrder.map((file) => readFile(resolve(projectRoot, 'node_modules/jquery-ui/themes/base', file), 'utf8')),
	)
).join('\n');
generated.set('public/libs/jquery-ui.min.css', jqueryUiCss);

for (const image of await listFiles('node_modules/jquery-ui/themes/base/images')) {
	copy(`node_modules/jquery-ui/themes/base/images/${image}`, `public/libs/images/${image}`);
}

for (const file of [
	'summernote-bs5.min.css',
	'summernote-bs5.min.js',
	'lang/summernote-de-DE.min.js',
	'font/summernote.eot',
	'font/summernote.ttf',
	'font/summernote.woff',
	'font/summernote.woff2',
]) {
	copy(`node_modules/summernote/dist/${file}`, `public/libs/summernote/${file}`);
}

for (const destinationRoot of ['public/libs/fontawesome', `${previewRoot}/fontawesome`]) {
	copy('node_modules/@fortawesome/fontawesome-free/LICENSE.txt', `${destinationRoot}/LICENSE.txt`);
	for (const file of ['all.min.css', 'v4-shims.min.css', 'v5-font-face.min.css']) {
		copy(`node_modules/@fortawesome/fontawesome-free/css/${file}`, `${destinationRoot}/css/${file}`);
	}
	for (const file of await listFiles('node_modules/@fortawesome/fontawesome-free/webfonts')) {
		copy(`node_modules/@fortawesome/fontawesome-free/webfonts/${file}`, `${destinationRoot}/webfonts/${file}`);
	}
}

const leafletDistFiles = await listFiles('node_modules/leaflet/dist');
for (const file of leafletDistFiles) {
	copyBoth(
		`node_modules/leaflet/dist/${file}`,
		`public/libs/leaflet/${file}`,
		`${previewRoot}/leaflet/${file}`,
	);
}
copy('node_modules/leaflet-editable/src/Leaflet.Editable.js', 'public/libs/leaflet/plugins/leaflet.editable.js');
copy('node_modules/leaflet-path-drag/dist/index.js', 'public/libs/leaflet/plugins/path.drag.js');
copy('node_modules/leaflet-control-custom/Leaflet.Control.Custom.js', 'public/libs/leaflet/plugins/leaflet.control.custom.js');
copy('node_modules/leaflet-control-custom/Leaflet.Control.Custom.js', `${previewRoot}/leaflet/plugins/custom/Leaflet.Control.Custom.js`);
copy('node_modules/leaflet-sidebar-v2/LICENSE', `${previewRoot}/leaflet/plugins/sidebar/LICENSE`);
copy('node_modules/leaflet-sidebar-v2/css/leaflet-sidebar.min.css', `${previewRoot}/leaflet/plugins/sidebar/css/leaflet-sidebar.min.css`);
copy('node_modules/leaflet-sidebar-v2/js/leaflet-sidebar.min.js', `${previewRoot}/leaflet/plugins/sidebar/js/leaflet-sidebar.min.js`);

for (const file of ['vision_bundle.mjs', 'vision_bundle.mjs.map']) {
	copy(`node_modules/@mediapipe/tasks-vision/${file}`, `public/libs/mediapipe/${file}`);
}
for (const file of await listFiles('node_modules/@mediapipe/tasks-vision/wasm')) {
	let source = `node_modules/@mediapipe/tasks-vision/wasm/${file}`;
	let destination = `public/libs/mediapipe/wasm/${file}`;
	if ( file.endsWith('.js') ) {
		let content = await readFile(resolve(projectRoot, source), 'utf8');
		generated.set(destination, normalizeGeneratedText(content));
	} else {
		copy(source, destination);
	}
}

copy('node_modules/jquery/dist/jquery.min.js', `${previewRoot}/jquery.min.js`);
copy('node_modules/dompurify/dist/purify.min.js', `${previewRoot}/purify.min.js`);
copy('node_modules/dompurify/dist/purify.min.js.map', `${previewRoot}/purify.min.js.map`);
copy('node_modules/dompurify/LICENSE', `${previewRoot}/dompurify.LICENSE.txt`);
copy('node_modules/bootstrap/dist/css/bootstrap.min.css', `${previewRoot}/bootstrap.min.css`);
copy('node_modules/bootstrap/dist/css/bootstrap.min.css.map', `${previewRoot}/bootstrap.min.css.map`);
copy('node_modules/bootstrap/dist/js/bootstrap.bundle.min.js', `${previewRoot}/bootstrap.bundle.min.js`);
copy('node_modules/bootstrap/dist/js/bootstrap.bundle.min.js.map', `${previewRoot}/bootstrap.bundle.min.js.map`);
copy('node_modules/requirejs/require.js', `${previewRoot}/require.js`);
copy('node_modules/requirejs-text/text.js', `${previewRoot}/text.js`);
copy('node_modules/requirejs-domready/domReady.js', `${previewRoot}/domReady.js`);
copy('node_modules/elasticlunr/elasticlunr.min.js', `${previewRoot}/elasticlunr.min.js`);

const runtimePackages = Object.fromEntries(
	Object.entries(packageJson.dependencies).sort(([left], [right]) => left.localeCompare(right)),
);
const manifest = `${JSON.stringify({
	schemaVersion: 1,
	generatedBy: 'npm run vendor:sync',
	packages: runtimePackages,
}, null, 2)}\n`;
generated.set('public/libs/vendor-manifest.json', manifest);
generated.set(`${previewRoot}/vendor-manifest.json`, manifest);

if (checkOnly) {
	await checkVendorTree();
} else {
	await syncVendorTree();
}

async function listFiles(directory) {
	const absoluteDirectory = resolve(projectRoot, directory);
	const entries = await readdir(absoluteDirectory, { withFileTypes: true });
	const files = [];

	for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
		const relativePath = entry.name;
		if (entry.isDirectory()) {
			for (const nestedFile of await listFiles(`${directory}/${entry.name}`)) {
				files.push(`${relativePath}/${nestedFile}`);
			}
		} else if (entry.isFile()) {
			files.push(relativePath);
		}
	}

	return files;
}

function normalizeGeneratedText(content) {
	return content.replace(/[ \t]+$/gm, '').replace(/\n+$/, '\n');
}

async function pathExists(path) {
	try {
		await access(resolve(projectRoot, path), constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

async function syncVendorTree() {
	for (const path of [...managedRoots, ...obsoletePaths]) {
		await rm(resolve(projectRoot, path), { recursive: true, force: true });
	}

	for (const [destination, source] of copies) {
		const content = await readFile(resolve(projectRoot, source));
		await write(destination, content);
	}

	for (const [destination, content] of generated) {
		await write(destination, content);
	}

	console.log(`Synchronized ${copies.size + generated.size} browser vendor files.`);
}

async function checkVendorTree() {
	const problems = [];

	for (const path of obsoletePaths) {
		if (await pathExists(path)) {
			problems.push(`obsolete path remains: ${path}`);
		}
	}

	for (const [destination, source] of copies) {
		await compare(destination, await readFile(resolve(projectRoot, source)), problems);
	}

	for (const [destination, content] of generated) {
		await compare(destination, Buffer.from(content), problems);
	}

	const expected = new Set([...copies.keys(), ...generated.keys()]);
	for (const root of managedRoots) {
		if (!(await pathExists(root))) {
			continue;
		}
		for (const file of await listFiles(root)) {
			const path = `${root}/${file}`;
			if (!expected.has(path)) {
				problems.push(`unexpected managed file: ${path}`);
			}
		}
	}

	if (problems.length > 0) {
		console.error('Browser vendor assets are out of sync:');
		for (const problem of problems) {
			console.error(`- ${problem}`);
		}
		console.error('Run npm run vendor:sync and commit the result.');
		process.exitCode = 1;
		return;
	}

	console.log(`Verified ${copies.size + generated.size} browser vendor files.`);
}

async function compare(destination, expected, problems) {
	try {
		const actual = await readFile(resolve(projectRoot, destination));
		if (!actual.equals(expected)) {
			problems.push(`content differs: ${destination}`);
		}
	} catch (error) {
		if (error.code === 'ENOENT') {
			problems.push(`missing file: ${destination}`);
			return;
		}
		throw error;
	}
}

async function write(destination, content) {
	const absoluteDestination = resolve(projectRoot, destination);
	await mkdir(dirname(absoluteDestination), { recursive: true });
	await writeFile(absoluteDestination, content);
}
