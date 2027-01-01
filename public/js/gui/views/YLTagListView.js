import GUIView from './GUIView.js';
import YLGroup from '../../model/YLGroup.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import UIButton from '../UIButton.js';
import YLContextMenu from '../YLContextMenu.js';
import {t} from '../../util/Localization.js';
import {createLegacyTransferPayload, writeLegacyTransfer} from '../../util/LegacyTransfer.js';

export default class YLTagListView extends GUIView {
	constructor(component, defaultLang) {
		super(t('tags.title'), '#21498A');

		this.component = component;
		this._defLang = defaultLang;
		this._tags = [];
		this._tag = null;
		this._dropTarget = null;
		this._contextMenuOpen = false;
		this._interactionEnabled = true;

		this.initComponents();
		this.updateLanguage();
		this.setDisplayPanel(this._ui.panel);
		this.updateUI();
	}

	setDefaultLanguage(defaultLang) {
		this._defLang = defaultLang;
		this.updateUI();
	}

	get addButton() {
		return this._ui.addButton;
	}

	get removeButton() {
		return this._ui.removeButton;
	}

	initComponents() {
		this._preferredWidth = 200;
		this._preferredHeight = 420;
		this._ui.panelTemplate = '<div class="ylbrowser-grouplistview ylbrowser-taglistview"><ul class="ylbrowser-grouplist ylbrowser-grouplist-main list-group list-group-flush"><li class="loading-group-item list-group-item list-group-item-secondary"><span><i class="fas fa-spinner fa-spin"></i></span></li></ul></div>';
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.list = this._ui.panel.find('ul.ylbrowser-grouplist-main');
		this._ui.listitems = new WeakMap();

		this._ui.addButton = new UIButton('add');
		this._ui.removeButton = new UIButton('remove');
		this._ui.toolbar.append(this._ui.addButton.ui);
		this._ui.toolbar.append(this._ui.removeButton.ui);

		this._ui.listitemTemplate = '<li class="list-group-item list-group-item-action d-flex align-items-center"><i class="fas fa-tag text-secondary me-2"></i><span class="list-item-title flex-grow-1"></span></li>';
		this._initContextMenu();

		let view = this;
		this._ui.panel.on('click', 'li.list-group-item-action', function(event) {
			if ( !view._interactionEnabled ) return;
			let tag = view._resolveTagFromUI($(this));
			if ( tag ) view.emitIntent('tag-list-select', {tag: tag, event: event});
		});
		this._ui.panel.on('dragover', 'li.list-group-item-action', function(event) {
			view._handleDragOver(event, $(this));
		});
		this._ui.panel.on('dragleave', 'li.list-group-item-action', function(event) {
			view._handleDragLeave(event, $(this));
		});
		this._ui.panel.on('drop', 'li.list-group-item-action', function(event) {
			view._handleDrop(event, $(this));
		});
		this._ui.panel.on('contextmenu', 'li.list-group-item-action', function(event) {
			void view._handleContextMenu(event, $(this));
		});
		this._ui.panel.on('contextmenu', function(event) {
			if ( $(event.target).closest('li.list-group-item-action').length > 0 ) return;
			void view._handleEmptyContextMenu(event);
		});
	}

	updateLanguage() {
		this.title = t('tags.title');
		this._ui.addButton.ui.attr('title', t('tags.new'));
		this._ui.removeButton.ui.attr('title', t('tags.delete'));
		if ( this._ui.contextMenuItems ) {
			this._ui.contextMenuItems.createTagLabel.text(t('tags.new'));
			this._ui.contextMenuItems.removeTag.text(t('tags.delete'));
		}
	}

	updateUI() {
		let canEdit = !!this.emitIntent('tag-list-can-edit', {tag: this._tag});
		let hasTags = this._tags.length > 0;
		this._ui.addButton.setEnabled(canEdit);
		this._ui.removeButton.setEnabled(hasTags && canEdit);
		this._updateContextMenuState();

		for ( let tag of this._tags ) {
			let tagUI = this._ui.listitems.get(tag);
			this._setTagItemTitle(tag, tagUI);
			if ( tagUI ) tagUI.attr('draggable', canEdit && this._interactionEnabled);
		}

		if ( this._tag && this.getTagUI(this._tag) ) {
			let view = this;
			let ui = this.getTagUI(this._tag);
			setTimeout(function() { view.scrollIntoView(ui); }, 0);
		}
	}

	scrollIntoView(ui) {
		if ( !ui ) return;
		if ( ui.position().top < 0 ) {
			let pos = ui.scrollParent().scrollTop() + ui.position().top;
			ui.scrollParent().stop().animate({ scrollTop: pos }, 100);
		} else if ( (ui.position().top + ui.height() + 5) > ui.scrollParent().height() ) {
			let pos = ui.position().top + ui.height() + 5 - ui.scrollParent().height() + ui.scrollParent().scrollTop();
			ui.scrollParent().stop().animate({ scrollTop: pos }, 100);
		}
	}

	setInteractionEnabled(enabled) {
		this._interactionEnabled = enabled !== false;
		this._ui.panel.toggleClass('ylbrowser-list-disabled', !this._interactionEnabled);
		this._ui.panel.attr('aria-disabled', this._interactionEnabled ? 'false' : 'true');
		if ( !this._interactionEnabled ) {
			this._clearDropTarget();
			this._contextMenuOpen = false;
			if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
		}
		for ( let tag of this._tags ) {
			let tagUI = this.getTagUI(tag);
			if ( tagUI ) tagUI.attr('draggable', this._interactionEnabled && !!this.emitIntent('tag-list-can-edit', {tag}));
		}
	}

	getCurrentTag() {
		return this._tag;
	}

	getCurrentGroup() {
		return this.getCurrentTag();
	}

	setTags(tags=null) {
		let selectedTagID = this._tag instanceof YLGroup ? this._tag.id : null;
		this._tags = Array.isArray(tags) ? tags.filter((tag) => tag instanceof YLGroup && tag.type === 'tag') : [];
		this._groups = this._tags;
		this._ui.list.empty();
		this._ui.listitems = new WeakMap();
		for ( let tag of this._tags ) {
			let item = this._createTagListItem(tag);
			this._ui.listitems.set(tag, item);
			this._ui.list.append(item);
		}
		let selectedTag = this._tags.find((tag) => tag.id === selectedTagID) || null;
		if ( !selectedTag && this._tags.length > 0 ) selectedTag = this._tags[0];
		this.setSelectedTag(selectedTag);
	}

	setSelectedTag(tag) {
		if ( tag != null && !(tag instanceof YLGroup) ) return;
		if ( this._tag && this.getTagUI(this._tag) ) this.getTagUI(this._tag).removeClass('active');
		this._tag = tag || null;
		if ( this._tag && this.getTagUI(this._tag) ) this.getTagUI(this._tag).addClass('active');
		this.updateUI();
	}

	setSelectedGroup(tag) {
		this.setSelectedTag(tag);
	}

	setGroups(tags=null) {
		this.setTags(tags);
	}

	getTagUI(tag) {
		if ( !(tag instanceof YLGroup) ) return null;
		return this._ui.listitems.get(tag) || null;
	}

	updateTag(tag) {
		if ( !(tag instanceof YLGroup) ) return;
		let knownTag = this._tags.find((entry) => entry.id === tag.id);
		if ( !knownTag ) return;
		knownTag.model = tag.model;
		this._setTagItemTitle(knownTag, this.getTagUI(knownTag));
		if ( this._tag && this._tag.id === knownTag.id ) this._tag = knownTag;
		this.updateUI();
	}

	updateGroup(tag) {
		this.updateTag(tag);
	}

	loadBadge(group) {
		return null;
	}

	setBadge(group, badge) {
		return null;
	}

	_getTagDisplayTitle(tag) {
		if ( !(tag instanceof YLGroup) ) return '';
		let record = MetadataHelper.getDefaultMetadataRecord(tag, this._defLang);
		let title = MetadataHelper.findValue('HIBase', 'title', record);
		if ( title && title.length > 0 ) return title;
		if ( tag.uuid && tag.uuid.length > 0 ) {
			let uuidParts = tag.uuid.split('-');
			let uuidSuffix = uuidParts.length > 0 ? uuidParts[uuidParts.length - 1] : tag.uuid;
			return 'Tag (' + uuidSuffix + ')';
		}
		return 'Tag (' + tag.id + ')';
	}

	_createTagListItem(tag) {
		let item = $(this._ui.listitemTemplate);
		item.attr('data-tag-id', tag.id);
		this._setTagItemTitle(tag, item);
		item.attr('draggable', true);
		item.data('tag', tag);
		item.on('dragstart', function(event) {
			let dt = event.originalEvent ? event.originalEvent.dataTransfer : null;
			let dragTag = $(this).data('tag');
			if ( !dt || !(dragTag instanceof YLGroup) ) return;
			let payload = createLegacyTransferPayload('TagListView', [{
					baseID: dragTag.id,
					type: 'HIGroup',
					uuid: dragTag.uuid,
					title: $(this).find('.list-item-title').text()
				}], {projectID: dragTag.projectID});
			if ( !writeLegacyTransfer(dt, payload, {effectAllowed: 'link'}) ) event.preventDefault();
		});
		return item;
	}

	_setTagItemTitle(tag, item) {
		if ( !(tag instanceof YLGroup) || !item ) return;
		item.find('.list-item-title').text(this._getTagDisplayTitle(tag));
	}

	_resolveTagFromUI(item) {
		if ( !item || item.length === 0 ) return null;
		let tagID = Number(item.attr('data-tag-id'));
		if ( !Number.isFinite(tagID) ) return null;
		return this._tags.find((tag) => tag.id === tagID) || null;
	}

	_initContextMenu() {
		let view = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				view._handleContextMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.createTag = this._ui.contextMenu.addItem('', 'create', {html: '<span class="yl-context-icon yl-context-icon-create"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.removeTag = this._ui.contextMenu.addItem('', 'remove');
		this._ui.contextMenuItems.createTagLabel = this._ui.contextMenuItems.createTag.find('.yl-context-label');
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		if ( !this._ui.contextMenuItems ) return;
		let canEdit = !!this.emitIntent('tag-list-can-edit', {tag: this._tag});
		let canRemove = canEdit && this._tags.length > 0;
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.createTag, canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeTag, canRemove);
	}

	async _handleContextMenu(event, item) {
		if ( !this._interactionEnabled ) return;
		if ( event && event.preventDefault ) event.preventDefault();
		if ( event && event.stopPropagation ) event.stopPropagation();
		let tag = this._resolveTagFromUI(item);
		if ( !tag ) return;
		if ( !this._tag || this._tag.id !== tag.id ) {
			let selected = await Promise.resolve(this.emitIntent('tag-list-select', {tag: tag, event: event}));
			if ( !selected ) return;
		}
		this._updateContextMenuState();
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(event.clientX, event.clientY + 10);
	}

	async _handleEmptyContextMenu(event) {
		if ( !this._interactionEnabled ) return;
		if ( event && event.preventDefault ) event.preventDefault();
		if ( event && event.stopPropagation ) event.stopPropagation();
		this._updateContextMenuState();
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(event.clientX, event.clientY + 10);
	}

	_handleContextMenuAction(action) {
		void Promise.resolve(this.emitIntent('tag-list-menu-action', {
			action: action,
			tag: this._tag
		}));
		this._contextMenuOpen = false;
		if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
	}

	_setDropTarget(target) {
		if ( this._dropTarget && target && this._dropTarget[0] === target[0] ) return;
		this._clearDropTarget();
		this._dropTarget = target;
		if ( this._dropTarget ) this._dropTarget.addClass('yl-group-drop-target');
	}

	_clearDropTarget() {
		if ( this._dropTarget ) this._dropTarget.removeClass('yl-group-drop-target');
		this._dropTarget = null;
	}

	_handleDragOver(event, item) {
		if ( !this._interactionEnabled ) return;
		let tag = this._resolveTagFromUI(item);
		if ( !tag ) return;
		let dropEffect = this.emitIntent('tag-list-dragover', {tag: tag, event: event});
		if ( dropEffect === false ) return;
		event.preventDefault();
		if ( event.originalEvent && event.originalEvent.dataTransfer && typeof dropEffect === 'string' ) event.originalEvent.dataTransfer.dropEffect = dropEffect;
		this._setDropTarget(item);
	}

	_handleDragLeave(event, item) {
		if ( !this._interactionEnabled ) {
			this._clearDropTarget();
			return;
		}
		let related = $(event.relatedTarget);
		if ( related.length && related.closest(item).length ) return;
		this._clearDropTarget();
	}

	_handleDrop(event, item) {
		if ( !this._interactionEnabled ) return;
		let tag = this._resolveTagFromUI(item);
		if ( !tag ) return;
		event.preventDefault();
		event.stopPropagation();
		this._clearDropTarget();
		void Promise.resolve(this.emitIntent('tag-list-drop', {tag: tag, event: event}));
	}
}
