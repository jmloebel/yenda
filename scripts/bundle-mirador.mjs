import {build, version as esbuildVersion} from 'esbuild';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {relative, resolve} from 'node:path';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Build upstream source, not its precompiled dist: the latter embeds dependency
// versions that need not match our lockfile (notably DOMPurify).
export async function bundleMirador(root, packageJson) {
	const lock = JSON.parse(await readFile(resolve(root, 'package-lock.json'), 'utf8'));
	if (lock.packages['node_modules/mirador']?.version !== packageJson.dependencies.mirador
		|| esbuildVersion !== packageJson.devDependencies.esbuild
		|| lock.packages['node_modules/esbuild']?.version !== esbuildVersion) {
		throw new Error('Mirador/bundler pins do not match the locked build.');
	}
	const result = await build({
		absWorkingDir: root,
		entryPoints: ['node_modules/mirador/src/index.js'],
		outfile: 'public/libs/mirador.min.js',
		bundle: true,
		alias: {deepmerge: './scripts/vendor/mirador-deepmerge.mjs'},
		format: 'iife',
		globalName: 'Mirador',
		platform: 'browser',
		target: ['es2020'],
		loader: {'.js': 'jsx'},
		jsx: 'automatic',
		define: {'process.env.NODE_ENV': '"production"'},
		minify: true,
		legalComments: 'eof',
		sourcemap: 'linked',
		metafile: true,
		write: false,
		logLevel: 'silent',
		banner: {js: '/*! Mirador: Yenda source build; see mirador.LICENSE.txt and mirador-build.json. */'},
	});
	if (result.warnings.length) throw new Error('Mirador build warnings require review.');
	if (Object.values(result.metafile.outputs).some((output) => output.imports.length)) {
		throw new Error('Mirador must be a self-contained browser bundle.');
	}
	const inputPaths = Object.keys(result.metafile.inputs).sort();
	const packages = {};
	const localSources = {};
	for (const input of inputPaths) {
		if (input === 'scripts/vendor/mirador-deepmerge.mjs') {
			localSources[input] = sha256(await readFile(resolve(root, input)));
			continue;
		}
		const path = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
		if (!path || !lock.packages[path] || lock.packages[path].dev) {
			throw new Error(`Untracked or development-only Mirador input: ${input}`);
		}
		if (packages[path]) continue;
		const installed = JSON.parse(await readFile(resolve(root, path, 'package.json'), 'utf8'));
		if (installed.version !== lock.packages[path].version) throw new Error(`Unlocked Mirador dependency: ${path}`);
		packages[path] = {name: installed.name, version: installed.version};
	}
	if (!localSources['scripts/vendor/mirador-deepmerge.mjs']
		|| Object.values(packages).some(value => value.name === 'deepmerge')
		|| !Object.values(packages).some(value => value.name === '@fastify/deepmerge')) {
		throw new Error('Mirador must use the reviewed prototype-safe merge adapter.');
	}
	const sanitizerInputs = inputPaths.filter((path) => /\/dompurify\//.test(path));
	if (sanitizerInputs.length !== 1 || sanitizerInputs[0] !== 'node_modules/dompurify/dist/purify.es.mjs') {
		throw new Error('Mirador must use exactly the root, patched DOMPurify source.');
	}
	const sanitizer = await readFile(resolve(root, sanitizerInputs[0]), 'utf8');
	if (sanitizer.match(/DOMPurify\.version = (['"])([^'"]+)\1/)?.[2] !== packageJson.dependencies.dompurify) {
		throw new Error('Mirador sanitizer source does not match the application pin.');
	}
	const files = new Map(result.outputFiles.map((file) => [relative(root, file.path).replaceAll('\\', '/'), file.contents]));
	const evidence = {
		schemaVersion: 1,
		build: 'scripts/bundle-mirador.mjs',
		upstream: {name: 'mirador', version: packageJson.dependencies.mirador, source: 'src/index.js'},
		esbuild: esbuildVersion,
		files: Object.fromEntries([...files].map(([path, bytes]) => [path, sha256(bytes)])),
		packages: Object.fromEntries(Object.entries(packages).sort(([a], [b]) => a.localeCompare(b, 'en'))),
		localSources,
		sanitizer: {path: sanitizerInputs[0], version: packageJson.dependencies.dompurify, sha256: sha256(sanitizer)},
	};
	files.set('public/libs/mirador-build.json', `${JSON.stringify(evidence, null, 2)}\n`);
	return files;
}
