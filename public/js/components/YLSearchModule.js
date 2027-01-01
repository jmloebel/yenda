import YLComponent from './YLComponent.js';
import YLMessageTypes from '../events/YLMessageTypes.js';
import SearchView from '../gui/views/SearchView.js';
import SearchResultsView from '../gui/views/SearchResultsView.js';
import {t} from '../util/Localization.js';
import {getResearchNavigationStorageKey} from '../util/ResearchNavigationStore.js';

export default class YLSearchModule extends YLComponent {
	constructor() {
		super('Suche', 'Suche', 'searchmodule');
		this._searchView = new SearchView(this._getProjectLanguages(), this._getDefaultLanguageID(), this._getProjectTemplates());
		this._resultsView = new SearchResultsView(this);
		this._searchSequence = 0;
		this._currentSearchTitle = {fieldSearch: false, query: ''};
		this._lastSearchAction = 'search';
		this._hasExecutedSearch = false;
		this._currentPage = 1;
		this._navigationSequence = 0;
		this._researchNavigation = YLEditor.gui && YLEditor.gui.researchNavigation ? YLEditor.gui.researchNavigation : null;
		this._navigationUnsubscribe = this._researchNavigation && typeof this._researchNavigation.subscribe === 'function'
			? this._researchNavigation.subscribe((event) => {
				let context = this._getResearchNavigationContext();
				if ( context && event && event.key === getResearchNavigationStorageKey(context.userID, context.projectID) ) void this.refreshResearchNavigation();
			})
			: null;
		this._views.push(this._searchView);
		this._views.push(this._resultsView);
		this.initViews();
		this.configureHelpTour('search', [
			{id: 'simple', selector: '.ylsearch-simple-input', icon: 'fas fa-search'},
			{id: 'fields', selector: '.ylsearch-section:nth-of-type(3)', icon: 'fas fa-filter'},
			{id: 'navigation', selector: '.ylsearch-navigation', icon: 'fas fa-bookmark'},
			{id: 'results', selector: '.frame-panel2', icon: 'fas fa-list'}
		]);
		void this.refreshResearchNavigation();
	}

	focusSearch() {
		this._searchView.focusInput();
	}

	getWorkspaceType() {
		return 'search';
	}

	getWorkspaceState() {
		return {
			...this._searchView.getWorkspaceState(),
			action: this._lastSearchAction,
			executed: this._hasExecutedSearch,
			page: this._currentPage
		};
	}

	async restoreWorkspaceState(state={}) {
		this._searchView.applyWorkspaceState(state);
		this._lastSearchAction = typeof state.action === 'string' ? state.action : 'search';
		this._hasExecutedSearch = state.executed === true;
		this._currentPage = Number.isFinite(Number(state.page)) ? Math.max(1, Number(state.page)) : 1;
		if ( !this._hasExecutedSearch ) return true;
		return this.runSearch(this._lastSearchAction, {silent: true, page: this._currentPage});
	}

	handleViewIntent(intent, payload, sourceView) {
		switch (intent) {
		case 'content-list-drag-context':
			return {
				projectID: YLEditor.manager && YLEditor.manager.getProject() ? YLEditor.manager.getProject().id : null,
				effectAllowed: 'all'
			};
		case 'search-results-load-preview':
			if ( payload && payload.infoUI ) YLEditor.gui.loadPreview(payload.infoUI);
			return true;
		case 'search-results-menu-action':
			return this._handleResultsMenuAction(payload ? payload.action : null, payload ? payload.selection : null);
		case 'search-submit':
			void this.runSearch(payload ? payload.action : 'search', {page: 1});
			return true;
		case 'search-filters-change':
			if ( this._hasExecutedSearch ) void this.runSearch(this._lastSearchAction, {page: 1});
			else this.notifyWorkspaceStateChanged();
			return true;
		case 'search-language-change':
			if ( this._hasExecutedSearch ) void this.runSearch(this._lastSearchAction, {page: 1});
			else this.notifyWorkspaceStateChanged();
			return true;
		case 'search-page-change':
			void this.runSearch(this._lastSearchAction, {page: payload && payload.page ? payload.page : 1});
			return true;
		case 'search-save-current':
			return this._saveCurrentSearch(payload ? payload.name : '');
		case 'search-saved-apply':
			void this._applySavedSearch(payload ? payload.id : null);
			return true;
		case 'search-saved-delete':
			return this._deleteSavedSearch(payload ? payload.id : null);
		case 'search-saved-clear':
			return this._clearSavedSearches();
		case 'search-recent-open':
			return this._openRecentItem(payload ? payload.item : null);
		case 'search-recent-delete':
			return this._deleteRecentItem(payload ? payload.baseID : null);
		case 'search-recent-clear':
			return this._clearRecentItems();
		}

		return super.handleViewIntent(intent, payload, sourceView);
	}

	dispose() {
		this._navigationSequence++;
		if ( typeof this._navigationUnsubscribe === 'function' ) this._navigationUnsubscribe();
		this._navigationUnsubscribe = null;
	}

	async refreshResearchNavigation() {
		let sequence = ++this._navigationSequence;
		let context = this._getResearchNavigationContext();
		let store = this._researchNavigation;
		if ( !context || !store ) {
			this._searchView.setResearchNavigation([], []);
			return false;
		}
		let state = store.getState(context.userID, context.projectID);
		this._searchView.setResearchNavigation(state.savedSearches, [], {loadingRecent: state.recentItems.length > 0});
		let loaded = await Promise.all(state.recentItems.map(async (recent) => {
			try {
				let quickInfo = await YLEditor.manager.getBaseQuickInfo(recent.baseID);
				return quickInfo ? {status: 'loaded', quickInfo, viewedAt: recent.viewedAt} : {status: 'missing', baseID: recent.baseID};
			} catch (_error) { return {status: 'unavailable', baseID: recent.baseID}; }
		}));
		if ( sequence !== this._navigationSequence ) return false;
		let recentItems = loaded.filter((entry) => entry.status === 'loaded').map(({quickInfo, viewedAt}) => ({quickInfo, viewedAt}));
		let retainedIDs = loaded.filter((entry) => entry.status !== 'missing').map((entry) => entry.status === 'loaded' ? entry.quickInfo.baseID : entry.baseID);
		this._searchView.setResearchNavigation(state.savedSearches, recentItems, {loadingRecent: false});
		if ( retainedIDs.length !== state.recentItems.length ) store.retainRecentItems(context.userID, context.projectID, retainedIDs);
		return true;
	}

	_saveCurrentSearch(name) {
		let context = this._getResearchNavigationContext();
		if ( !context || !this._researchNavigation ) return false;
		let criteria = {...this._searchView.getWorkspaceState(), action: this._lastSearchAction};
		return this._researchNavigation.saveSearch(context.userID, context.projectID, name, criteria) != null;
	}

	async _applySavedSearch(searchID) {
		let context = this._getResearchNavigationContext();
		if ( !context || !this._researchNavigation ) return false;
		let savedSearch = this._researchNavigation.touchSavedSearch(context.userID, context.projectID, searchID);
		if ( !savedSearch ) return false;
		this._searchView.applyWorkspaceState(savedSearch.criteria);
		this._lastSearchAction = savedSearch.criteria.action;
		this._hasExecutedSearch = true;
		return this.runSearch(this._lastSearchAction, {page: 1});
	}

	_deleteSavedSearch(searchID) {
		let context = this._getResearchNavigationContext();
		return !!(context && this._researchNavigation && this._researchNavigation.deleteSavedSearch(context.userID, context.projectID, searchID));
	}

	_clearSavedSearches() {
		let context = this._getResearchNavigationContext();
		return !!(context && this._researchNavigation && this._researchNavigation.clearSavedSearches(context.userID, context.projectID));
	}

	_openRecentItem(item) {
		if ( !item || !item.quickInfo ) return false;
		YLEditor.gui.openContentEditor(item.quickInfo, this);
		return true;
	}

	_deleteRecentItem(baseID) {
		let context = this._getResearchNavigationContext();
		return !!(context && this._researchNavigation && this._researchNavigation.removeRecentItem(context.userID, context.projectID, baseID));
	}

	_clearRecentItems() {
		let context = this._getResearchNavigationContext();
		return !!(context && this._researchNavigation && this._researchNavigation.clearRecentItems(context.userID, context.projectID));
	}

	_getResearchNavigationContext() {
		let manager = YLEditor.manager;
		if ( !manager || manager.state < manager.IN_PROJECT ) return null;
		let user = manager.getCurrentUser();
		let project = manager.getProject();
		if ( !user || !project || !Number.isFinite(Number(user.id)) || !Number.isFinite(Number(project.id)) ) return null;
		return {userID: Number(user.id), projectID: Number(project.id)};
	}

	_handleResultsMenuAction(action, selection) {
		let target = Array.isArray(selection) && selection.length === 1 ? selection[0] : null;
		if ( action === 'open' ) {
			if ( !target ) return false;
			YLEditor.gui.openContentEditor(target, this);
			return true;
		}
		if ( action === 'setProjectStart' ) return this.setProjectStartObject(target);
		return false;
	}

	async runSearch(action = 'search', {silent=false, page=1}={}) {
		let simpleSearchText = this._searchView.getSearchText().trim();
		let fieldSearchText = this._searchView.getFieldSearchText().trim();
		let manager = YLEditor.manager;
		let supportsResearchSearch = manager && typeof manager.researchSearch === 'function';
		if ( !supportsResearchSearch && simpleSearchText.length === 0 && fieldSearchText.length === 0 ) return;

		let fieldSearch = action === 'fieldSearch' || (action !== 'simpleSearch' && fieldSearchText.length > 0);
		this._lastSearchAction = action;
		this._hasExecutedSearch = true;
		let selectedLanguage = this._searchView.getSelectedLanguage();
		let selectedField = this._searchView.getSearchField();
		let filters = typeof this._searchView.getFilters === 'function'
			? this._searchView.getFilters()
			: {types: [], groups: [], tags: []};
		page = Number.isFinite(Number(page)) ? Math.max(1, Number(page)) : 1;
		let searchSequence = ++this._searchSequence;
		this._searchView.setSearchEnabled(false);
		this._resultsView.prepareElementLoading();
		this._updateTitle(fieldSearch, fieldSearch ? fieldSearchText : simpleSearchText);

		try {
			let results = null;
			if ( supportsResearchSearch ) {
				try {
					results = await manager.researchSearch({
						q: fieldSearch ? fieldSearchText : simpleSearchText,
						field: fieldSearch ? selectedField : '',
						language: selectedLanguage,
						types: filters.types,
						groups: filters.groups,
						tags: filters.tags,
						page: page,
						pageSize: 40
					});
				} catch (error) {
					let unsupported = typeof manager._isUnsupportedResearchSearchEndpoint === 'function'
						? manager._isUnsupportedResearchSearchEndpoint(error)
						: [404, 405, 501].includes(Number(error && error.status));
					if ( !unsupported ) throw error;
					supportsResearchSearch = false;
				}
			}
			if ( !supportsResearchSearch ) {
				if ( fieldSearch && fieldSearchText.length > 0 ) results = await manager.fieldSearch([selectedField], [fieldSearchText], selectedLanguage);
				else if ( simpleSearchText.length > 0 ) results = await manager.simpleSearch(simpleSearchText, selectedLanguage);
				else results = [];
			}
			if ( searchSequence !== this._searchSequence ) return;
			if ( supportsResearchSearch && results && Array.isArray(results.results) ) {
				this._currentPage = Number(results.page) || 1;
				if ( typeof this._searchView.setFacets === 'function' ) this._searchView.setFacets(results.facets || {});
				if ( typeof this._resultsView.setSearchResponse === 'function' ) this._resultsView.setSearchResponse(results);
				else this._resultsView.setContents(results.results);
			} else {
				this._currentPage = 1;
				this._resultsView.setContents(results);
			}
		} catch (error) {
			if ( searchSequence !== this._searchSequence ) return;
			if ( silent ) this._resultsView.setContents([]);
			else {
				this._resultsView.setError();
				YLEditor.gui.reportError(error, null, this);
			}
			return false;
		} finally {
			if ( searchSequence !== this._searchSequence ) return;
			this._searchView.setSearchEnabled(true);
			this._searchView.focusInput(fieldSearch ? 'field' : 'simple');
		}
		this.notifyWorkspaceStateChanged();
		return true;
	}

	receiveMessage(message, base) {
		switch (message) {
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
			this._searchView.setLanguages(this._getProjectLanguages(), this._getDefaultLanguageID());
			break;
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			this._searchView.setDefaultLanguage(this._getDefaultLanguageID());
			if ( this._hasExecutedSearch ) void this.runSearch(this._lastSearchAction, {silent: true, page: this._currentPage});
			break;
		case YLMessageTypes.TEMPLATE_CHANGED:
			this._searchView.setTemplates(this._getProjectTemplates());
			break;
		case YLMessageTypes.ENTITY_CHANGED:
		case YLMessageTypes.ENTITY_ADDED:
		case YLMessageTypes.ENTITY_REMOVED:
			if ( this._hasExecutedSearch && (!base || this._resultsContainBase(base)) ) void this.runSearch(this._lastSearchAction, {silent: true, page: this._currentPage});
			break;
		}
	}

	async _reloadQuickInfos() {
		let contents = this._resultsView.getContents();
		if ( !Array.isArray(contents) || contents.length === 0 ) return;

		try {
			let refreshed = await Promise.all(contents.map((info) => YLEditor.manager.getBaseQuickInfo(info.baseID)));
			this._resultsView.setContents(refreshed.filter(info => info != null));
		} catch (error) {
			YLEditor.gui.reportError(error, null, this);
		}
	}

	_resultsContainBase(base) {
		let baseID = (base && typeof base === 'object' && 'id' in base) ? base.id : null;
		if ( !Number.isFinite(baseID) ) return false;
		return this._resultsView.getContents().some((info) => info && info.baseID === baseID);
	}

	updateLanguage() {
		super.updateLanguage();
		this._updateTitle(this._currentSearchTitle.fieldSearch, this._currentSearchTitle.query);
	}

	_updateTitle(fieldSearch, query = '') {
		query = (typeof query === 'string') ? query.trim() : '';
		this._currentSearchTitle = {fieldSearch: !!fieldSearch, query};
		let title = t('search.title');
		if ( query.length > 0 ) title = t(fieldSearch ? 'search.query.field' : 'search.query.simple', {query});
		this.title = title;
		this.taskbarTitle = title;
	}

	_getProjectLanguages() {
		let project = YLEditor.manager.getProject();
		return project && Array.isArray(project.languages) ? project.languages : [];
	}

	_getProjectTemplates() {
		let project = YLEditor.manager.getProject();
		return project && Array.isArray(project.templates) ? project.templates : [];
	}

	_getDefaultLanguageID() {
		let project = YLEditor.manager.getProject();
		return project && project.defLang ? project.defLang.languageId : 'de';
	}
}
