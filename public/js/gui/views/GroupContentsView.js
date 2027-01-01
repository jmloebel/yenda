import GUIView from './GUIView.js';
import UIButton from '../UIButton.js';
import YLQuickInfoUI from '../YLQuickInfoUI.js';
import YLContentList from '../YLContentList.js';
import YLContextMenu from '../YLContextMenu.js';
import YLQuickInfo from '../../model/YLQuickInfo.js';
import {t, tp} from '../../util/Localization.js';
import {contentDropPosition} from '../../util/ContentDropPosition.js';

/**
 * @author Jens-Martin Loebel
 */
export default class GroupContentsView extends GUIView {

	constructor(component=null, options={}) {
		let viewOptions = Object.assign({mode: 'group'}, options || {});
		super(viewOptions.title || t('groups.contents'), '#21498A');
		this._component = component;
		this.component = component;
		this._options = Object.assign({allowProjectStart: viewOptions.mode !== 'tag'}, viewOptions);
		this._isTagMode = this._options.mode === 'tag';
		this._contents = [];
		this._loading = true;
		this._busy = false;
		this._busyMessage = '';
		this._currentGroup = null;
		this._preferredDisplayStyle = viewOptions.initialDisplayStyle === 'list' ? 'list' : 'icon';
		this._autoListThreshold = Number.isFinite(viewOptions.autoListThreshold) ? viewOptions.autoListThreshold : null;
		this._dropTarget = null;
		this._contextMenuOpen = false;

		this.initComponents();
		this.setDisplayStyle(this._preferredDisplayStyle, {rememberPreference: false});
		this.updateLanguage();
		this.setDisplayPanel(this._ui.panel);
		this.updateLanguage();
	}

	get loading() {
		return this._loading;
	}

	initComponents() {
		this._preferredWidth = 600;
		this._preferredHeight = 420;
		this._ui.toolbar.addClass('ylbrowser-groupcontents-toolbar');
		// panel
		this._ui.panelTemplate = '<ol class="ylcontentslist"></ol>';
		this._ui.list = new YLContentList(this._component, {autoLoadPreviews: false});
		this._ui.panel = this._ui.list.ui; // $(this._ui.panelTemplate);
		this._ui.listitems = new WeakMap();

		// toolbar items
		this._ui.optionsButton = new UIButton('options');
		this._ui.listStyleButton = new UIButton('group-liststyle', null, 'ylbrowser-groupcontents-style');
		this._ui.uploadButton = $('<button type="button" class="ylbrowser-groupcontents-upload"><i class="fas fa-upload" aria-hidden="true"></i></button>');
		this._ui.uploadInput = $('<input type="file" class="ylbrowser-groupcontents-upload-input" accept="image/*" multiple hidden tabindex="-1" />');
		this._ui.toolbar.append(this._ui.optionsButton.ui);
		if ( !this._isTagMode ) this._ui.toolbar.append(this._ui.uploadButton, this._ui.uploadInput);
		this._ui.contentsInfoTemplate = '<div class="ylbrowser-groupcontents-info yltoolbar-info"><span class="info-label">xx Elemente</span><div class="progress"><div class="progress-bar progress-bar-striped progress-bar-animated" role="progressbar" style="width: 100%"></div></div></div>';
		this._ui.toolbar.append($(this._ui.contentsInfoTemplate));
		this._ui.toolbar.append(this._ui.listStyleButton.ui);
		this._ui.loadingIndicator = this._ui.toolbar.find('.progress');
		this._ui.groupInfo = this._ui.toolbar.find('.info-label');
		this._initContextMenu();

		// events
		let view = this;
		this._ui.optionsButton.ui.on('click', function(event) {
			event.preventDefault();
			event.stopPropagation();
			view._showContextMenu();
		});
		this._ui.listStyleButton.ui.on('click', function(event) {
			event.preventDefault();
			event.stopPropagation();
			view.toggleDisplayStyle();
		});
		this._ui.uploadButton.on('click', function(event) {
			event.preventDefault();
			event.stopPropagation();
			if ( !view._ui.uploadButton.prop('disabled') ) view._ui.uploadInput.trigger('click');
		});
		this._ui.uploadInput.on('change', function(event) {
			let files = Array.from(event.currentTarget.files || []);
			event.currentTarget.value = '';
			if ( files.length > 0 ) void Promise.resolve(view.emitIntent('group-contents-file-import', {group: view._currentGroup, files}));
		});
		this._ui.content.on('dragenter', function(event) { view._handleDragEnter(event); });
		this._ui.content.on('dragover', function(event) { view._handleDragOver(event); });
		this._ui.content.on('dragleave', function(event) { view._handleDragLeave(event); });
		this._ui.content.on('drop', function(event) { view._handleDrop(event); });
		this._ui.list.ui.on('dragover', function(event) { view._handleDragOver(event); });
		this._ui.list.ui.on('dragleave', function(event) { view._handleDragLeave(event); });
		this._ui.list.ui.on('drop', function(event) { view._handleDrop(event); });
		this._ui.list.ui.on('contextmenu', function(event) { view._handleContextMenu(event); });

	}

	isInViewport(el) {
		if ( !(el instanceof HTMLElement) ) el = el[0];
		if ( !(el instanceof HTMLElement) ) return false;
		let rect = el.getBoundingClientRect();
		return ( rect.bottom >= 0 &&  rect.right >= 0
			&& rect.top <= (window.innerHeight || document.documentElement.clientHeight)
			&& rect.left <= (window.innerWidth || document.documentElement.clientWidth)
		);
	}

	updateLanguage() {
		this._ui.list.updateLanguage();
		this.title = this._options.titleKey ? t(this._options.titleKey) : (this._options.title || t('groups.contents'));
		this._ui.optionsButton.ui.attr('title', t('common.options'));
		this._ui.uploadButton.attr({title: t('groups.chooseImages'), 'aria-label': t('groups.chooseImages')});
		this._updateDisplayStyleControls();
		if ( this._ui.contextMenuItems ) {
			if ( this._ui.contextMenuItems.createSubmenuLabel ) this._ui.contextMenuItems.createSubmenuLabel.text(t('common.new'));
			if ( this._ui.contextMenuItems.newText ) this._ui.contextMenuItems.newText.text(t('groups.newText'));
			if ( this._ui.contextMenuItems.newURL ) this._ui.contextMenuItems.newURL.text(t('groups.newURL'));
			if ( this._ui.contextMenuItems.newLightTable ) this._ui.contextMenuItems.newLightTable.text(t('groups.newLightTable'));
			if ( this._ui.contextMenuItems.newObject ) this._ui.contextMenuItems.newObject.text(t('groups.newObject'));
			if ( this._ui.contextMenuItems.groupFromSelection ) this._ui.contextMenuItems.groupFromSelection.text(t(this._isTagMode ? 'groups.tagFromSelection' : 'groups.fromSelection'));
			if ( this._ui.contextMenuItems.removeSelection ) this._ui.contextMenuItems.removeSelection.text(t(this._isTagMode ? 'groups.removeTagSelection' : 'groups.removeSelection'));
			if ( this._ui.contextMenuItems.setProjectStart ) this._ui.contextMenuItems.setProjectStart.text(t('common.setProjectStart'));
		}
		if ( this._busy ) this._ui.groupInfo.text(this._busyMessage || t('groups.importRunning'));
		else if ( this._loading ) this._ui.groupInfo.text(t('groups.loadingContents'));
		else if ( this._isTagMode && (!this._currentGroup || this._elementCount < 0) ) this._ui.groupInfo.text(t('groups.noTag'));
		else {
			if ( this._elementCount < 0 ) this._ui.groupInfo.text(t('groups.loadFailed'));
			else this._ui.groupInfo.text(tp('groups.elementCount', this._elementCount));
		}
	}

	_setIndicatorState() {
		let controlsEnabled = !this._loading && !this._busy;
		this._ui.optionsButton.setEnabled(controlsEnabled);
		this._ui.listStyleButton.setEnabled(controlsEnabled);
		let canImportFiles = controlsEnabled && !this._isTagMode && !!this._currentGroup && this._currentGroup.type !== 'trash'
			&& this.emitIntent('group-contents-can-edit', {group: this._currentGroup}) === true;
		this._ui.uploadButton.prop('disabled', !canImportFiles);
		if ( this._loading || this._busy ) this._ui.loadingIndicator.show();
		else this._ui.loadingIndicator.hide();
	}

	setBusyState(busy, message=t('groups.importRunning')) {
		this._busy = !!busy;
		this._busyMessage = this._busy ? message : '';
		this._setIndicatorState();
		this.updateLanguage();
	}

	getSelection() {
		return this._ui.list.selection;
	}

	_applyAutomaticDisplayStyle() {
		let displayStyle = this._preferredDisplayStyle;
		if ( Number.isFinite(this._autoListThreshold) && this._autoListThreshold > 0 && this._contents.length >= this._autoListThreshold ) displayStyle = 'list';
		this.setDisplayStyle(displayStyle, {rememberPreference: false});
	}

	_loadPendingPreviews() {
		if ( !this._ui.list || this._ui.list.displayStyle !== 'icon' ) return;
		for ( let infoUI of this._ui.list.itemUIs ) {
			if ( infoUI && infoUI.needsPreview ) this.emitIntent('group-contents-load-preview', {infoUI: infoUI});
		}
	}

	setDisplayStyle(style, {rememberPreference=true}={}) {
		let normalizedStyle = style === 'list' ? 'list' : 'icon';
		this._ui.list.displayStyle = normalizedStyle;
		if ( rememberPreference ) this._preferredDisplayStyle = normalizedStyle;
		this._updateDisplayStyleControls();
		if ( normalizedStyle === 'icon' ) this._loadPendingPreviews();
	}

	toggleDisplayStyle() {
		this.setDisplayStyle(this._ui.list.displayStyle === 'list' ? 'icon' : 'list', {rememberPreference: true});
	}




	getContents() {
		return this._contents;
	}

	getSortOrder() {
		let sortOrder = '';
		for (let content of this._contents) sortOrder += ','+content.baseID;

		return sortOrder.substring(1);
	}

	_initContextMenu() {
		let view = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				view._handleContextMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		if ( !this._isTagMode ) {
			this._ui.contextMenuItems.createSubmenu = this._ui.contextMenu.addSubmenu('', {html: '<span class="yl-context-icon yl-context-icon-create"></span><span class="yl-context-label"></span>'});
			this._ui.contextMenuItems.createSubmenuLabel = this._ui.contextMenuItems.createSubmenu.toggle.find('.yl-context-label');
			this._ui.contextMenuItems.newText = this._ui.contextMenuItems.createSubmenu.submenu.addItem('', 'newText');
			this._ui.contextMenuItems.newURL = this._ui.contextMenuItems.createSubmenu.submenu.addItem('', 'newURL');
			this._ui.contextMenuItems.newLightTable = this._ui.contextMenuItems.createSubmenu.submenu.addItem('', 'newLightTable');
			this._ui.contextMenuItems.newObject = this._ui.contextMenuItems.createSubmenu.submenu.addItem('', 'newObject');
			this._ui.contextMenu.addSeparator();
		}
		this._ui.contextMenuItems.groupFromSelection = this._ui.contextMenu.addItem('', 'groupFromSelection');
		this._ui.contextMenuItems.removeSelection = this._ui.contextMenu.addItem('', 'removeSelection');
		if ( !this._isTagMode ) {
			this._ui.contextMenu.addSeparator();
			this._ui.contextMenuItems.moveSelectionToTrash = this._ui.contextMenu.addItem('', 'moveSelectionToTrash', {html: '<span class="yl-context-icon yl-context-icon-trash"></span><span class="yl-context-label"></span>'});
			this._ui.contextMenuItems.moveSelectionToTrashLabel = this._ui.contextMenuItems.moveSelectionToTrash.find('.yl-context-label');
			this._ui.contextMenuItems.moveSelectionToTrashIcon = this._ui.contextMenuItems.moveSelectionToTrash.find('.yl-context-icon');
			if ( this._options.allowProjectStart !== false ) {
				this._ui.contextMenu.addSeparator();
				this._ui.contextMenuItems.setProjectStart = this._ui.contextMenu.addItem('', 'setProjectStart');
			}
		}
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		if ( !this._ui.contextMenuItems ) return;
		let selection = this.getSelection();
		let group = this._currentGroup;
		let canEdit = !!this.emitIntent('group-contents-can-edit', {group: group, selection: selection});
		let hasSelection = selection.length > 0;
		if ( this._isTagMode ) {
			let canModifySelection = canEdit && !!group && hasSelection;
			this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.groupFromSelection, canModifySelection);
			this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeSelection, canModifySelection);
			return;
		}
		let isTrashGroup = !!group && group.type === 'trash';
		let canCreate = canEdit && !!group && group.type !== 'trash';
		let canModifySelection = canCreate && hasSelection;
		let canSetStart = this.emitIntent('project-start:can-set', {silent: true}) === true;
		let hasSingleSelection = selection.length === 1 && selection[0] instanceof YLQuickInfo;
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.createSubmenu.toggle, canCreate);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.newText, canCreate);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.newURL, canCreate);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.newLightTable, canCreate);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.newObject, canCreate);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.groupFromSelection, canModifySelection);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeSelection, canModifySelection && group && group.type !== 'import');
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.moveSelectionToTrash, canEdit && hasSelection);
		if ( this._ui.contextMenuItems.setProjectStart ) this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.setProjectStart, canSetStart && hasSingleSelection);
		this._ui.contextMenuItems.moveSelectionToTrashLabel.text(isTrashGroup ? t('groups.deleteSelectionFromProject') : t('groups.moveSelectionToTrash'));
		this._ui.contextMenuItems.moveSelectionToTrashIcon
			.removeClass('yl-context-icon-trash yl-context-icon-delete')
			.addClass(isTrashGroup ? 'yl-context-icon-delete' : 'yl-context-icon-trash');
	}

	_showContextMenu(position=null) {
		if ( !this._ui.contextMenu ) return;
		this._updateContextMenuState();
		let x = null;
		let y = null;
		if ( position && Number.isFinite(position.x) && Number.isFinite(position.y) ) {
			x = position.x;
			y = position.y;
		} else {
			let offset = this._ui.optionsButton.ui.offset();
			x = offset ? offset.left + 28 : 0;
			y = offset ? offset.top + 22 : 0;
		}
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(x, y);
	}

	_hideContextMenu() {
		this._contextMenuOpen = false;
		if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
	}

	_handleContextMenu(event) {
		if ( event && event.preventDefault ) event.preventDefault();
		if ( event && event.stopPropagation ) event.stopPropagation();
		let item = $(event.target).closest('li');
		if ( item.length ) this._ui.list.ensureSelectionForElement(item);
		this._showContextMenu({x: event.clientX, y: event.clientY});
	}

	_handleContextMenuAction(action) {
		void Promise.resolve(this.emitIntent('group-contents-menu-action', {
			action: action,
			selection: this.getSelection(),
			group: this._currentGroup
		}));
		this._hideContextMenu();
	}

	_updateDisplayStyleControls() {
		if ( !this._ui.listStyleButton ) return;
		let button = this._ui.listStyleButton.ui;
		let iconMode = this._ui.list.displayStyle !== 'list';
		button.removeClass('ylbutton-group-liststyle ylbrowser-groupcontents-style ylbrowser-groupcontents-style-icon');
		button.addClass(iconMode ? 'ylbutton-group-liststyle' : 'ylbutton-group-iconstyle');
		if ( this._isTagMode ) button.attr('title', t(iconMode ? 'groups.iconToList' : 'groups.listToIcon'));
		else button.attr('title', t(iconMode ? 'common.showListView' : 'groups.tileView'));
	}




	setCurrentGroup(group) {
		this._currentGroup = group;
		this._setIndicatorState();
	}

	focusImageImport() {
		if ( this._isTagMode || this._ui.uploadButton.prop('disabled') ) return false;
		this._ui.uploadButton.addClass('first-session-attention').trigger('focus');
		window.setTimeout(() => this._ui.uploadButton.removeClass('first-session-attention'), 4000);
		return true;
	}

	getCurrentGroup() {
		return this._currentGroup;
	}

	prepareElementLoading() {
		this._contents = [];
		this._ui.list.contents = this._contents;
		this._elementCount = 0;
		this.setLoading(true);
	}

	setLoading(loading) {
		this._loading = loading;
		this._setIndicatorState();
		this.updateLanguage();
	}

	setContents(infoList) {
		this._contents = [];
		this._ui.list.contents = this._contents;
		this._ui.listitems = new WeakMap();

		if ( infoList != null ) {
			this._contents = infoList;
			this._elementCount = infoList.length;

			// sort contents
			this.sortContents();

			// add contents to UI
			this._ui.list.contents = this._contents;
			this._applyAutomaticDisplayStyle();

			this.setLoading(false);
		} else {
			this._elementCount = -1;
			this.setLoading(false);
		}
		this._updateContextMenuState();
	}

	updateQuickInfo(newInfo) {
		if ( !(newInfo instanceof YLQuickInfo) ) return false;
		if ( !this._ui.list.updateContent(newInfo) ) return false;
		this._updateContextMenuState();
		this._loadPendingPreviews();
		return true;
	}

	sortContents() {
		if ( this._contents == null || this._currentGroup == null ) return;

		let sortOrder = this._currentGroup.sortOrder.split(',').map(Number);
		if ( sortOrder.length == 1 && sortOrder[0] === 0 ) sortOrder = [];
		let sortOrderIndex = new Map();
		for ( let index = 0; index < sortOrder.length; index++ ) {
			if ( !sortOrderIndex.has(sortOrder[index]) ) sortOrderIndex.set(sortOrder[index], index);
		}
		let trailingIndex = sortOrder.length;
		this._contents = this._contents
			.map(function(content, index) {
				return {content: content, index: index};
			})
			.sort(function(a, b) {
				let left = sortOrderIndex.has(a.content.baseID) ? sortOrderIndex.get(a.content.baseID) : trailingIndex + a.index;
				let right = sortOrderIndex.has(b.content.baseID) ? sortOrderIndex.get(b.content.baseID) : trailingIndex + b.index;
				if ( left < right ) return -1;
				if ( left > right ) return 1;
				return a.index - b.index;
			})
			.map(function(entry) {
				return entry.content;
			});
	}


	/**
	 * Handler preview image loading
	 */
	previewLoadingListener(event) {
		let view = event.data;
		if (view) for (let content of view.getContents()) {
			let infoUI = view._ui.listitems.get(content);
			if ( infoUI && infoUI.needsPreview && view.isInViewport(infoUI.ui) ) view.emitIntent('group-contents-load-preview', {infoUI: infoUI});
		};
	}

	_getDropInfo(event) {
		const native = event?.originalEvent || event;
		const items = this._ui.list.ui.children('li');
		if ( items.length !== this._contents.length ) return null;
		const position = contentDropPosition(items.toArray().map(item => item.getBoundingClientRect()),
			{x: native?.clientX, y: native?.clientY}, this._ui.list.displayStyle);
		return position ? {...position, target: items.length ? items.eq(position.index) : null} : null;
	}

	_setDropTarget(target, insertAfter=false) {
		if ( this._dropTarget && target && this._dropTarget[0] === target[0] && this._dropInsertAfter === insertAfter ) return;
		this._clearDropTarget();
		this._dropTarget = target;
		this._dropInsertAfter = insertAfter;
		this._ui.content.addClass('ylbrowser-groupcontents-drop-zone-active');
		if ( this._dropTarget && this._dropTarget.length ) this._dropTarget.addClass('yl-groupcontents-drop-target')
			.addClass(insertAfter ? 'yl-groupcontents-drop-after' : 'yl-groupcontents-drop-before');
		else this._ui.list.ui.addClass('yl-groupcontents-drop-target');
	}

	_clearDropTarget() {
		if ( this._dropTarget ) this._dropTarget.removeClass('yl-groupcontents-drop-target yl-groupcontents-drop-before yl-groupcontents-drop-after');
		this._dropTarget = null;
		this._dropInsertAfter = false;
		this._ui.content.removeClass('ylbrowser-groupcontents-drop-zone-active');
		this._ui.list.ui.removeClass('yl-groupcontents-drop-target');
	}

	_handleDragEnter(event) {
		this._handleDragOver(event);
	}

	_handleDragOver(event) {
		let dropEffect = this.emitIntent('group-contents-dragover', {event: event, group: this._currentGroup});
		if ( dropEffect === false || this._loading || this._busy ) { this._clearDropTarget(); return; }
		let dropInfo = this._getDropInfo(event);
		if ( !dropInfo ) { this._clearDropTarget(); return; }
		event.preventDefault();
		if ( event.originalEvent && event.originalEvent.dataTransfer && typeof dropEffect === 'string' ) event.originalEvent.dataTransfer.dropEffect = dropEffect;
		this._setDropTarget(dropInfo.target, dropInfo.insertAfter);
	}

	_handleDragLeave(event) {
		let related = $(event.relatedTarget);
		if ( related.length && related.closest(this._ui.list.ui).length ) return;
		this._clearDropTarget();
	}

	_handleDrop(event) {
		event.preventDefault();
		event.stopPropagation();
		let dropInfo = this._getDropInfo(event);
		this._clearDropTarget();
		if ( !dropInfo || this._loading || this._busy
			|| this.emitIntent('group-contents-dragover', {event, group: this._currentGroup}) === false ) return;
		void Promise.resolve(this.emitIntent('group-contents-drop', {
			event: event,
			group: this._currentGroup,
			index: dropInfo.index,
			insertAfter: dropInfo.insertAfter
		}));
	}
}
