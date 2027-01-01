import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {runInNewContext} from 'node:vm';
import {JSDOM} from 'jsdom';
import test from 'node:test';
import {publicationDOM} from './helpers/publication-dom.js';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const boot = read('public/app/previewer/yendapub/js/yenda.pub.init.js');
const localization = read('public/app/previewer/yenda.previewer.localization.js');
const command = spawnSync('php', ['tests/php/legacy_publication_entry_point.php'], {cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024});
assert.equal(command.status, 0, command.stderr);
const fixture = JSON.parse(command.stdout);

test('real direct and queued exports contain equal unchanged JSON, private offline bootstraps and shared assets', () => {
	const result = spawnSync('php', ['tests/php/legacy_publication_export_contract.php'], {cwd: root, encoding: 'utf8', timeout: 60000});
	assert.equal(result.status, 0, result.stderr || result.stdout);
	for (const [name, passed] of Object.entries(JSON.parse(result.stdout).checks)) assert.equal(passed, true, name);
});

function context(t, url = 'file:///export/offline.html', html = fixture.html) {
	const dom = new JSDOM(html, {url, runScripts: 'outside-only'});
	t.after(() => dom.window.close());
	const win = dom.window;
	win.eval(localization);
	const starts = [], loads = [];
	const pub = {init: (...args) => starts.push(args)};
	win.requirejs = {config() {}, toUrl: path => new URL(path, 'https://example.test/export/yendapub/js/libs/').href};
	win.require = (deps, callback) => {
		assert.ok(!deps.some(dependency => dependency.startsWith('text!')));
		callback({}, {}, {}, {}, {}, {}, pub, ready => ready());
	};
	win.YendaPreviewDataLoader = {load: async path => { loads.push(path); throw new Error('Unexpected data request'); }};
	return {win, pub, starts, loads};
}

test('offline entry preserves exact JSON values and safely contains hostile HTML across streaming boundaries', t => {
	for (const [name, passed] of Object.entries(fixture.checks)) assert.equal(passed, true, name);
	const {win} = context(t);
	assert.equal(win.document.querySelectorAll('script:not([src])').length, 3);
	for (const [name, source] of [['projectdata', fixture.data], ['settings', fixture.settings]]) {
		const node = win.document.getElementById('yendapub-embedded-' + name);
		assert.equal(node.type, 'application/json');
		assert.deepEqual(JSON.parse(node.textContent), JSON.parse(source));
		assert.doesNotMatch(node.textContent, /[<>&]/);
	}
	assert.equal(win.injected, undefined);
	assert.equal(win.document.querySelector('script:not([src]):not([type="application/json"])'), null);
});

test('file startup parses embedded data without XHR and releases raw data nodes', t => {
	const {win, pub, starts, loads} = context(t);
	win.eval(boot);
	assert.equal(starts.length, 1);
	assert.deepEqual(JSON.parse(JSON.stringify(starts[0][1])), JSON.parse(fixture.data));
	assert.deepEqual(JSON.parse(JSON.stringify(pub.settings)), JSON.parse(fixture.settings));
	assert.deepEqual(loads, []);
	assert.equal(win.document.getElementById('yendapub-embedded-projectdata'), null);
	assert.equal(win.document.getElementById('yendapub-embedded-settings'), null);
});

test('local index redirects before dependencies or XHR and preserves encoded paths, query and hash', () => {
	let target;
	const href = 'file:///tmp/a%20b/index.html?lang=en#layer-123';
	runInNewContext(boot, {URL, window: {location: {...new URL(href), protocol: 'file:', pathname: '/tmp/a%20b/index.html', href, search: '?lang=en', hash: '#layer-123', replace: url => {target = url;}}}});
	assert.equal(target, 'file:///tmp/a%20b/offline.html?lang=en#layer-123');
});

test('missing, malformed or non-object embedded data fails visibly without falling back to network', t => {
	for (const value of [null, '{', 'null', '[]']) {
		const {win, starts, loads} = context(t);
		const element = win.document.getElementById('yendapub-embedded-projectdata');
		if (value === null) element.remove(); else element.textContent = value;
		win.eval(boot);
		assert.equal(starts.length, 0);
		assert.deepEqual(loads, []);
		assert.match(win.document.querySelector('[role="alert"]').textContent, /offline.html/);
	}
});

test('HTTP ignores embedded snapshots and honors current JSON settings and data', async t => {
	const {win, pub, starts, loads} = context(t, 'https://example.test/export/index.html');
	win.YendaPreviewDataLoader.load = async path => {
		loads.push(path);
		return JSON.stringify(loads.length === 1 ? {datafile: '../../../custom.json', groupmenu: [42]} : {items: {}, current: true});
	};
	win.eval(boot);
	await new Promise(resolve => setImmediate(resolve));
	assert.deepEqual(loads, ['yendapub.settings.json', 'https://example.test/export/custom.json']);
	assert.equal(starts[0][1].current, true);
	assert.equal(pub.settings.groupmenu[0], 42);
});

test('HTTP network/parse and AMD failures render actionable localized errors', async t => {
	for (const failure of ['network', 'parse', 'module', 'loader']) {
		const {win, starts} = context(t, 'https://example.test/export/index.html');
		if (failure === 'parse') win.YendaPreviewDataLoader.load = async () => '{';
		if (failure === 'module') win.require = (deps, ready, fail) => fail(new Error('Module failed'));
		if (failure === 'loader') delete win.YendaPreviewDataLoader;
		win.eval(boot);
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(starts.length, 0);
		assert.ok(win.document.querySelector('[role="alert"] p').textContent.length > 30);
	}
});

test('bundled offline worker executes the same search implementation without importScripts', t => {
	const {win} = context(t);
	const source = JSON.parse(win.document.getElementById('yendapub-embedded-search-worker').textContent);
	let receive, result;
	const worker = {console: {log() {}, warn() {}}, importScripts() { throw new Error('Unexpected network import'); },
		self: {addEventListener: (type, fn) => {receive = fn;}, postMessage: value => {result = value;}}};
	runInNewContext(source, worker);
	const data = {items: {text: {id: 7, base: 'YLText', metadata: [{language: 'de', contents: [{key: 'HIBase.title', value: 'Amphora'}]}]}}, groups: [], templates: {}, languages: ['de', 'en']};
	receive({data});
	assert.equal(worker.elasticlunr.Index.load(result.store.de).search('Amphora')[0].ref, '7');
	assert.ok(result.store.en);
});

test('live preview remains token-scoped and uses the same viewer, not offline snapshots', async t => {
	const {win, pub, starts, loads} = context(t, 'https://example.test/app/previewer/index.html?project=4&token=test-token&lang=en');
	win.YendaPub = pub;
	win.require = (deps, ready) => {
		assert.ok(deps.includes('YendaPub'));
		assert.ok(deps.includes('text!settings'));
		ready({}, {}, {}, {}, {}, {}, pub, {}, '{"datafile":"/api/legacy/publication/4/projectdata.json","base":"/api/legacy/publication/4/img/"}', fn => fn());
	};
	win.YendaPreviewDataLoader.load = async url => {loads.push(url); return '{"items":{},"live":true}';};
	win.console.log = () => {};
	win.eval(read('public/app/previewer/yenda.previewer.init.js'));
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(starts[0][1].live, true);
	assert.equal(starts[0][2], 'en');
	assert.equal(pub.settings.token, 'test-token');
	assert.equal(new URL(loads[0]).searchParams.get('token'), 'test-token');
	assert.ok(win.document.getElementById('yendapub-embedded-projectdata'));
});

test('offline worker uses only the trusted bundled source and releases its Blob and worker', t => {
	const dom = publicationDOM('<script id="yendapub-embedded-search-worker" type="application/json">"trusted release code"</script>');
	t.after(() => dom.window.close());
	dom.reconfigure({url: 'file:///export/offline.html'});
	const win = dom.window, pub = win.YendaPub;
	let source, worker, revoked = [], terminated = 0;
	win.Blob = class {constructor(parts) { source = parts.join(''); }};
	win.URL.createObjectURL = () => 'blob:test-worker';
	win.URL.revokeObjectURL = url => revoked.push(url);
	win.Worker = class {
		constructor(url) { assert.equal(url, 'blob:test-worker'); worker = this; }
		postMessage(data) { this.data = data; }
		terminate() { terminated++; }
	};
	win.elasticlunr = {Index: {load: value => value}};
	pub.data = {items: {untrusted: '</script>not code'}, groups: [], templates: {}, languages: ['de']};
	pub._startSearchWorker();
	assert.equal(source, 'trusted release code');
	assert.equal(worker.data.items.untrusted, '</script>not code');
	assert.equal(win.document.getElementById('yendapub-embedded-search-worker'), null);
	worker.onmessage({data: {store: {de: 'index'}}});
	assert.equal(pub.data.search.de, 'index');
	assert.deepEqual(revoked, ['blob:test-worker']);
	assert.equal(terminated, 1);
});

test('worker rejection leaves navigation intact and reports unavailable search instead of crashing init', async t => {
	const dom = publicationDOM('<div id="navigation">Navigation</div><input id="yendapub-sidebar-searchfield"><div id="yendapub-searchresults"><ul></ul></div>');
	t.after(() => dom.window.close());
	const win = dom.window, pub = win.YendaPub;
	win.Worker = class {constructor() {throw new Error('Blocked by browser policy');}};
	pub.data = {items: {}, groups: [], templates: {}, languages: ['de']};
	pub.t = () => 'Search unavailable';
	assert.doesNotThrow(() => pub._startSearchWorker());
	await new Promise(resolve => win.setTimeout(resolve, 0));
	assert.equal(win.document.getElementById('navigation').textContent, 'Navigation');
	assert.equal(win.document.getElementById('yendapub-sidebar-searchfield').disabled, true);
	assert.equal(win.document.querySelector('[role="status"]').textContent, 'Search unavailable');
});
