import GUIView from './GUIView.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {getUILocale, t} from '../../util/Localization.js';

export default class SearchView extends GUIView {
	constructor(languages = [], defaultLanguage = 'de', templates = []) {
		super('Suche', '#21498A');
		this._languages = Array.isArray(languages) ? languages : [];
		this._templates = Array.isArray(templates) ? templates : [];
		this._defaultLanguage = defaultLanguage || 'de';
		this._guiLanguage = this._resolveGuiLanguage();
		this._searchEnabled = true;
		this._busy = false;
		this._fieldKeys = [];
		this._facets = {types: [], groups: [], tags: [], languages: []};
		this._pendingFilters = {types: [], groups: [], tags: []};
		this._savedSearches = [];
		this._recentItems = [];
		this._recentItemsByID = new Map();
		this._loadingRecent = false;
		this._clearConfirmation = null;
		this.initComponents();
		this.updateLanguage();
		this._buildLanguages();
		this._buildFields();
		this._updateSearchButtonState();
	}

	getSearchText() { return this._ui.simpleInput.val() || ''; }
	getFieldSearchText() { return this._ui.fieldInput.val() || ''; }
	getSearchField() { return this._ui.fieldSelect.val() || 'id'; }
	getSelectedLanguage() { return this._ui.language.val() || this._defaultLanguage; }

	getFilters() {
		let selected = (facet) => {
			let inputs = this._ui.facets.find('input[data-facet="'+facet+'"]');
			if ( inputs.length === 0 && this._pendingFilters[facet].length > 0 ) return [...this._pendingFilters[facet]];
			return inputs.filter(':checked').map((index, input) => facet === 'types' ? input.value : Number(input.value)).get();
		};
		return {types: selected('types'), groups: selected('groups'), tags: selected('tags')};
	}

	hasSearchCriteria() {
		let filters = this.getFilters();
		return this.getSearchText().trim().length > 0
			|| this.getFieldSearchText().trim().length > 0
			|| filters.types.length + filters.groups.length + filters.tags.length > 0;
	}

	getWorkspaceState() {
		return {
			simpleQuery: this.getSearchText(),
			fieldQuery: this.getFieldSearchText(),
			field: this.getSearchField(),
			language: this.getSelectedLanguage(),
			filters: this.getFilters()
		};
	}

	applyWorkspaceState(state={}) {
		this._ui.simpleInput.val(typeof state.simpleQuery === 'string' ? state.simpleQuery : '');
		this._ui.fieldInput.val(typeof state.fieldQuery === 'string' ? state.fieldQuery : '');
		let hasField = typeof state.field === 'string' && this._ui.fieldSelect.find('option').filter((index, option) => option.value === state.field).length > 0;
		if ( hasField ) this._ui.fieldSelect.val(state.field);
		let hasLanguage = typeof state.language === 'string' && this._ui.language.find('option').filter((index, option) => option.value === state.language).length > 0;
		if ( hasLanguage ) this._ui.language.val(state.language);
		this._pendingFilters = this._normalizeFilters(state.filters);
		this._applyPendingFilters();
		this._updateSearchButtonState();
		this._updateSearchGuidance();
	}

	setLanguages(languages = [], defaultLanguage = this._defaultLanguage) {
		this._languages = Array.isArray(languages) ? languages : [];
		this._defaultLanguage = defaultLanguage || this._defaultLanguage;
		this._buildLanguages();
	}

	setTemplates(templates = []) {
		this._templates = Array.isArray(templates) ? templates : [];
		this._buildFields();
	}

	setDefaultLanguage(defaultLanguage) {
		this._defaultLanguage = defaultLanguage || this._defaultLanguage;
		this._buildLanguages();
	}

	setFacets(facets = {}) {
		let selected = this.getFilters();
		for ( let facet of ['types', 'groups', 'tags'] ) {
			if ( selected[facet].length > 0 ) this._pendingFilters[facet] = selected[facet];
		}
		this._facets = {
			types: Array.isArray(facets.types) ? facets.types : [],
			groups: Array.isArray(facets.groups) ? facets.groups : [],
			tags: Array.isArray(facets.tags) ? facets.tags : [],
			languages: Array.isArray(facets.languages) ? facets.languages : []
		};
		this._buildLanguages();
		this._renderFacets();
	}

	setResearchNavigation(savedSearches = [], recentItems = [], {loadingRecent=false}={}) {
		this._savedSearches = Array.isArray(savedSearches) ? savedSearches : [];
		this._recentItems = Array.isArray(recentItems) ? recentItems : [];
		this._recentItemsByID = new Map(this._recentItems
			.filter((entry) => entry && entry.quickInfo && Number.isFinite(Number(entry.quickInfo.baseID)))
			.map((entry) => [Number(entry.quickInfo.baseID), entry]));
		this._loadingRecent = loadingRecent === true;
		this._clearConfirmation = null;
		this._renderResearchNavigation();
	}

	setSearchEnabled(enabled) {
		this._searchEnabled = !!enabled;
		this._busy = !this._searchEnabled;
		this._ui.panel.find('input, select').prop('disabled', !this._searchEnabled);
		this._ui.panel.attr('aria-busy', this._busy ? 'true' : 'false');
		this._updateBusyPresentation();
		this._updateSearchButtonState();
		this._updateSearchGuidance();
	}

	focusInput(mode = 'simple') {
		if ( mode === 'field' ) this._ui.fieldInput.trigger('focus');
		else this._ui.simpleInput.trigger('focus');
	}

	initComponents() {
		this._preferredWidth = 360;
		this._preferredHeight = 560;
		this._ui.panelTemplate = '<div class="ylsearch-view" aria-busy="false"><div class="ylsearch-form-group"><label for="ylsearch-language">Sprache</label><div class="ylsearch-language-control"><span class="ylsearch-language-icon" aria-hidden="true"><i class="fas fa-globe"></i></span><select id="ylsearch-language" class="form-control form-control-sm ylsearch-language"></select></div></div><div class="ylsearch-section"><label class="ylsearch-section-title" for="ylsearch-simple-input">Einfache Suche</label><input id="ylsearch-simple-input" type="text" class="form-control form-control-sm ylsearch-simple-input" /></div><div class="ylsearch-section"><label class="ylsearch-section-title" for="ylsearch-field-select">Feldsuche</label><select id="ylsearch-field-select" class="form-control form-control-sm ylsearch-field-select" aria-label="Suchfeld"></select><input id="ylsearch-field-input" type="text" class="form-control form-control-sm ylsearch-field-input" aria-label="Suchwert" /></div><fieldset class="ylsearch-facets"><div class="ylsearch-facets-heading"><legend>Filter</legend><button type="button" class="btn btn-link btn-sm ylsearch-clear-filters">Zurücksetzen</button></div><div class="ylsearch-facet" data-facet="types"><span class="ylsearch-facet-title"></span><div class="ylsearch-facet-options"></div></div><div class="ylsearch-facet" data-facet="groups"><span class="ylsearch-facet-title"></span><div class="ylsearch-facet-options"></div></div><div class="ylsearch-facet" data-facet="tags"><span class="ylsearch-facet-title"></span><div class="ylsearch-facet-options"></div></div></fieldset><div class="ylsearch-guidance" role="status" aria-live="polite" hidden><i class="fas fa-info-circle" aria-hidden="true"></i><span></span></div><div class="ylsearch-actions"><button type="button" class="btn btn-sm btn-dark ylsearch-submit"><i class="fas fa-search" aria-hidden="true"></i><span>Suchen</span></button></div><details class="ylsearch-navigation"><summary role="button" aria-expanded="false"><i class="fas fa-bookmark" aria-hidden="true"></i><span class="ylsearch-navigation-title"></span><span class="ylsearch-navigation-count badge rounded-pill"></span></summary><div class="ylsearch-navigation-body"><section class="ylsearch-saved"><div class="ylsearch-navigation-heading"><strong></strong><div><button type="button" class="btn btn-sm ylsearch-save-current"><i class="fas fa-plus" aria-hidden="true"></i><span></span></button><button type="button" class="btn btn-link btn-sm ylsearch-clear-saved"></button></div></div><div class="ylsearch-save-form" hidden><label for="ylsearch-save-name"></label><div class="input-group input-group-sm"><input id="ylsearch-save-name" class="form-control ylsearch-save-name" maxlength="80" /><button type="button" class="btn btn-primary ylsearch-save-confirm"><i class="fas fa-check" aria-hidden="true"></i></button><button type="button" class="btn btn-secondary ylsearch-save-cancel"><i class="fas fa-times" aria-hidden="true"></i></button></div><div class="invalid-feedback"></div></div><p class="ylsearch-navigation-empty ylsearch-saved-empty"></p><ul class="ylsearch-navigation-list ylsearch-saved-list"></ul></section><section class="ylsearch-recent" aria-busy="false"><div class="ylsearch-navigation-heading"><strong></strong><button type="button" class="btn btn-link btn-sm ylsearch-clear-recent"></button></div><p class="ylsearch-navigation-empty ylsearch-recent-empty"></p><ul class="ylsearch-navigation-list ylsearch-recent-list"></ul></section><p class="ylsearch-privacy"><i class="fas fa-lock" aria-hidden="true"></i><span></span></p></div></details></div>';
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.language = this._ui.panel.find('.ylsearch-language');
		this._ui.simpleInput = this._ui.panel.find('.ylsearch-simple-input');
		this._ui.fieldSelect = this._ui.panel.find('.ylsearch-field-select');
		this._ui.fieldInput = this._ui.panel.find('.ylsearch-field-input');
		this._ui.searchButton = this._ui.panel.find('.ylsearch-submit');
		this._ui.guidance = this._ui.panel.find('.ylsearch-guidance span');
		this._ui.facets = this._ui.panel.find('.ylsearch-facets');
		this._ui.clearFilters = this._ui.panel.find('.ylsearch-clear-filters');
		this._ui.navigation = this._ui.panel.find('.ylsearch-navigation');
		this._ui.saveForm = this._ui.panel.find('.ylsearch-save-form');
		this._ui.saveName = this._ui.panel.find('.ylsearch-save-name');
		this.setDisplayPanel(this._ui.panel);
		this._bindListeners();
	}

	updateLanguage() {
		this.title = t('search.title');
		this._guiLanguage = getUILocale();
		this._ui.panel.find('label[for="ylsearch-language"]').text(t('search.language'));
		this._ui.panel.find('.ylsearch-section').eq(0).find('.ylsearch-section-title').text(t('search.simple'));
		this._ui.panel.find('.ylsearch-section').eq(1).find('.ylsearch-section-title').text(t('search.field'));
		this._ui.simpleInput.attr('placeholder', t('search.termPlaceholder'));
		this._ui.fieldSelect.attr('aria-label', t('search.fieldAria'));
		this._ui.fieldInput.attr({placeholder: t('search.valuePlaceholder'), 'aria-label': t('search.valueAria')});
		this._ui.facets.find('legend').text(t('search.filters'));
		this._ui.clearFilters.text(t('search.filters.clear'));
		this._ui.facets.find('[data-facet="types"] .ylsearch-facet-title').text(t('search.filters.types'));
		this._ui.facets.find('[data-facet="groups"] .ylsearch-facet-title').text(t('search.filters.groups'));
		this._ui.facets.find('[data-facet="tags"] .ylsearch-facet-title').text(t('search.filters.tags'));
		this._ui.navigation.find('.ylsearch-navigation-title').text(t('search.navigation.title'));
		this._ui.navigation.find('.ylsearch-saved .ylsearch-navigation-heading > strong').text(t('search.saved.title'));
		this._ui.navigation.find('.ylsearch-recent .ylsearch-navigation-heading > strong').text(t('search.recent.title'));
		this._ui.navigation.find('.ylsearch-save-current span').text(t('search.saved.add'));
		this._ui.navigation.find('.ylsearch-clear-saved').text(t('search.saved.clear'));
		this._ui.navigation.find('.ylsearch-clear-recent').text(t('search.recent.clear'));
		this._ui.saveForm.find('label').text(t('search.saved.name'));
		this._ui.saveName.attr('placeholder', t('search.saved.namePlaceholder'));
		this._ui.saveForm.find('.invalid-feedback').text(t('search.saved.nameRequired'));
		this._ui.navigation.find('.ylsearch-save-confirm').attr({title: t('common.save'), 'aria-label': t('common.save')});
		this._ui.navigation.find('.ylsearch-save-cancel').attr({title: t('common.cancel'), 'aria-label': t('common.cancel')});
		this._ui.navigation.find('.ylsearch-privacy span').text(t('search.privacy'));
		this._buildLanguages();
		this._buildFields();
		this._renderFacets();
		this._renderResearchNavigation();
		this._updateBusyPresentation();
		this._updateSearchGuidance();
	}

	_bindListeners() {
		for ( let input of [this._ui.simpleInput, this._ui.fieldInput] ) {
			input.on('input', () => { this._updateSearchButtonState(); this._updateSearchGuidance(); });
		}
		this._ui.fieldSelect.on('change', () => this._updateSearchGuidance());
		this._ui.language.on('change', () => {
			this._updateSearchGuidance();
			this.emitIntent('search-language-change', {language: this.getSelectedLanguage()});
		});
		this._ui.facets.on('change', 'input[type="checkbox"]', () => {
			this._pendingFilters = this.getFilters();
			this._updateSearchButtonState();
			this._updateSearchGuidance();
			this.emitIntent('search-filters-change', {filters: this.getFilters()});
		});
		this._ui.clearFilters.on('click', (event) => {
			event.preventDefault();
			this._ui.facets.find('input[type="checkbox"]').prop('checked', false);
			this._pendingFilters = {types: [], groups: [], tags: []};
			this._updateSearchButtonState();
			this._updateSearchGuidance();
			this.emitIntent('search-filters-change', {filters: this.getFilters()});
		});
		this._ui.searchButton.on('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.emitIntent('search-submit', {action: 'search'});
		});
		this._ui.simpleInput.on('keydown', (event) => {
			if ( event.key !== 'Enter' ) return;
			event.preventDefault();
			this.emitIntent('search-submit', {action: 'simpleSearch'});
		});
		this._ui.fieldInput.on('keydown', (event) => {
			if ( event.key !== 'Enter' ) return;
			event.preventDefault();
			this.emitIntent('search-submit', {action: 'fieldSearch'});
		});
		this._ui.navigation.on('click', '.ylsearch-save-current', (event) => {
			event.preventDefault();
			this._showSaveForm();
		});
		this._ui.navigation.on('toggle', () => this._ui.navigation.find('summary').attr('aria-expanded', this._ui.navigation.prop('open') ? 'true' : 'false'));
		this._ui.navigation.on('click', '.ylsearch-save-confirm', (event) => {
			event.preventDefault();
			this._submitSavedSearch();
		});
		this._ui.navigation.on('click', '.ylsearch-save-cancel', (event) => {
			event.preventDefault();
			this._hideSaveForm();
		});
		this._ui.saveName.on('keydown', (event) => {
			if ( event.key === 'Enter' ) { event.preventDefault(); this._submitSavedSearch(); }
			else if ( event.key === 'Escape' ) { event.preventDefault(); this._hideSaveForm(); }
		});
		this._ui.saveName.on('input', () => {
			this._ui.saveName.removeClass('is-invalid').removeAttr('aria-invalid');
			this._ui.saveForm.removeClass('has-error');
		});
		this._ui.navigation.on('click', '[data-navigation-action]', (event) => {
			event.preventDefault();
			let button = $(event.currentTarget);
			let action = button.attr('data-navigation-action');
			if ( action === 'saved-apply' ) this.emitIntent('search-saved-apply', {id: button.attr('data-search-id')});
			else if ( action === 'saved-delete' ) this.emitIntent('search-saved-delete', {id: button.attr('data-search-id')});
			else if ( action === 'recent-open' ) this.emitIntent('search-recent-open', {item: this._recentItemsByID.get(Number(button.attr('data-base-id'))) || null});
			else if ( action === 'recent-delete' ) this.emitIntent('search-recent-delete', {baseID: Number(button.attr('data-base-id'))});
		});
		this._ui.navigation.on('click', '.ylsearch-clear-saved', (event) => {
			event.preventDefault();
			if ( this._confirmClear('saved', $(event.currentTarget)) ) this.emitIntent('search-saved-clear');
		});
		this._ui.navigation.on('click', '.ylsearch-clear-recent', (event) => {
			event.preventDefault();
			if ( this._confirmClear('recent', $(event.currentTarget)) ) this.emitIntent('search-recent-clear');
		});
	}

	_updateSearchButtonState() {
		this._ui.searchButton.prop('disabled', !this._searchEnabled);
		this._ui.clearFilters.prop('disabled', !this._searchEnabled || !this._hasSelectedFilters());
		this._ui.navigation.find('.ylsearch-save-current, .ylsearch-save-confirm').prop('disabled', !this._searchEnabled);
	}

	_updateBusyPresentation() {
		if ( !this._ui.searchButton ) return;
		this._ui.searchButton.find('i').toggleClass('fa-search', !this._busy).toggleClass('fa-spinner fa-spin', this._busy);
		this._ui.searchButton.find('span').text(t(this._busy ? 'search.running' : 'search.submit'));
		this._ui.searchButton.attr('title', t(this._busy ? 'search.executing' : 'search.run'));
	}

	_updateSearchGuidance() {
		if ( !this._ui.guidance ) return;
		let simpleText = this.getSearchText().trim();
		let fieldText = this.getFieldSearchText().trim();
		let guidance = '';
		if ( this._busy ) guidance = t('search.guidanceBusy');
		else if ( fieldText.length > 0 ) {
			let fieldLabel = this._ui.fieldSelect.find('option:selected').text() || this.getSearchField();
			guidance = t('search.guidanceField', {field: fieldLabel});
			if ( simpleText.length > 0 ) guidance += t('search.guidancePriority');
		} else if ( simpleText.length > 0 ) guidance = t('search.guidanceSimple');
		else if ( this._hasSelectedFilters() ) guidance = t('search.guidanceFilters');
		if ( guidance.length > 0 && !this._busy && this.getSelectedLanguage() === 'all' ) guidance += t('search.guidanceAllLanguages');
		this._ui.guidance.text(guidance);
		this._ui.guidance.closest('.ylsearch-guidance').prop('hidden', guidance.length === 0);
	}

	_buildLanguages() {
		let currentValue = this._ui.language.val() || this._defaultLanguage;
		this._ui.language.empty();
		for ( let language of this._languages ) {
			if ( !language || !language.languageId ) continue;
			let languageID = language.languageId;
			let count = this._getLanguageFacetCount(languageID);
			let label = this._getLanguageLabel(languageID);
			if ( count !== null ) label += ' (' + count + ')';
			this._ui.language.append($('<option></option>').val(languageID).text(label));
		}
		this._ui.language.append($('<option></option>').val('all').text(t('search.allLanguages')));
		if ( this._ui.language.find('option[value="'+currentValue+'"]').length > 0 ) this._ui.language.val(currentValue);
		else this._ui.language.val(this._defaultLanguage);
		this._updateSearchGuidance();
	}

	_getLanguageFacetCount(languageID) {
		let row = this._facets.languages.find((entry) => entry && entry.value === languageID && Number.isFinite(Number(entry.count)));
		return row ? Number(row.count) : null;
	}

	_buildFields() {
		let currentValue = this._ui.fieldSelect.val() || 'id';
		this._fieldKeys = [];
		this._ui.fieldSelect.empty();
		this._appendFieldOption('id', 'ID');
		this._appendFieldOption('HIBase.title', t('search.field.title'));
		this._appendFieldOption('HIBase.content', t('search.field.content'));
		this._appendFieldOption('HIBase.source', t('search.field.source'));
		this._appendFieldOption('HIBase.comment', t('search.field.comment'));
		for ( let template of this._templates ) {
			if ( !template || !template.namespacePrefix || template.namespacePrefix.toLowerCase() === 'hibase' ) continue;
			let templateTitle = this._getTemplateTitle(template.namespacePrefix);
			for ( let entry of template.entries ) {
				if ( !entry || !entry.tagname ) continue;
				let displayName = MetadataHelper.getTemplateKeyDisplayName(template, entry, this._guiLanguage) || entry.tagname;
				this._appendFieldOption(template.namespacePrefix+'.'+entry.tagname, templateTitle+': '+displayName);
			}
		}
		if ( this._ui.fieldSelect.find('option[value="'+currentValue+'"]').length > 0 ) this._ui.fieldSelect.val(currentValue);
		else this._ui.fieldSelect.val('id');
		this._updateSearchGuidance();
	}

	_appendFieldOption(value, label) {
		this._fieldKeys.push(value);
		this._ui.fieldSelect.append($('<option></option>').val(value).text(label));
	}

	_getTemplateTitle(namespacePrefix) {
		let normalized = namespacePrefix.toLowerCase();
		if ( normalized === 'dc' ) return 'Dublin Core';
		if ( normalized === 'hiclassic' ) return 'HIClassic';
		if ( normalized === 'hiinternal' ) return 'HIInternal';
		return namespacePrefix;
	}

	_getLanguageLabel(languageID) {
		if ( typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function' ) {
			let displayNames = new Intl.DisplayNames([this._guiLanguage], {type: 'language'});
			let label = displayNames.of(languageID);
			if ( typeof label === 'string' && label.length > 0 ) return label;
		}
		return languageID;
	}

	_resolveGuiLanguage() { return getUILocale(); }

	_normalizeFilters(filters) {
		let normalized = {types: [], groups: [], tags: []};
		if ( !filters || typeof filters !== 'object' ) return normalized;
		normalized.types = Array.isArray(filters.types) ? filters.types.filter((value) => typeof value === 'string') : [];
		for ( let facet of ['groups', 'tags'] ) normalized[facet] = Array.isArray(filters[facet]) ? filters[facet].map(Number).filter((value) => Number.isFinite(value) && value > 0) : [];
		return normalized;
	}

	_hasSelectedFilters() {
		let filters = this.getFilters();
		return filters.types.length + filters.groups.length + filters.tags.length > 0;
	}

	_applyPendingFilters() {
		for ( let facet of ['types', 'groups', 'tags'] ) {
			let selected = new Set(this._pendingFilters[facet].map(String));
			this._ui.facets.find('input[data-facet="'+facet+'"]').each((index, input) => { input.checked = selected.has(String(input.value)); });
		}
	}

	_renderFacets() {
		for ( let facet of ['types', 'groups', 'tags'] ) {
			let container = this._ui.facets.find('[data-facet="'+facet+'"]');
			let options = container.find('.ylsearch-facet-options').empty();
			let rows = this._facets[facet];
			container.toggle(rows.length > 0);
			for ( let row of rows ) {
				if ( !row || typeof row !== 'object' ) continue;
				let labelText = facet === 'types' ? t('types.' + this._typeLocalizationKey(row.value)) : String(row.label || row.value);
				let input = $('<input type="checkbox" />').attr({'data-facet': facet, value: row.value});
				let label = $('<label class="ylsearch-facet-option"></label>').append(input, $('<span class="ylsearch-facet-label"></span>').text(labelText), $('<span class="ylsearch-facet-count"></span>').text(String(row.count ?? 0)));
				options.append(label);
			}
		}
		this._applyPendingFilters();
		this._ui.facets.toggle(this._facets.types.length + this._facets.groups.length + this._facets.tags.length > 0);
		this._updateSearchButtonState();
	}

	_typeLocalizationKey(value) {
		return ({HIObject: 'object', HIGroup: 'group', HIInscription: 'inscription', HILayer: 'layer', HIText: 'text', HIURL: 'url', HILightTable: 'lightTable', HIView: 'view'})[value] || value;
	}

	_renderResearchNavigation() {
		if ( !this._ui.navigation ) return;
		let savedList = this._ui.navigation.find('.ylsearch-saved-list').empty();
		let recentList = this._ui.navigation.find('.ylsearch-recent-list').empty();
		for ( let saved of this._savedSearches ) {
			if ( !saved || typeof saved.id !== 'string' ) continue;
			let apply = $('<button type="button" class="ylsearch-navigation-open"></button>')
				.attr({'data-navigation-action': 'saved-apply', 'data-search-id': saved.id, title: t('search.saved.run', {name: saved.name})})
				.append($('<span class="ylsearch-navigation-name"></span>').text(saved.name), $('<small></small>').text(this._savedSearchSummary(saved)));
			let remove = $('<button type="button" class="ylsearch-navigation-remove"><i class="fas fa-times" aria-hidden="true"></i></button>')
				.attr({'data-navigation-action': 'saved-delete', 'data-search-id': saved.id, title: t('search.saved.delete', {name: saved.name}), 'aria-label': t('search.saved.delete', {name: saved.name})});
			savedList.append($('<li></li>').append(apply, remove));
		}
		for ( let recent of this._recentItems ) {
			let info = recent && recent.quickInfo;
			if ( !info || !Number.isFinite(Number(info.baseID)) ) continue;
			let title = typeof info.title === 'string' && info.title.trim().length > 0 ? info.title.trim() : t('search.recent.untitled', {id: info.baseID});
			let typeKey = this._typeLocalizationKey(info.type);
			let open = $('<button type="button" class="ylsearch-navigation-open"></button>')
				.attr({'data-navigation-action': 'recent-open', 'data-base-id': info.baseID, title: t('search.recent.open', {name: title})})
				.append($('<span class="ylsearch-navigation-name"></span>').text(title), $('<small></small>').text(t('types.' + typeKey)));
			let remove = $('<button type="button" class="ylsearch-navigation-remove"><i class="fas fa-times" aria-hidden="true"></i></button>')
				.attr({'data-navigation-action': 'recent-delete', 'data-base-id': info.baseID, title: t('search.recent.delete', {name: title}), 'aria-label': t('search.recent.delete', {name: title})});
			recentList.append($('<li></li>').append(open, remove));
		}
		this._ui.navigation.find('.ylsearch-saved-empty').text(t('search.saved.empty')).toggle(savedList.children().length === 0);
		this._ui.navigation.find('.ylsearch-recent-empty').text(t(this._loadingRecent ? 'search.recent.loading' : 'search.recent.empty')).toggle(recentList.children().length === 0);
		this._ui.navigation.find('.ylsearch-recent').attr('aria-busy', this._loadingRecent ? 'true' : 'false');
		this._ui.navigation.find('.ylsearch-clear-saved').toggle(savedList.children().length > 0).text(t('search.saved.clear'));
		this._ui.navigation.find('.ylsearch-clear-recent').toggle(recentList.children().length > 0).text(t('search.recent.clear'));
		let total = savedList.children().length + recentList.children().length;
		this._ui.navigation.find('.ylsearch-navigation-count').text(total > 0 ? String(total) : '').toggle(total > 0);
	}

	_savedSearchSummary(saved) {
		let criteria = saved && saved.criteria ? saved.criteria : {};
		let query = typeof criteria.fieldQuery === 'string' && criteria.fieldQuery.trim().length > 0
			? criteria.fieldQuery.trim()
			: (typeof criteria.simpleQuery === 'string' ? criteria.simpleQuery.trim() : '');
		let filters = criteria.filters && typeof criteria.filters === 'object' ? criteria.filters : {};
		let filterCount = ['types', 'groups', 'tags'].reduce((count, key) => count + (Array.isArray(filters[key]) ? filters[key].length : 0), 0);
		let summary = query.length > 0 ? t('search.saved.summaryQuery', {query}) : t('search.saved.summaryBrowse');
		if ( filterCount > 0 ) summary += t('search.saved.summaryFilters', {count: filterCount});
		return summary;
	}

	_showSaveForm() {
		this._ui.navigation.prop('open', true);
		let suggested = this.getFieldSearchText().trim() || this.getSearchText().trim();
		this._ui.saveName.val(suggested.slice(0, 80)).removeClass('is-invalid').removeAttr('aria-invalid');
		this._ui.saveForm.removeClass('has-error');
		this._ui.saveForm.removeAttr('hidden');
		this._ui.saveName.trigger('focus').trigger('select');
	}

	_hideSaveForm() {
		this._ui.saveName.removeClass('is-invalid').removeAttr('aria-invalid').val('');
		this._ui.saveForm.removeClass('has-error');
		this._ui.saveForm.attr('hidden', true);
	}

	_submitSavedSearch() {
		let name = String(this._ui.saveName.val() || '').trim();
		if ( name.length === 0 ) {
			this._ui.saveName.addClass('is-invalid').attr('aria-invalid', 'true').trigger('focus');
			this._ui.saveForm.addClass('has-error');
			return false;
		}
		let saved = this.emitIntent('search-save-current', {name});
		if ( saved === true ) this._hideSaveForm();
		return saved === true;
	}

	_confirmClear(section, button) {
		if ( this._clearConfirmation === section ) {
			this._clearConfirmation = null;
			return true;
		}
		this._clearConfirmation = section;
		this._ui.navigation.find('.ylsearch-clear-saved').text(t('search.saved.clear'));
		this._ui.navigation.find('.ylsearch-clear-recent').text(t('search.recent.clear'));
		button.text(t('search.clearConfirm')).trigger('focus');
		return false;
	}
}
