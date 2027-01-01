import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLQuickInfo from '../../public/js/model/YLQuickInfo.js';
import YLServiceManager from '../../public/js/YLServiceManager.js';
import YLSearchModule from '../../public/js/components/YLSearchModule.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

test('production releases keep disposable research indexes in shared storage', () => {
	
	
	let services = readFileSync(new URL('../../config/services.yaml', import.meta.url), 'utf8');
	
	
	
	assert.match(services, /env\(YENDA_RESEARCH_SEARCH_DIR\)/);
});

test('research search is paginated, faceted, trash-safe, incrementally maintained, and self-healing', () => {
	let command = spawnSync('php', ['tests/php/research_search_contract.php'], {cwd: repositoryRoot, encoding: 'utf8'});
	assert.equal(command.status, 0, command.stderr || command.stdout || 'Research-search HTTP contract failed.');
	let audit = JSON.parse(command.stdout);
	let {responses, ids} = audit;

	for ( let response of Object.values(responses) ) {
		assert.equal(response.status, 200);
		assert.match(response.cacheControl, /no-store/);
	}
	assert.equal(responses.firstPage.body.total, 45);
	assert.equal(responses.firstPage.body.page, 1);
	assert.equal(responses.firstPage.body.pageCount, 3);
	assert.equal(responses.firstPage.body.results.length, 20);
	assert.equal(responses.secondPage.body.page, 2);
	assert.equal(responses.secondPage.body.results.length, 20);
	assert.equal(new Set([
		...responses.firstPage.body.results.map((entry) => entry.baseID),
		...responses.secondPage.body.results.map((entry) => entry.baseID)
	]).size, 40);

	let urlFacet = responses.firstPage.body.facets.types.find((facet) => facet.value === 'HIURL');
	assert.equal(urlFacet.count, 45);
	assert.equal(responses.groupFilter.body.total, 45);
	assert.deepEqual(responses.groupFilter.body.results.map((entry) => entry.type), Array(45).fill('HIURL'));
	assert.equal(responses.tagFilter.body.total, 3);
	assert.deepEqual(responses.fieldSearch.body.results.map((entry) => entry.baseID), [ids.firstURLID]);
	assert.equal(responses.trashSearch.body.total, 0);
	assert.equal(responses.recovered.body.total, 1);
	assert.deepEqual(responses.incrementallyRefreshed.body.results.map((entry) => entry.baseID), [ids.firstURLID]);
	assert.equal(responses.groupFilterAfterMembership.body.total, 44);
	assert.ok(!responses.groupFilterAfterMembership.body.results.some((entry) => entry.baseID === ids.firstURLID));
	assert.deepEqual(responses.selfHealed.body.results.map((entry) => entry.baseID), [ids.firstURLID]);
	assert.equal(audit.maintenance.contentMutation.status, 200);
	assert.equal(audit.maintenance.membershipMutation.status, 200);
	assert.equal(audit.maintenance.content.mode, 'incremental');
	assert.equal(audit.maintenance.content.reloadedDocuments, 1);
	assert.equal(audit.maintenance.membership.mode, 'incremental');
	assert.ok(audit.maintenance.membership.reloadedDocuments < responses.firstPage.body.index.documentCount);
	assert.equal(audit.maintenance.builtAtPreserved, true);
	assert.equal(audit.maintenance.updatedAtAdvanced, true);
	assert.equal(audit.maintenance.storedMode, 'incremental');
	assert.deepEqual(responses.firstPage.body.facets.languages.map((facet) => facet.value), ['de', 'en']);
	assert.deepEqual(responses.firstPage.body.facets.languages.map((facet) => facet.count), [45, 45]);

	let snippet = responses.firstPage.body.results[0].match.snippet;
	assert.equal(typeof snippet.before, 'string');
	assert.equal(snippet.text.toLowerCase(), 'amphora');
	assert.equal(typeof snippet.after, 'string');
	assert.ok(!JSON.stringify(snippet).includes('<mark'));
	assert.equal(audit.indexCreated, true);
});

test('service manager sends bounded criteria and maps highlighted quick infos', async () => {
	let manager = Object.create(YLServiceManager.prototype);
	manager._state = 2;
	manager._project = {id: 17, defLang: {languageId: 'de'}};
	manager._serverURL = 'https://example.test/api/legacy/';
	manager._username = 'researcher';
	manager._password = 'fixture-only-password';
	let options = null;
	globalThis.jQuery = {
		ajax(requestOptions) {
			options = requestOptions;
			let request = {
				done(callback) { queueMicrotask(() => callback({total: 1, page: 1, pageCount: 1, facets: {}, results: [{baseID: 9, uuid: 'u9', title: 'Amphora', type: 'HIURL', match: {snippet: {before: '', text: 'Amphora', after: ''}}}]})); return request; },
				fail() { return request; }
			};
			return request;
		}
	};

	let response = await manager.researchSearch({q: ' amphora ', language: 'all', types: ['HIURL'], page: 3, pageSize: 400});
	let payload = JSON.parse(options.data);
	assert.equal(options.url, 'https://example.test/api/legacy/researchSearch/project/17');
	assert.equal(options.type, 'POST');
	assert.equal(payload.q, 'amphora');
	assert.equal(payload.pageSize, 80);
	assert.deepEqual(payload.types, ['HIURL']);
	assert.ok(response.results[0] instanceof YLQuickInfo);
	assert.equal(response.results[0].match.snippet.text, 'Amphora');
	assert.equal(manager._isUnsupportedResearchSearchEndpoint({status: 404}), true);
	assert.equal(manager._isUnsupportedResearchSearchEndpoint({status: 401}), false);
});

test('search module combines criteria and facets, paginates, and falls back only for an unavailable modern route', async () => {
	let requests = [];
	let facetUpdates = [];
	let resultUpdates = [];
	let legacyCalls = [];
	let manager = {
		researchSearch: async (criteria) => {
			requests.push(criteria);
			return {page: criteria.page, pageCount: 4, total: 73, facets: {types: [{value: 'HIURL', count: 73}]}, results: ['page-result']};
		},
		_isUnsupportedResearchSearchEndpoint: YLServiceManager.prototype._isUnsupportedResearchSearchEndpoint,
		simpleSearch: async (...args) => { legacyCalls.push(args); return ['legacy-result']; },
		fieldSearch: async () => []
	};
	globalThis.YLEditor = {manager, gui: {reportError() {}}};
	let module = Object.create(YLSearchModule.prototype);
	Object.assign(module, {
		_ui: {element: null, taskbarItem: null},
		_title: 'Suche',
		_taskbarTitle: 'Suche',
		_searchSequence: 0,
		_lastSearchAction: 'search',
		_hasExecutedSearch: false,
		_currentPage: 1,
		_searchView: {
			getSearchText: () => 'amphora', getFieldSearchText: () => '', getSearchField: () => 'id', getSelectedLanguage: () => 'all',
			getFilters: () => ({types: ['HIURL'], groups: [4], tags: [8]}),
			setSearchEnabled() {}, focusInput() {}, setFacets: (facets) => facetUpdates.push(facets)
		},
		_resultsView: {
			prepareElementLoading() {}, setSearchResponse: (response) => resultUpdates.push(response), setContents() {}, setError() {}
		}
	});

	await module.runSearch('search', {page: 3});
	assert.deepEqual(requests, [{q: 'amphora', field: '', language: 'all', types: ['HIURL'], groups: [4], tags: [8], page: 3, pageSize: 40}]);
	assert.equal(module._currentPage, 3);
	assert.equal(facetUpdates.length, 1);
	assert.equal(resultUpdates.length, 1);
	assert.deepEqual(legacyCalls, []);

	manager.researchSearch = async () => { throw {status: 404}; };
	await module.runSearch('simpleSearch', {page: 1});
	assert.deepEqual(legacyCalls, [['amphora', 'all']]);
	manager.researchSearch = async () => { throw {status: 401}; };
	let reports = [];
	globalThis.YLEditor.gui.reportError = (error) => reports.push(error);
	assert.equal(await module.runSearch('simpleSearch'), false);
	assert.equal(reports[0].status, 401);
});

test('language facet counts are visible, localized, interactive, and idle guidance is absent', () => {
	let viewSource = readFileSync(new URL('../../public/js/gui/views/SearchView.js', import.meta.url), 'utf8');
	let moduleSource = readFileSync(new URL('../../public/js/components/YLSearchModule.js', import.meta.url), 'utf8');
	let localization = readFileSync(new URL('../../public/js/util/Localization.js', import.meta.url), 'utf8');
	let css = readFileSync(new URL('../../public/css/yleditor.css', import.meta.url), 'utf8');

	assert.match(viewSource, /facets\.languages/);
	assert.match(viewSource, /label \+= ' \(' \+ count \+ '\)'/);
	assert.match(viewSource, /emitIntent\('search-language-change'/);
	assert.match(moduleSource, /case 'search-language-change'/);
	assert.doesNotMatch(localization, /Ohne Suchbegriff werden alle aktiven Projektinhalte/);
	assert.doesNotMatch(localization, /With no search term, all active project content/);
	assert.match(css, /\.ylsearch-guidance\[hidden\]/);
});

test('stable mutation notifications maintain search only after the committed controller path', () => {
	let controller = readFileSync(new URL('../../src/Controller/LegacyController.php', import.meta.url), 'utf8');
	let service = readFileSync(new URL('../../src/Service/LegacyResearchSearchIndex.php', import.meta.url), 'utf8');
	assert.match(controller, /synchronizeAfterMutation\(\$projectId, \$action, \$data\)/);
	assert.match(controller, /A committed user write/);
	assert.match(service, /private const INCREMENTAL_ACTIONS/);
	assert.match(service, /private const FULL_REBUILD_ACTIONS/);
	assert.match(service, /fingerprintBefore/);
	assert.match(service, /fingerprintAfter/);
});
