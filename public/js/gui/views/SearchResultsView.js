import GUIView from './GUIView.js';
import UIButton from '../UIButton.js';
import YLContentList from '../YLContentList.js';
import YLContextMenu from '../YLContextMenu.js';
import {t, tp} from '../../util/Localization.js';

export default class SearchResultsView extends GUIView {
	constructor(component = null) {
		super('Ergebnisse', '#21498A');
		this._component = component;
		this._contents = [];
		this._hasSearched = false;
		this._loading = false;
		this._errorMessage = '';
		this._contextMenuOpen = false;
		this._total = 0;
		this._page = 1;
		this._pageCount = 1;
		this.initComponents();
		this.updateLanguage();
	}

	set component(component) {
		this._component = component;
		if ( this._ui.list ) this._ui.list._component = component;
	}

	get component() {
		return this._component;
	}

	getContents() {
		return this._contents;
	}

	getSelection() {
		return this._ui.list ? this._ui.list.selection : [];
	}

	initComponents() {
		this._preferredWidth = 620;
		this._preferredHeight = 510;
		this._ui.toolbar.addClass('ylbrowser-groupcontents-toolbar ylsearch-results-toolbar');
		this._ui.list = new YLContentList(this._component, {autoLoadPreviews: false});
		this._ui.panel = $('<div class="ylsearch-results-panel" aria-busy="false"></div>');
		this._ui.state = $('<div class="ylsearch-results-state" role="status" aria-live="polite"><i aria-hidden="true"></i><strong></strong><span></span></div>');
		this._ui.panel.append(this._ui.list.ui, this._ui.state);
		this._ui.listStyleButton = new UIButton('group-liststyle', null, 'ylbrowser-groupcontents-style');
		this._ui.toolbar.append($("<div class=\"ylbrowser-groupcontents-info yltoolbar-info\" aria-live=\"polite\"><span class=\"info-label\"></span><div class=\"progress\" aria-label=\"Suche läuft\"><div class=\"progress-bar progress-bar-striped progress-bar-animated\" role=\"progressbar\" style=\"width: 100%\"></div></div></div>"));
		this._ui.pagination = $('<nav class="ylsearch-pagination" aria-label="Suchergebnisse"><button type="button" class="btn btn-sm ylsearch-page-previous"><i class="fas fa-chevron-left" aria-hidden="true"></i></button><span class="ylsearch-page-label"></span><button type="button" class="btn btn-sm ylsearch-page-next"><i class="fas fa-chevron-right" aria-hidden="true"></i></button></nav>');
		this._ui.toolbar.append(this._ui.pagination);
		this._ui.toolbar.append(this._ui.listStyleButton.ui);
		this._ui.loadingIndicator = this._ui.toolbar.find('.progress');
		this._ui.infoLabel = this._ui.toolbar.find('.info-label');
		this._ui.previousPage = this._ui.pagination.find('.ylsearch-page-previous');
		this._ui.nextPage = this._ui.pagination.find('.ylsearch-page-next');
		this._ui.pageLabel = this._ui.pagination.find('.ylsearch-page-label');
		this._ui.previousPage.on('click', () => this._requestPage(this._page - 1));
		this._ui.nextPage.on('click', () => this._requestPage(this._page + 1));
		this._ui.listStyleButton.ui.on('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.toggleDisplayStyle();
		});
		this._initContextMenu();
		this._ui.list.ui.on('contextmenu', (event) => {
			if ( event && event.preventDefault ) event.preventDefault();
			if ( event && event.stopPropagation ) event.stopPropagation();
			let item = $(event.target).closest('li');
			if ( item.length ) this._ui.list.ensureSelectionForElement(item);
			this._showContextMenu(event.clientX, event.clientY);
		});
		this.setDisplayPanel(this._ui.panel);
		this.setDisplayStyle('icon');
		this._setIndicatorState();
	}

	prepareElementLoading() {
		this._hasSearched = true;
		this._loading = true;
		this._errorMessage = '';
		this._contents = [];
		this._total = 0;
		this._page = 1;
		this._pageCount = 1;
		this._ui.list.contents = [];
		this._setIndicatorState();
		this.updateLanguage();
	}

	setContents(contents) {
		this._hasSearched = true;
		this._contents = Array.isArray(contents) ? contents : [];
		this._total = this._contents.length;
		this._page = 1;
		this._pageCount = 1;
		this._loading = false;
		this._errorMessage = '';
		if ( this._contents.length > 80 ) this.setDisplayStyle('list');
		this._ui.list.contents = this._contents;
		this._loadPendingPreviews();
		this._setIndicatorState();
		this.updateLanguage();
	}

	setSearchResponse(response = {}) {
		this._hasSearched = true;
		this._contents = Array.isArray(response.results) ? response.results : [];
		this._total = Number.isFinite(Number(response.total)) ? Number(response.total) : this._contents.length;
		this._page = Number.isFinite(Number(response.page)) ? Math.max(1, Number(response.page)) : 1;
		this._pageCount = Number.isFinite(Number(response.pageCount)) ? Math.max(1, Number(response.pageCount)) : 1;
		this._loading = false;
		this._errorMessage = '';
		this._ui.list.contents = this._contents;
		this._loadPendingPreviews();
		this._setIndicatorState();
		this.updateLanguage();
	}

	setError(message = '') {
		this._hasSearched = true;
		this._loading = false;
		this._contents = [];
		this._total = 0;
		this._page = 1;
		this._pageCount = 1;
		this._errorMessage = (typeof message === 'string' && message.trim().length > 0)
			? message.trim()
			: t('search.failureDetail');
		this._ui.list.contents = [];
		this._setIndicatorState();
		this.updateLanguage();
	}

	setDisplayStyle(style) {
		this._ui.list.displayStyle = style;
		this._updateDisplayStyleControls();
		this._loadPendingPreviews();
	}

	toggleDisplayStyle() {
		this.setDisplayStyle(this._ui.list.displayStyle === 'list' ? 'icon' : 'list');
	}

	updateLanguage() {
		this._ui.list.updateLanguage();
		this.title = t('search.results');
		if ( !this._hasSearched && !this._loading ) this._ui.infoLabel.text('');
		else if ( this._loading ) this._ui.infoLabel.text(t('search.loadingResults'));
		else if ( this._errorMessage.length > 0 ) this._ui.infoLabel.text(t('search.failed'));
		else this._ui.infoLabel.text(tp('search.count', this._total));
		this._ui.previousPage.attr({'title': t('search.page.previous'), 'aria-label': t('search.page.previous')});
		this._ui.nextPage.attr({'title': t('search.page.next'), 'aria-label': t('search.page.next')});
		this._ui.pageLabel.text(t('search.page.label', {page: this._page, pages: this._pageCount}));
		if ( this._ui.contextMenuItems ) {
			this._ui.contextMenuItems.open.text(t('common.openElement'));
			this._ui.contextMenuItems.setProjectStart.text(t('common.setProjectStart'));
		}
		this._updateDisplayStyleControls();
		this._updateStatePresentation();
	}

	_setIndicatorState() {
		this._ui.listStyleButton.setEnabled(!this._loading && this._contents.length > 0);
		this._ui.infoLabel.closest('.ylbrowser-groupcontents-info').toggle(this._hasSearched || this._loading);
		this._ui.panel.attr('aria-busy', this._loading ? 'true' : 'false');
		this._ui.pagination.toggle(!this._loading && this._hasSearched && this._pageCount > 1);
		this._ui.previousPage.prop('disabled', this._loading || this._page <= 1);
		this._ui.nextPage.prop('disabled', this._loading || this._page >= this._pageCount);
		if ( this._loading ) this._ui.loadingIndicator.show();
		else this._ui.loadingIndicator.hide();
	}

	_updateStatePresentation() {
		let state = 'idle';
		let icon = 'fas fa-search';
		let title = t('search.state.idleTitle');
		let detail = t('search.state.idleDetail');
		if ( this._loading ) {
			state = 'loading';
			icon = 'fas fa-spinner fa-spin';
			title = t('search.state.loadingTitle');
			detail = t('search.state.loadingDetail');
		} else if ( this._errorMessage.length > 0 ) {
			state = 'error';
			icon = 'fas fa-exclamation-triangle';
			title = t('search.failed');
			detail = this._errorMessage;
		} else if ( this._hasSearched && this._contents.length === 0 ) {
			state = 'empty';
			icon = 'far fa-folder-open';
			title = t('search.state.emptyTitle');
			detail = t('search.state.emptyDetail');
		} else if ( this._contents.length > 0 ) state = 'results';

		this._ui.panel.attr('data-state', state);
		this._ui.state.toggle(state !== 'results');
		this._ui.list.ui.toggle(state === 'results');
		this._ui.state.find('i').attr('class', icon);
		this._ui.state.find('strong').text(title);
		this._ui.state.find('span').text(detail);
	}

	_updateDisplayStyleControls() {
		if ( this._ui.list.displayStyle === 'list' ) this._ui.listStyleButton.ui.attr('title', t('common.showIconView'));
		else this._ui.listStyleButton.ui.attr('title', t('common.showListView'));
	}

	_loadPendingPreviews() {
		if ( this._ui.list.displayStyle !== 'icon' ) return;
		for ( let infoUI of this._ui.list.itemUIs ) {
			if ( infoUI && infoUI.needsPreview ) this.emitIntent('search-results-load-preview', {infoUI: infoUI});
		}
	}

	_initContextMenu() {
		let view = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				view._handleContextMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.open = this._ui.contextMenu.addItem('', 'open');
		this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.setProjectStart = this._ui.contextMenu.addItem('', 'setProjectStart');
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		if ( !this._ui.contextMenuItems ) return;
		let selection = this.getSelection();
		let hasSingleSelection = Array.isArray(selection) && selection.length === 1;
		let canSetStart = this.emitIntent('project-start:can-set', {silent: true}) === true;
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.open, hasSingleSelection);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.setProjectStart, hasSingleSelection && canSetStart);
	}

	_showContextMenu(x, y) {
		if ( !this._ui.contextMenu ) return;
		this._updateContextMenuState();
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(x, y + 10);
	}

	_handleContextMenuAction(action) {
		void Promise.resolve(this.emitIntent('search-results-menu-action', {
			action: action,
			selection: this.getSelection()
		}));
		this._contextMenuOpen = false;
		if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
	}

	_requestPage(page) {
		if ( this._loading || page < 1 || page > this._pageCount || page === this._page ) return;
		this.emitIntent('search-page-change', {page: page});
	}
}
