import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import YLSearchModule from '../../public/js/components/YLSearchModule.js';
import ResearchNavigationStore, {
	RESEARCH_NAVIGATION_MAX_RECENT_ITEMS,
	RESEARCH_NAVIGATION_MAX_SAVED_SEARCHES,
	getResearchNavigationStorageKey
} from '../../public/js/util/ResearchNavigationStore.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

class MemoryStorage {
	constructor() { this.values = new Map(); }
	getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
	setItem(key, value) { this.values.set(key, String(value)); }
}

function criteria(query='amphora') {
	return {
		simpleQuery: query,
		fieldQuery: '',
		field: 'HIBase.title',
		language: 'de',
		filters: {types: ['HIObject'], groups: [4], tags: [8]},
		action: 'simpleSearch',
		metadataDraft: 'must not persist'
	};
}

test('research navigation is bounded, allowlisted, and isolated by user and project', () => {
	let storage = new MemoryStorage();
	let id = 0;
	let store = new ResearchNavigationStore({storage, windowObject: null, now: () => 1000 + id, idFactory: () => 'search-' + (++id)});
	assert.notEqual(getResearchNavigationStorageKey(1, 4), getResearchNavigationStorageKey(2, 4));
	assert.notEqual(getResearchNavigationStorageKey(1, 4), getResearchNavigationStorageKey(1, 5));

	for ( let index = 0; index < RESEARCH_NAVIGATION_MAX_SAVED_SEARCHES + 4; index++ ) {
		assert.ok(store.saveSearch(1, 4, 'Search ' + index, {...criteria('query ' + index), filters: {types: ['HIObject', 'Unknown'], groups: [4, -2], tags: [8, 8]}}));
	}
	for ( let index = 0; index < RESEARCH_NAVIGATION_MAX_RECENT_ITEMS + 4; index++ ) {
		store.recordRecentItem(1, 4, {baseID: index + 1, projectID: 4, title: 'must not persist', metadata: {secret: true}});
	}

	let state = store.getState(1, 4);
	assert.equal(state.savedSearches.length, RESEARCH_NAVIGATION_MAX_SAVED_SEARCHES);
	assert.equal(state.recentItems.length, RESEARCH_NAVIGATION_MAX_RECENT_ITEMS);
	assert.deepEqual(state.savedSearches[0].criteria.filters, {types: ['HIObject'], groups: [4], tags: [8]});
	let serialized = storage.getItem(getResearchNavigationStorageKey(1, 4));
	assert.doesNotMatch(serialized, /metadataDraft|must not persist|secret|"metadata"|"title":/);
	assert.deepEqual(store.getState(2, 4).savedSearches, []);
	assert.deepEqual(store.getState(1, 5).recentItems, []);
	assert.equal(store.recordRecentItem(1, 4, {baseID: 99, projectID: 5}), false);
});

test('saved searches update predictably and all local history has explicit deletion paths', () => {
	let store = new ResearchNavigationStore({storage: new MemoryStorage(), windowObject: null, now: (() => { let now = 100; return () => ++now; })(), idFactory: () => 'stable-id'});
	let first = store.saveSearch(7, 9, 'Vessels', criteria('vessel'));
	let updated = store.saveSearch(7, 9, 'vessels', criteria('amphora'));
	assert.equal(updated.id, first.id);
	assert.equal(store.getState(7, 9).savedSearches.length, 1);
	assert.equal(store.touchSavedSearch(7, 9, first.id).criteria.simpleQuery, 'amphora');
	assert.equal(store.deleteSavedSearch(7, 9, first.id), true);
	assert.deepEqual(store.getState(7, 9).savedSearches, []);

	store.saveSearch(7, 9, 'One', criteria('one'));
	store.saveSearch(7, 9, 'Two', criteria('two'));
	assert.equal(new Set(store.getState(7, 9).savedSearches.map((entry) => entry.id)).size, 2);
	store.recordRecentItem(7, 9, 41);
	store.recordRecentItem(7, 9, 42);
	assert.equal(store.removeRecentItem(7, 9, 41), true);
	assert.deepEqual(store.getState(7, 9).recentItems.map((entry) => entry.baseID), [42]);
	assert.equal(store.clearRecentItems(7, 9), true);
	assert.equal(store.clearSavedSearches(7, 9), true);
	assert.deepEqual(store.getState(7, 9), {schemaVersion: 1, savedSearches: [], recentItems: []});
});

test('blocked browser storage degrades to silent in-tab persistence and isolates observer failures', () => {
	let brokenStorage = {
		getItem() { throw new Error('blocked'); },
		setItem() { throw new Error('quota'); }
	};
	let store = new ResearchNavigationStore({storage: brokenStorage, windowObject: null, now: () => 500, idFactory: () => 'memory-id'});
	let observed = 0;
	store.subscribe(() => { throw new Error('observer failure'); });
	store.subscribe(() => { observed++; });
	assert.ok(store.saveSearch(2, 3, 'Offline', criteria('offline')));
	assert.equal(store.recordRecentItem(2, 3, 55), true);
	assert.equal(store.getState(2, 3).savedSearches[0].name, 'Offline');
	assert.equal(store.getState(2, 3).recentItems[0].baseID, 55);
	assert.equal(observed, 2);
});

test('search orchestration restores definitions and keeps transiently unavailable recents', async () => {
	let store = new ResearchNavigationStore({storage: new MemoryStorage(), windowObject: null, now: () => 800, idFactory: () => 'saved-one'});
	let applied = [];
	let navigationUpdates = [];
	let runs = [];
	let module = Object.assign(Object.create(YLSearchModule.prototype), {
		_researchNavigation: store,
		_navigationSequence: 0,
		_lastSearchAction: 'simpleSearch',
		_hasExecutedSearch: false,
		_searchView: {
			getWorkspaceState: () => criteria('scarab'),
			applyWorkspaceState: (value) => applied.push(value),
			setResearchNavigation: (...args) => navigationUpdates.push(args)
		},
		runSearch: async (action, options) => { runs.push([action, options]); return true; }
	});
	globalThis.YLEditor = {
		manager: {
			IN_PROJECT: 2,
			state: 2,
			getCurrentUser: () => ({id: 7}),
			getProject: () => ({id: 9}),
			getBaseQuickInfo: async (baseID) => {
				if ( baseID === 42 ) throw new Error('temporary network issue');
				if ( baseID === 43 ) return null;
				return {baseID, type: 'HIText', title: 'Item ' + baseID};
			}
		},
		gui: {openContentEditor() {}}
	};

	assert.equal(module._saveCurrentSearch('Scarabs'), true);
	let searchID = store.getState(7, 9).savedSearches[0].id;
	assert.equal(await module._applySavedSearch(searchID), true);
	assert.equal(applied[0].simpleQuery, 'scarab');
	assert.deepEqual(runs, [['simpleSearch', {page: 1}]]);

	store.recordRecentItem(7, 9, 41);
	store.recordRecentItem(7, 9, 42);
	store.recordRecentItem(7, 9, 43);
	assert.equal(await module.refreshResearchNavigation(), true);
	let finalUpdate = navigationUpdates.at(-1);
	assert.deepEqual(finalUpdate[1].map((entry) => entry.quickInfo.baseID), [41]);
	assert.deepEqual(store.getState(7, 9).recentItems.map((entry) => entry.baseID), [42, 41]);
});

test('research navigation UI remains intent-driven, localized, text-safe, and centrally tracks successful opens', () => {
	let viewSource = readFileSync(repositoryRoot + 'public/js/gui/views/SearchView.js', 'utf8');
	let moduleSource = readFileSync(repositoryRoot + 'public/js/components/YLSearchModule.js', 'utf8');
	let guiSource = readFileSync(repositoryRoot + 'public/js/gui/YLEditorGUI.js', 'utf8');
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');

	assert.match(viewSource, /emitIntent\('search-save-current'/);
	assert.match(viewSource, /emitIntent\('search-recent-open'/);
	assert.match(viewSource, /\.text\(saved\.name\)/);
	assert.match(viewSource, /\.text\(title\)/);
	assert.doesNotMatch(viewSource, /localStorage|sessionStorage/);
	assert.match(moduleSource, /getCurrentUser\(\)/);
	assert.match(moduleSource, /getProject\(\)/);
	assert.match(guiSource, /typeof this\._rememberRecentContent === 'function'/);
	assert.match(guiSource, /typeof component\.dispose === 'function'/);
	assert.match(localization, /'search\.privacy': 'Nur in diesem Browser/);
	assert.match(localization, /'search\.privacy': 'Stored only in this browser/);
});
