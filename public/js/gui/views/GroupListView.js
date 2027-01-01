import GUIView from './GUIView.js';
import YLGroup from '../../model/YLGroup.js';
import YLQuickInfo from '../../model/YLQuickInfo.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import UIButton from '../UIButton.js';
import YLContextMenu from '../YLContextMenu.js';
import {t} from '../../util/Localization.js';
import {createLegacyTransferPayload, writeLegacyTransfer} from '../../util/LegacyTransfer.js';

/**
 * @author Jens-Martin Loebel
 */
export default class GroupListView extends GUIView {
	constructor (component, importGroup, trashGroup, defaultLang) {
		super('Gruppen', '#21498A');

		this.component = component;
		this._importGroup = importGroup;
		this._trashGroup = trashGroup;
		this._defLang = defaultLang;
		this._groups = null;
		this._group = null;
		this._dropTarget = null;
		this._contextMenuOpen = false;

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
		// panel
		this._ui.panelTemplate = '<div class="ylbrowser-grouplistview"><ul class="ylbrowser-grouplist list-group list-group-flush"><li class="import-group-item list-group-item list-group-item-action d-flex justify-content-between align-items-center"><span><i class="fas fa-inbox"></i>&nbsp;Import</span><span class="list-item-count badge text-bg-light rounded-pill">&nbsp;&nbsp;</span></li></ul><ul class="ylbrowser-grouplist ylbrowser-grouplist-main list-group list-group-flush">  <li class="loading-group-item list-group-item list-group-item-secondary"><span><i class="fas fa-spinner fa-spin"></i></span></li>   </ul><ul class="ylbrowser-grouplist list-group list-group-flush"><li class="trash-group-item list-group-item list-group-item-action d-flex justify-content-between align-items-center"><span><i class="far fa-trash-alt"></i>&nbsp;Papierkorb</span><span class="list-item-count badge text-bg-light rounded-pill">&nbsp;&nbsp;</span></li></ul></div>';
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.list = this._ui.panel.find('ul.ylbrowser-grouplist-main');
		this._ui.import = this._ui.panel.find('.import-group-item');
		this._ui.trash = this._ui.panel.find('.trash-group-item');
		this._ui.listitems = new WeakMap();

		// toolbar buttons
		this._ui.addButton = new UIButton('add');
		this._ui.removeButton = new UIButton('remove');
		this._ui.toolbar.append(this._ui.addButton.ui);
		this._ui.toolbar.append(this._ui.removeButton.ui);

		// item templates
		this._ui.listitemTemplate = '<li class="list-group-item list-group-item-action d-flex justify-content-between align-items-center"><span class="list-item-title"></span><span class="list-item-count badge text-bg-light rounded-pill">&nbsp;&nbsp;</span></li>';
		this._initContextMenu();

		let view = this;
		this._ui.import.attr('data-group-id', this._importGroup ? this._importGroup.id : '');
		this._ui.trash.attr('data-group-id', this._trashGroup ? this._trashGroup.id : '');
		this._ui.panel.on('click', 'li.list-group-item-action', function(event) {
			let group = view._resolveGroupFromUI($(this));
			if ( group ) view.emitIntent('group-list-select', {group: group, event: event});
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

	}

	updateLanguage() {
		this.title = t('groups.title');
		this._ui.import.find('span').first().html('<i class="fas fa-inbox" aria-hidden="true"></i>&nbsp;' + t('groups.import'));
		this._ui.trash.find('span').first().html('<i class="far fa-trash-alt" aria-hidden="true"></i>&nbsp;' + t('groups.trash'));
		this._ui.addButton.ui.attr('title', t('groups.new'));
		this._ui.removeButton.ui.attr('title', t('groups.delete'));
		if ( this._ui.contextMenuItems ) {
			this._ui.contextMenuItems.createGroupLabel.text(t('groups.create'));
			this._ui.contextMenuItems.removeGroup.text(t('groups.delete'));
			this._ui.contextMenuItems.setProjectStart.text(t('common.setProjectStart'));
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

	updateUI() {
		let canEdit = !!this.emitIntent('group-list-can-edit', {group: this._group});
		this._ui.addButton.setEnabled(canEdit);
		this._ui.removeButton.setEnabled( (this._group instanceof YLGroup) && this._group.type == 'regular' && canEdit );
		this._updateContextMenuState();

		if (this._groups)  for (let group of this._groups) {
			let groupUI = this._ui.listitems.get(group);
			this._setGroupItemTitle(group, groupUI);
			if ( groupUI ) groupUI.attr('draggable', group.type === 'regular' && canEdit);
		};

		// scroll to selected element
		let view = this;
		if ( this._group && this.getGroupUI(this._group) ) {
			let ui = this.getGroupUI(this._group);
			setTimeout(function() {view.scrollIntoView(ui);}, 0);
		}
	}



	addGroup(group) {
		if ( !(group instanceof YLGroup) ) return;

		this._groups.push(group);
		this._ui.listitems.set(group, this._createGroupListItem(group));
		this._ui.list.append(this._ui.listitems.get(group));
	}

	removeGroup(group) {
		if ( !(group instanceof YLGroup) ) return;
		if ( this._groups.indexOf(group) < 0 ) return;
		let ui = this.getGroupUI(group);
		if ( !ui ) return;
		let index = ui.index();
		// remove from UI
		this._ui.listitems.delete(group);
		ui.remove();
		// remove from model
		this._groups.splice(index,1);
		// trigger select of new list item
		index = Math.max(0, index-1);
		if ( index > this._groups.length ) this.getGroupUI(this._importGroup).click();
		else this.getGroupUI(this._groups[index]).click();
	}

	setGroups(groups = null) {
		if ( groups ) this._groups = groups;

		if ( this._groups ) {
			this._ui.list.empty();
			this._ui.listitems = new WeakMap();
			for (let group of this._groups) {
				this._ui.listitems.set(group, this._createGroupListItem(group));
				this._ui.list.append(this._ui.listitems.get(group));
				this.loadBadge(group);
			};
		}

	}

	loadBadge(group) {
		if ( !group || !(group instanceof YLGroup) ) return;
		this.emitIntent('group-list-load-badge', {group: group});
	}

	setBadge(group, badge) {
		if ( !group || !(group instanceof YLGroup) ) return;
		if ( badge == null || badge < 0 ) badge = "&nbsp;&nbsp;";

		let badgeUI = this.getGroupUI(group);
		if ( !badgeUI ) return;
		badgeUI = badgeUI.find('.list-item-count');

		badgeUI.html(badge);
	}


	getCurrentGroup() {
		return this._group;
	}

	getGroups() {
		return Array.isArray(this._groups) ? this._groups.slice() : [];
	}

	setSelectedGroup(group) {
		if ( group != null && !(group instanceof YLGroup) ) return;
		if ( this._group == group ) return;
		if ( this._group && this.getGroupUI(this._group) ) this.getGroupUI(this._group).removeClass('active');
		this._group = group || null;
		if ( this.getGroupUI(this._group) ) this.getGroupUI(this._group).addClass('active');

		this.updateUI();
	}

	getGroupUI(group) {
		if ( !(group instanceof YLGroup) ) return null;
		if ( group.type == 'import' ) return this._ui.import;
		if ( group.type == 'trash' ) return this._ui.trash;
		return this._ui.listitems.get(group);
	}

	_createGroupListItem(group) {
		let item = $(this._ui.listitemTemplate);
		item.attr('data-group-id', group.id);
		this._setGroupItemTitle(group, item);
		if ( group.type === 'regular' ) {
			item.attr('draggable', true);
			item.data('group', group);
			item.on('dragstart', function(event) {
				let dt = event.originalEvent ? event.originalEvent.dataTransfer : null;
				let dragGroup = $(this).data('group');
				if ( !dt || !(dragGroup instanceof YLGroup) ) return;
				let payload = createLegacyTransferPayload('GroupListView', [{
						baseID: dragGroup.id,
						type: 'HIGroup',
						uuid: dragGroup.uuid,
						title: $(this).find('.list-item-title').text()
					}], {projectID: dragGroup.projectID});
				if ( !writeLegacyTransfer(dt, payload, {effectAllowed: 'all'}) ) event.preventDefault();
			});
		}
		return item;
	}

	_setGroupItemTitle(group, item) {
		if ( !(group instanceof YLGroup) || !item ) return;
		let record = MetadataHelper.getDefaultMetadataRecord(group, this._defLang);
		let title = MetadataHelper.findValue('HIBase', 'title', record);
		if ( !title || title.length == 0 ) title = group.uuid;
		item.find('.list-item-title').text(title);
	}

	_resolveGroupFromUI(item) {
		if ( !item || item.length === 0 ) return null;
		if ( item.hasClass('import-group-item') ) return this._importGroup;
		if ( item.hasClass('trash-group-item') ) return this._trashGroup;
		let groupID = Number(item.attr('data-group-id'));
		if ( !Number.isFinite(groupID) ) return null;
		return (this._groups || []).find((group) => group.id === groupID) || null;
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

	_initContextMenu() {
		let view = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				view._handleContextMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.createGroup = this._ui.contextMenu.addItem('', 'create', {html: '<span class="yl-context-icon yl-context-icon-create"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.removeGroup = this._ui.contextMenu.addItem('', 'remove');
		this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.setProjectStart = this._ui.contextMenu.addItem('', 'setProjectStart');
		this._ui.contextMenuItems.createGroupLabel = this._ui.contextMenuItems.createGroup.find('.yl-context-label');
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		if ( !this._ui.contextMenuItems ) return;
		let canEdit = !!this.emitIntent('group-list-can-edit', {group: this._group});
		let canRemove = canEdit && this._group instanceof YLGroup && this._group.type === 'regular';
		let canSetStart = this.emitIntent('project-start:can-set', {silent: true}) === true;
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.createGroup, canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeGroup, canRemove);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.setProjectStart, canSetStart && this._group instanceof YLGroup && this._group.type === 'regular');
	}

	async _handleContextMenu(event, item) {
		if ( event && event.preventDefault ) event.preventDefault();
		if ( event && event.stopPropagation ) event.stopPropagation();
		let group = this._resolveGroupFromUI(item);
		if ( !group ) return;
		if ( !this._group || this._group.id !== group.id ) {
			let selected = await Promise.resolve(this.emitIntent('group-list-select', {group: group, event: event}));
			if ( !selected ) return;
		}
		this._updateContextMenuState();
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(event.clientX, event.clientY + 10);
	}

	_handleContextMenuAction(action) {
		void Promise.resolve(this.emitIntent('group-list-menu-action', {
			action: action,
			group: this._group
		}));
		this._contextMenuOpen = false;
		if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
	}

	_handleDragOver(event, item) {
		let group = this._resolveGroupFromUI(item);
		if ( !group ) return;
		let dropEffect = this.emitIntent('group-list-dragover', {group: group, event: event});
		if ( dropEffect === false ) return;
		event.preventDefault();
		if ( event.originalEvent && event.originalEvent.dataTransfer && typeof dropEffect === 'string' ) event.originalEvent.dataTransfer.dropEffect = dropEffect;
		this._setDropTarget(item);
	}

	_handleDragLeave(event, item) {
		let related = $(event.relatedTarget);
		if ( related.length && related.closest(item).length ) return;
		this._clearDropTarget();
	}

	_handleDrop(event, item) {
		let group = this._resolveGroupFromUI(item);
		if ( !group ) return;
		event.preventDefault();
		event.stopPropagation();
		this._clearDropTarget();
		let bounds = item[0].getBoundingClientRect();
		let insertAfter = event.originalEvent && event.originalEvent.clientY > (bounds.top + bounds.height / 2);
		void Promise.resolve(this.emitIntent('group-list-drop', {group: group, event: event, insertAfter: insertAfter}));
	}

}
