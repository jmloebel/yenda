import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLServiceManager from '../../public/js/YLServiceManager.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const firstPartyRoots = [
	join(repositoryRoot, 'public/js'),
	join(repositoryRoot, 'public/app/previewer')
];
const forbiddenJavaSource = /HIRuntime|JOptionPane|ActionEvent|MouseListener|Messages\.getString|\$NON-NLS|Vector<|\bJMenu\b|\bJList\b|JPopupMenu|DropMode/;

function collectRuntimeJavaScript(directory) {
	let files = [];
	for ( let entry of readdirSync(directory, {withFileTypes: true}) ) {
		if ( entry.name === 'libs' || entry.name === 'vendor' ) continue;
		let path = join(directory, entry.name);
		if ( entry.isDirectory() ) files.push(...collectRuntimeJavaScript(path));
		else if ( extname(entry.name) === '.js' && !entry.name.endsWith('.min.js') ) files.push(path);
	}
	return files;
}

test('first-party browser runtime contains no copied Java or Swing implementation fragments', () => {
	let violations = [];
	for ( let file of firstPartyRoots.flatMap(collectRuntimeJavaScript) ) {
		let source = readFileSync(file, 'utf8');
		if ( forbiddenJavaSource.test(source) ) violations.push(file.replace(repositoryRoot, ''));
	}

	assert.deepEqual(violations, []);
});

test('preview and PeTAL URL consumers use the public service-manager boundary', () => {
	let previewSource = readFileSync(join(repositoryRoot, 'public/js/gui/perspective/YLPreviewPerspective.js'), 'utf8');
	let exportSource = readFileSync(join(repositoryRoot, 'public/js/util/PeTALExportBuilder.js'), 'utf8');

	for ( let source of [previewSource, exportSource] ) {
		assert.match(source, /getLegacyAPIBaseURL/);
		assert.doesNotMatch(source, /\._buildLegacyUrl|\._serverURL/);
	}

	let manager = Object.create(YLServiceManager.prototype);
	manager._serverURL = 'https://example.test/custom/api/legacy/';
	assert.equal(manager.getLegacyAPIBaseURL(), 'https://example.test/custom/api/legacy/');
});
