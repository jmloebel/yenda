import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const sourceRoot = path.join(repositoryRoot, 'src');

async function listPhpFiles(directory) {
	let entries = await readdir(directory, {withFileTypes: true});
	let files = [];
	for ( let entry of entries ) {
		let entryPath = path.join(directory, entry.name);
		if ( entry.isDirectory() ) files.push(...await listPhpFiles(entryPath));
		else if ( entry.isFile() && entry.name.endsWith('.php') ) files.push(entryPath);
	}
	return files;
}

test('App namespace declarations and imports match PSR-4 source-path casing exactly', async () => {
	let phpFiles = await listPhpFiles(sourceRoot);
	let relativeSourcePaths = new Set(phpFiles.map((file) => path.relative(repositoryRoot, file).split(path.sep).join('/')));
	let declarationMismatches = [];
	let mismatches = [];

	for ( let phpFile of phpFiles ) {
		let source = await readFile(phpFile, 'utf8');
		let relativeDirectory = path.relative(sourceRoot, path.dirname(phpFile)).split(path.sep).filter(Boolean);
		let expectedNamespace = ['App', ...relativeDirectory].join('\\');
		let namespace = source.match(/^namespace\s+(App(?:\\[A-Za-z0-9_]+)*)\s*;/m)?.[1] || '';
		let expectedClass = path.basename(phpFile, '.php');
		let declaredSymbols = [...source.matchAll(/\b(?:class|interface|trait|enum)\s+([A-Za-z0-9_]+)/g)].map((match) => match[1]);
		if ( namespace !== expectedNamespace || !declaredSymbols.includes(expectedClass) ) {
			declarationMismatches.push(
				`${path.relative(repositoryRoot, phpFile)} declares namespace ${namespace || '(missing)'} and symbols ${declaredSymbols.join(', ') || '(none)'}; expected ${expectedNamespace}\\${expectedClass}`
			);
		}

		for ( let match of source.matchAll(/^use\s+(App\\[A-Za-z0-9_\\]+)(?:\s+as\s+[A-Za-z0-9_]+)?\s*;/gm) ) {
			let importedClass = match[1];
			let expectedPath = 'src/' + importedClass.substring('App\\'.length).replaceAll('\\', '/') + '.php';
			if ( !relativeSourcePaths.has(expectedPath) ) {
				let line = source.substring(0, match.index).split('\n').length;
				mismatches.push(`${path.relative(repositoryRoot, phpFile)}:${line} imports ${importedClass}, expected exact path ${expectedPath}`);
			}
		}
	}

	assert.deepEqual(declarationMismatches, []);
	assert.deepEqual(mismatches, []);
});
