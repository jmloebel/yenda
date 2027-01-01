import assert from 'node:assert/strict';
import test from 'node:test';

import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import YLSearchModule from '../../public/js/components/YLSearchModule.js';

function createManager() {
	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 2;
	manager._project = {id: 17, defLang: {languageId: 'de'}};
	manager._serverURL = 'https://legacy.example/api/legacy/';
	manager._username = 'editor';
	manager._password = 'fixture-only-password';
	return manager;
}

function installAjax(handler) {
	globalThis.jQuery = {
		ajax(options) {
			let doneHandler = null;
			let failHandler = null;
			let request = {
				done(callback) {
					doneHandler = callback;
					return request;
				},
				fail(callback) {
					failHandler = callback;
					return request;
				}
			};
			queueMicrotask(() => {
				Promise.resolve().then(() => handler(options)).then(
					(data) => doneHandler(data),
					(error) => failHandler(error)
				);
			});
			return request;
		}
	};
}

function createSearchModule({simpleText = '', fieldText = '', field = 'HIBase.title', language = 'de'} = {}) {
	let module = Object.create(YLSearchModule.prototype);
	let enabledStates = [];
	let focusedModes = [];
	let resultStates = [];
	module._ui = {element: null, taskbarItem: null};
	module._title = 'Suche';
	module._taskbarTitle = 'Suche';
	module._searchSequence = 0;
	module._searchView = {
		getSearchText: () => simpleText,
		getFieldSearchText: () => fieldText,
		getSearchField: () => field,
		getSelectedLanguage: () => language,
		setSearchEnabled: (enabled) => enabledStates.push(enabled),
		focusInput: (mode) => focusedModes.push(mode)
	};
	module._resultsView = {
		prepareElementLoading: () => resultStates.push({state: 'loading'}),
		setContents: (contents) => resultStates.push({state: 'results', contents}),
		setError: () => resultStates.push({state: 'error'})
	};
	return {module, enabledStates, focusedModes, resultStates};
}

test('field search uses the Symfony JSON endpoint and maps legacy quick infos', async () => {
	let manager = createManager();
	let requestOptions = null;
	installAjax((options) => {
		requestOptions = options;
		return [{baseID: 42, uuid: 'result-42', title: 'Treffer', type: 'YLText'}];
	});

	let results = await manager.fieldSearch([' HIBase.title '], [' Treffer '], 'de-AT');

	assert.equal(requestOptions.url, 'https://legacy.example/api/legacy/fieldSearch/project/17/language/de-AT');
	assert.equal(requestOptions.type, 'POST');
	assert.equal(requestOptions.contentType, 'application/json; charset=utf-8');
	assert.equal(requestOptions.dataType, 'json');
	assert.deepEqual(JSON.parse(requestOptions.data), {
		fields: ['HIBase.title'],
		contents: ['Treffer']
	});
	assert.equal(results.length, 1);
	assert.ok(results[0] instanceof YLQuickInfo);
	assert.equal(results[0].baseID, 42);
});

test('field search falls back only when an older service lacks the endpoint', async () => {
	let manager = createManager();
	let fallbackCalls = [];
	manager._fieldSearchLegacyFallback = async (criteria, language) => {
		fallbackCalls.push({criteria, language});
		return ['compatibility-result'];
	};
	installAjax(() => Promise.reject({status: 404}));

	assert.deepEqual(await manager.fieldSearch(['dc.title'], ['Atlas'], 'all'), ['compatibility-result']);
	assert.deepEqual(fallbackCalls, [{
		criteria: [{field: 'dc.title', content: 'Atlas'}],
		language: 'all'
	}]);

	installAjax(() => Promise.reject({status: 500}));
	await assert.rejects(manager.fieldSearch(['dc.title'], ['Atlas'], 'de'), (error) => error.status === 500);
	assert.equal(fallbackCalls.length, 1);
});

test('search workflow preserves legacy field precedence and exposes complete UI states', async () => {
	let calls = [];
	let reportedErrors = [];
	globalThis.YLEditor = {
		manager: {
			fieldSearch: async (...args) => {
				calls.push({method: 'fieldSearch', args});
				return ['field-result'];
			},
			simpleSearch: async (...args) => {
				calls.push({method: 'simpleSearch', args});
				return ['simple-result'];
			}
		},
		gui: {reportError: (error) => reportedErrors.push(error)}
	};
	let {module, enabledStates, focusedModes, resultStates} = createSearchModule({
		simpleText: 'breit',
		fieldText: 'gezielt',
		field: 'dc.title',
		language: 'all'
	});

	await module.runSearch('search');

	assert.deepEqual(calls, [{method: 'fieldSearch', args: [['dc.title'], ['gezielt'], 'all']}]);
	assert.deepEqual(enabledStates, [false, true]);
	assert.deepEqual(focusedModes, ['field']);
	assert.deepEqual(resultStates, [
		{state: 'loading'},
		{state: 'results', contents: ['field-result']}
	]);
	assert.equal(module.title, 'Feldsuche "gezielt"');
	assert.deepEqual(reportedErrors, []);
});

test('search workflow keeps errors visible and ignores stale responses', async () => {
	let resolvers = [];
	let reportedErrors = [];
	globalThis.YLEditor = {
		manager: {
			simpleSearch: () => new Promise((resolve, reject) => resolvers.push({resolve, reject}))
		},
		gui: {reportError: (error) => reportedErrors.push(error)}
	};
	let searchText = 'erste';
	let fixture = createSearchModule({simpleText: searchText});
	fixture.module._searchView.getSearchText = () => searchText;

	let firstSearch = fixture.module.runSearch('simpleSearch');
	searchText = 'zweite';
	let secondSearch = fixture.module.runSearch('simpleSearch');
	resolvers[1].resolve(['zweiter Treffer']);
	await secondSearch;
	resolvers[0].resolve(['veralteter Treffer']);
	await firstSearch;

	assert.deepEqual(fixture.resultStates.filter((entry) => entry.state === 'results'), [
		{state: 'results', contents: ['zweiter Treffer']}
	]);

	searchText = 'fehler';
	let failedSearch = fixture.module.runSearch('simpleSearch');
	let failure = new Error('offline');
	resolvers[2].reject(failure);
	await failedSearch;
	assert.equal(fixture.resultStates.at(-1).state, 'error');
	assert.deepEqual(reportedErrors, [failure]);
});
