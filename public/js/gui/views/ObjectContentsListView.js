import GUIView from './GUIView.js';
import YLObjectContent from '../../model/YLObjectContent.js';
import YLObjectContentUI from '../YLObjectContentUI.js';
import UIButton from '../UIButton.js';
import YLContextMenu from '../YLContextMenu.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {t, tp} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class ObjectContentsListView extends GUIView {
	constructor(defLang, object) {
		super('Ansichten', '#6189CA');

		this._defLang = defLang;
		this._object = object;
		this._index = -1;
		this._contextMenuOpen = false;
		this._dropTarget = null;

		this.initComponents();
		this.updateLanguage();


		// sort contents
		this.sortObjectContent();

		this._populateList();
		this._restoreSelection();

		this.setDisplayPanel(this._ui.panel);
	}

	setDefaultLanguage(defLang) {
		this._defLang = defLang;
		let currentContent = this.getCurrentContent();
		this.refreshList(currentContent ? currentContent.id : null, true);
	}

	getCurrentContent() {
		if ( this._index < 0 ) return null;
		return this._object.views[this._index];
	}

	setSelectedContent(content) {
		if ( !content ) {
			this.setSelectedIndex(-1);
			return;
		}
		let index = -1;
		for (let objindex in this._object.views) if ( this._object.views[objindex].id == content.id ) index = objindex;
		this.setSelectedIndex(index);
	}

	getSelectedIndex() {
		return this._index;
	}

	setSelectedIndex(index) {
		if ( index < 0 ) {
			for (let content of this._object.views) {
				let contentUI = this.getContentUI(content);
				if ( contentUI ) contentUI.selected = false;
			}
			this._index = -1;
			this.updateUI();
			return;
		}
		if ( index >= this._object.views.length ) return;

		if ( this._index != index ) {
			for (let content of this._object.views) {
				let contentUI = this.getContentUI(content);
				if ( contentUI ) contentUI.selected = false;
			}
			this._index  = index;
			if ( index >= 0 ) {
				let selectedUI = this.getContentUI(this._object.views[this._index]);
				if ( selectedUI ) selectedUI.selected = true;
			}
		}
		this.updateUI();

		// scroll to selected element
		this.scrollIntoView();
	}

	refreshList(preferredContentID = null, preserveCurrentOrder = false) {
		let previousIndex = this._index;
		if ( !preserveCurrentOrder ) this.sortObjectContent();
		this._populateList();
		this._restoreSelection(preferredContentID, previousIndex);
		this.updateUI();
	}

	updateRendering(content) {
		let contentUI = this.getContentUI(content);
		if ( !contentUI && content instanceof YLObjectContent ) {
			let index = this._findIndexByContentID(content.id);
			if ( index >= 0 ) contentUI = this.getContentUI(this._object.views[index]);
		}
		if ( contentUI ) contentUI.updateUI();
	}


	getSortOrder() {
		let sortOrder = '';
		for (let content of this._object.views) sortOrder += ','+content.id;

		return sortOrder.substring(1);
	}

	sortObjectContent() {
		let sortOrder = (this._object.sortOrder || '').split(',').map(Number);
		if ( sortOrder.length == 1 && sortOrder[0] === 0 ) sortOrder = [];
		let remainingContents = [...this._object.views];
		let sortedContents = [];
		for (let contentID of sortOrder) {
			let contentIndex = remainingContents.findIndex((content) => content.id == contentID);
			if ( contentIndex >= 0 ) sortedContents.push(remainingContents.splice(contentIndex, 1)[0]);
		}
		this._object.views.splice(0, this._object.views.length, ...sortedContents, ...remainingContents);
		for (let content of this._object.views) {
			let contentUI = this.getContentUI(content);
			if ( contentUI ) {
				contentUI.ui.remove();
				this._ui.list.append(contentUI.ui);
			}
		}
	}

	getPopupMenu() {
		return this._ui.contextMenu;
	}

	showPopupMenu(x, y) {
		if (!this._ui.contextMenu) return;
		this._updateContextMenuState();
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(x, y + 10);
	}

	showDefaultPopupMenu() {
		if (!this._ui.optionsButton || !this._ui.optionsButton.ui || this._ui.optionsButton.ui.length < 1) return;
		let button = this._ui.optionsButton.ui.get(0);
		if (!button || typeof button.getBoundingClientRect !== 'function') return;
		let rect = button.getBoundingClientRect();
		this.showPopupMenu(rect.left, rect.bottom);
	}

	getDropInfo(event) {
		let target = $();
		let clientX = event && event.originalEvent ? event.originalEvent.clientX : event ? event.clientX : null;
		let clientY = event && event.originalEvent ? event.originalEvent.clientY : event ? event.clientY : null;
		if ( Number.isFinite(clientX) && Number.isFinite(clientY) ) {
			let pointedElement = document.elementFromPoint(clientX, clientY);
			if ( pointedElement ) target = $(pointedElement).closest('li');
		}
		if ( target.length === 0 ) target = $(event.target).closest('li');
		if ( !target.length ) return {index: this._object.views.length, insertAfter: false, target: null};
		let bounds = target[0].getBoundingClientRect();
		let insertAfter = event.originalEvent && event.originalEvent.clientY > (bounds.top + bounds.height / 2);
		return {index: target.index(), insertAfter: insertAfter, target: target};
	}

	setDropTarget(target) {
		if ( this._dropTarget && target && this._dropTarget[0] === target[0] ) return;
		this.clearDropTarget();
		this._dropTarget = target;
		if ( this._dropTarget && this._dropTarget.length ) this._dropTarget.addClass('yl-objectcontents-drop-target');
		else this._ui.list.addClass('yl-objectcontents-drop-target');
	}

	clearDropTarget() {
		if ( this._dropTarget ) this._dropTarget.removeClass('yl-objectcontents-drop-target');
		this._dropTarget = null;
		this._ui.list.removeClass('yl-objectcontents-drop-target');
	}


	/**
	 * Displays option popup menu in a default location (next to options button)
	 */

	getContentUI(content) {
		if ( !(content instanceof YLObjectContent) ) return null;
		return this._ui.listitems.get(content);
	}

	updateDefaultViewState() {
		for (let content of this._object.views) {
			let contentUI = this.getContentUI(content);
			if ( contentUI ) contentUI.starred = !!(this._object.defaultView && this._object.defaultView.id == content.id);
		}
		this._updateContextMenuState();
	}

	_populateList() {
		this._index = -1;
		this._ui.list.empty();
		this._ui.listitems = new WeakMap();
		for (let content of this._object.views) {
			let contentUI = new YLObjectContentUI(content, true, this._defLang);
			this._ui.listitems.set(content, contentUI);
			this._ui.list.append(contentUI.ui);
			if ( contentUI.needsPreview ) this.emitIntent('object-contents-load-preview', {infoUI: contentUI});
			if ( this._object.defaultView && this._object.defaultView.id == content.id ) contentUI.starred = true;
		}
	}

	_findIndexByContentID(contentID) {
		if ( !Number.isFinite(contentID) ) return -1;
		for (let index = 0; index < this._object.views.length; index++) {
			if ( this._object.views[index].id == contentID ) return index;
		}
		return -1;
	}

	_restoreSelection(preferredContentID = null, previousIndex = this._index) {
		let restoredIndex = this._findIndexByContentID(preferredContentID);
		if ( restoredIndex < 0 && previousIndex >= 0 && this._object.views.length > 0 ) restoredIndex = Math.min(previousIndex, this._object.views.length - 1);
		if ( restoredIndex < 0 && this._object.defaultView ) restoredIndex = this._findIndexByContentID(this._object.defaultView.id);
		if ( restoredIndex < 0 && this._object.views.length > 0 ) restoredIndex = 0;
		this.setSelectedIndex(restoredIndex);
	}

	_initContextMenu() {
		let view = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				view._handleMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.defaultView = this._ui.contextMenu.addCheckItem('', 'defaultView');
		this._ui.contextMenuItems.newInscription = this._ui.contextMenu.addItem('', 'newInscription', {html: '<span class="yl-context-icon yl-context-icon-create"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.moveToTrash = this._ui.contextMenu.addItem('', 'moveToTrash', {html: '<span class="yl-context-icon yl-context-icon-trash"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.setProjectStart = this._ui.contextMenu.addItem('', 'setProjectStart');
		this._ui.contextMenuItems.defaultViewLabel = this._ui.contextMenuItems.defaultView.find('.yl-context-label');
		this._ui.contextMenuItems.newInscriptionLabel = this._ui.contextMenuItems.newInscription.find('.yl-context-label');
		this._ui.contextMenuItems.moveToTrashLabel = this._ui.contextMenuItems.moveToTrash.find('.yl-context-label');
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		if (!this._ui.contextMenuItems) return;
		let canEdit = this.emitIntent('object-contents-can-edit');
		let currentContent = this.getCurrentContent();
		let hasSelection = currentContent instanceof YLObjectContent;
		let isDefaultSelection = !!(hasSelection && this._object.defaultView && this._object.defaultView.id == currentContent.id);
		let canSetStart = this.emitIntent('project-start:can-set', {silent: true}) === true;
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.defaultView, canEdit === true && hasSelection);
		this._ui.contextMenu.setItemChecked(this._ui.contextMenuItems.defaultView, isDefaultSelection);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.newInscription, canEdit === true);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.moveToTrash, canEdit === true && hasSelection);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.setProjectStart, canSetStart && hasSelection);
	}

	_handleMenuAction(action) {
		this.emitIntent('object-contents-menu-action', {action: action, content: this.getCurrentContent()});
		this._contextMenuOpen = false;
		if (this._ui.contextMenu) this._ui.contextMenu.hide();
	}

	scrollIntoView() {
		if ( this._index < 0 ) return;
		let ui = this.getContentUI(this._object.views[this._index]);
		if ( ui ) ui = ui.ui;
		if ( !ui ) return;
		if ( ui.position().top < 0 ) {
			let pos = ui.scrollParent().scrollTop() + ui.position().top;
			ui.scrollParent().stop().animate({ scrollTop: pos }, 200);
		} else if ( (ui.position().top + ui.height()) > ui.scrollParent().height() ) {
			let pos = ui.position().top + ui.height() - ui.scrollParent().height() + ui.scrollParent().scrollTop();
			ui.scrollParent().stop().animate({ scrollTop: pos }, 200);
		}
	}

	updateUI() {
		this._ui.viewCountLabel.text(tp('objects.count', this._object.views.length));

		let canEdit = this.emitIntent('object-contents-can-edit');
		this._ui.optionsButton.setEnabled(canEdit === true);
		this.updateDefaultViewState();
	}

	initComponents() {
		this._preferredWidth = 170;
		this._preferredHeight = 460;
		this._preferredGutter = '170px';
		// panel
		this._ui.panelTemplate = '<ol class="ylcontentslist"></ol>';

		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.list = this._ui.panel;
		this._ui.listitems = new WeakMap();

		// toolbar buttons
		this._ui.toolbarTemplate = '<div class="ylobjecteditor-contentlist-info yltoolbar-info">&nbsp;<span class="info-label text-dark"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.viewCountLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.optionsButton = new UIButton('options');
		this._ui.toolbar.append(this._ui.optionsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);
		this._initContextMenu();

		// events
		this._ui.optionsButton.ui.on('click', () => { this.showDefaultPopupMenu(); });
		this._ui.list.on('contextmenu', (e) => {
			if (e && e.preventDefault) e.preventDefault();
			if (e && e.stopPropagation) e.stopPropagation();
			let item = $(e.target).closest('li');
			if ( item.length ) {
				let index = item.index();
				if ( index >= 0 && index < this._object.views.length ) this.setSelectedContent(this._object.views[index]);
			}
			this.showPopupMenu(e.clientX, e.clientY);
		});

		this.updateUI();
	}

	updateLanguage() {
		for ( let content of this._object.views ) {
			let contentUI = this.getContentUI(content);
			if ( contentUI ) contentUI.updateUI();
		}
		this.title = t('objects.views');
		this._ui.optionsButton.ui.attr('title', t('objects.options'));
		if (!this._ui.contextMenuItems) return;
		if (this._ui.contextMenuItems.defaultViewLabel) this._ui.contextMenuItems.defaultViewLabel.text(t('objects.defaultView'));
		if (this._ui.contextMenuItems.newInscriptionLabel) this._ui.contextMenuItems.newInscriptionLabel.text(t('objects.newInscription'));
		if (this._ui.contextMenuItems.moveToTrashLabel) this._ui.contextMenuItems.moveToTrashLabel.text(t('objects.moveToTrash'));
		if (this._ui.contextMenuItems.setProjectStart) this._ui.contextMenuItems.setProjectStart.text(t('common.setProjectStart'));
	}



}
