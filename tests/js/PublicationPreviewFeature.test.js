import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

import {
	PUBLICATION_PREVIEW_MESSAGE_TYPE,
	PUBLICATION_PREVIEW_STATES,
	getPublicationPreviewPresentation,
	normalizePublicationPreviewMessage
} from '../../public/js/util/PublicationPreviewProtocol.js';
import YLPreviewPerspective from '../../public/js/gui/perspective/YLPreviewPerspective.js';
import YLSettingsPerspective from '../../public/js/gui/perspective/YLSettingsPerspective.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function createPreviewDataLoader() {
	let source = readFileSync(repositoryRoot + 'public/app/previewer/yenda.previewer.data-loader.js', 'utf8');
	let context = {window: {}};
	runInNewContext(source, context);
	return context.window.YendaPreviewDataLoader;
}

test('Symfony restores Java project-version and publication-token upgrade semantics', () => {
	let command = spawnSync('php', ['tests/php/legacy_project_upgrade.php'], {
		cwd: repositoryRoot,
		encoding: 'utf8'
	});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Project upgrade check failed.');

	let results = JSON.parse(command.stdout);
	assert.deepEqual(
		Object.entries(results).filter(([, passed]) => passed !== true),
		[]
	);
});

test('preview bridge accepts only the active project and load session', () => {
	let message = normalizePublicationPreviewMessage({
		type: PUBLICATION_PREVIEW_MESSAGE_TYPE,
		status: PUBLICATION_PREVIEW_STATES.READY,
		projectId: 17,
		session: '4',
		message: ' Publikation ist bereit. '
	}, 17, '4');

	assert.deepEqual(message, {
		status: PUBLICATION_PREVIEW_STATES.READY,
		projectID: 17,
		session: '4',
		message: 'Publikation ist bereit.'
	});
	assert.equal(normalizePublicationPreviewMessage({...message, type: 'unknown'}, 17, '4'), null);
	assert.equal(normalizePublicationPreviewMessage({
		type: PUBLICATION_PREVIEW_MESSAGE_TYPE,
		status: PUBLICATION_PREVIEW_STATES.READY,
		projectId: 18,
		session: '4'
	}, 17, '4'), null);
	assert.equal(normalizePublicationPreviewMessage({
		type: PUBLICATION_PREVIEW_MESSAGE_TYPE,
		status: PUBLICATION_PREVIEW_STATES.READY,
		projectId: 17,
		session: 'stale'
	}, 17, '4'), null);
});

test('preview state copy covers setup, loading, ready and actionable errors', () => {
	for ( let state of Object.values(PUBLICATION_PREVIEW_STATES) ) {
		let presentation = getPublicationPreviewPresentation(state);
		assert.ok(presentation.label.length > 0);
		assert.ok(presentation.title.length > 0);
		assert.ok(presentation.icon.startsWith('fas '));
	}

	let failure = getPublicationPreviewPresentation(PUBLICATION_PREVIEW_STATES.ERROR, 'Server nicht erreichbar.');
	assert.equal(failure.detail, 'Server nicht erreichbar.');
});

test('preview reloads when its project token changes while the perspective is hidden', () => {
	let starts = [];
	let preview = Object.create(YLPreviewPerspective.prototype);
	preview._project = {id: 17};
	preview._previewState = PUBLICATION_PREVIEW_STATES.READY;
	preview._currentPreviewBaseURL = 'https://example.test/preview?project=17&token=old';
	preview._renderProjectContext = () => {};
	preview._getPreviewURL = () => 'https://example.test/preview?project=17&token=new';
	preview._startPreviewLoad = (forceReload) => starts.push(forceReload);

	preview._applyProjectContext(false);

	assert.deepEqual(starts, [false]);
	preview._currentPreviewBaseURL = preview._getPreviewURL();
	preview._applyProjectContext(false);
	assert.deepEqual(starts, [false]);
});

test('large publication data loads independently of the RequireJS module timeout', async () => {
	let requests = [];
	let progress = [];
	class FakeXMLHttpRequest {
		constructor() {
			this.headers = {};
			this.status = 0;
			this.responseText = '';
			requests.push(this);
		}

		open(method, url, asynchronous) {
			this.method = method;
			this.url = url;
			this.asynchronous = asynchronous;
		}

		setRequestHeader(name, value) {
			this.headers[name] = value;
		}

		send() {
			this.sent = true;
		}
	}

	let loader = createPreviewDataLoader();
	let loading = loader.load('/api/legacy/publication/2/projectdata.json?token=redacted', {
		XMLHttpRequest: FakeXMLHttpRequest,
		onProgress: (state) => progress.push(state)
	});
	let request = requests[0];

	assert.equal(loader.DEFAULT_TIMEOUT_MS, 600000);
	assert.equal(request.timeout, 600000);
	assert.equal(request.method, 'GET');
	assert.equal(request.asynchronous, true);
	assert.equal(request.headers.Accept, 'application/json');
	assert.equal(request.sent, true);

	request.onprogress({loaded: 5242880, total: 52428800, lengthComputable: true});
	request.status = 200;
	request.responseText = '{"title":"large project"}';
	request.onload();

	assert.equal(await loading, '{"title":"large project"}');
	assert.deepEqual(JSON.parse(JSON.stringify(progress)), [
		{loaded: 5242880, total: 52428800, lengthComputable: true}
	]);

	let bootstrap = readFileSync(repositoryRoot + 'public/app/previewer/yenda.previewer.init.js', 'utf8');
	let entry = readFileSync(repositoryRoot + 'public/app/previewer/index.html', 'utf8');
	let perspective = readFileSync(repositoryRoot + 'public/js/gui/perspective/YLPreviewPerspective.js', 'utf8');
	assert.match(entry, /yenda\.previewer\.data-loader\.js[\s\S]*yenda\.previewer\.init\.js/);
	assert.match(bootstrap, /YendaPreviewDataLoader\.load\(YendaPub\.settings\.datafile/);
	assert.doesNotMatch(bootstrap, /require\(\['text!'\s*\+\s*YendaPub\.settings\.datafile/);
	assert.match(perspective, /PREVIEW_LOAD_TIMEOUT_MS = 10 \* 60 \* 1000/);
});

test('publication data loader exposes actionable HTTP and timeout failures', async () => {
	let requests = [];
	class FakeXMLHttpRequest {
		constructor() {
			this.status = 0;
			requests.push(this);
		}

		open() {}
		setRequestHeader() {}
		send() {}
	}

	let loader = createPreviewDataLoader();
	let forbidden = loader.load('/forbidden', {XMLHttpRequest: FakeXMLHttpRequest});
	requests[0].status = 403;
	requests[0].onload();
	await assert.rejects(forbidden, (error) => error.code === 'http' && error.status === 403);

	let timeout = loader.load('/slow', {XMLHttpRequest: FakeXMLHttpRequest});
	requests[1].ontimeout();
	await assert.rejects(timeout, (error) => error.code === 'timeout' && error.status === 0);
});

test('settings panel remount preserves long-lived control handlers', () => {
	let calls = [];
	let panel = {id: 'exports'};
	let perspective = Object.create(YLSettingsPerspective.prototype);
	perspective._ui = {
		sectionHost: {
			children() {
				calls.push('children');
				return {detach: () => calls.push('detach')};
			},
			append(entry) {
				calls.push(['append', entry]);
			}
		}
	};

	perspective._mountSectionPanel(panel);

	assert.deepEqual(calls, ['children', 'detach', ['append', panel]]);
});
