import YLGroup from '../model/YLGroup.js';
import YLQuickInfo from '../model/YLQuickInfo.js';
import YLMessageTypes from '../events/YLMessageTypes.js';
import YLComponent from './YLComponent.js';
import GroupListView from '../gui/views/GroupListView.js';
import GroupContentsView from '../gui/views/GroupContentsView.js';
import GroupPropertyEditorView from '../gui/views/GroupPropertyEditorView.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {prepareDefaultEntityTitle} from '../util/DefaultEntityTitle.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../util/MetadataSavepoint.js';
import {readLegacyTransfer} from '../util/LegacyTransfer.js';
import {t, tp} from '../util/Localization.js';

export default class YLGroupBrowser extends YLComponent {
	
	constructor(group=null, options={}) {
		let browserOptions = Object.assign({
			componentTitle: t('groups.browser'),
			taskbarTitle: t('groups.browser'),
			componentClass: 'groupbrowser',
			silentRestore: false
		}, options || {});
		// init component frame
		super(browserOptions.componentTitle, browserOptions.taskbarTitle, browserOptions.componentClass);
		this._browserOptions = browserOptions;
		this._workspaceRestoreSilent = browserOptions.silentRestore === true;

		this._importGroup = this._usesSpecialGroups() ? YLEditor.manager.importGroup : null;
		this._trashGroup = this._usesSpecialGroups() ? YLEditor.manager.trashGroup : null;
		this._group = null;
		this._pendingLoadGroupID = null;
		this._setupBrowser(group);
	}

	_setupBrowser(initialReference=null) {
		this._groupListView = this._createListView();
		this._groupContentsView = this._createContentsView();
		this._metadataEditorView = this._createMetadataEditorView();

		this._bindToolbarButtons();

		// init group contents
		this._groupContentsView.prepareElementLoading();
	
		// register views
		this._views.push(this._groupListView);
		this._views.push(this._groupContentsView);
		this._views.push(this._metadataEditorView);
		this.initViews();
		this.configureHelpTour('groupbrowser', [
			{id: 'groups', selector: '.frame-panel1', icon: 'fas fa-folder'},
			{id: 'contents', selector: '.frame-panel2', icon: 'fas fa-th-large'},
			{id: 'metadata', selector: '.frame-panel3', icon: 'fas fa-pen'}
		]);
		this._syncSpecialGroups();

		let initialGroup = this._getInitialSelection(initialReference);
		this._loadInitialBadges();
		this._initializationPromise = this._initialize(initialGroup);
	}

	_usesSpecialGroups() {
		return true;
	}

	_createListView() {
		return new GroupListView(
			this,
			this._importGroup,
			this._trashGroup,
			this._getDefaultLanguageID()
		);
	}

	_createContentsView() {
		return new GroupContentsView(this, {
			initialDisplayStyle: 'icon',
			autoListThreshold: 80
		});
	}

	_createMetadataEditorView() {
		return new GroupPropertyEditorView(this);
	}

	_getDefaultSelection() {
		return this._importGroup;
	}

	_getInitialSelection(group=null) {
		return (group instanceof YLGroup) ? group : this._getDefaultSelection();
	}

	_loadInitialBadges() {
		if ( this._importGroup && this._groupListView && typeof this._groupListView.loadBadge === 'function' ) this._groupListView.loadBadge(this._importGroup);
		if ( this._trashGroup && this._groupListView && typeof this._groupListView.loadBadge === 'function' ) this._groupListView.loadBadge(this._trashGroup);
	}

	_clearCurrentSelection() {
		this._group = null;
		if ( this._groupListView && typeof this._groupListView.setSelectedGroup === 'function' ) this._groupListView.setSelectedGroup(null);
		if ( this._groupContentsView ) {
			this._groupContentsView.setCurrentGroup(null);
			this._groupContentsView.setContents([]);
		}
		if ( this._metadataEditorView ) {
			this._metadataEditorView.setGroup(null, this._getDefaultLanguageID());
			if ( typeof this._metadataEditorView.setTagCount === 'function' ) this._metadataEditorView.setTagCount(0);
		}
		this.title = this._browserOptions.componentTitle;
		this.taskbarTitle = this._browserOptions.taskbarTitle;
	}

	_loadGroups() {
		return YLEditor.manager.getGroups();
	}

	_loadGroupContents(group) {
		return YLEditor.manager.getGroupContents(group);
	}

	async _prepareSelection(group) {
		this._metadataEditorView.setTagCount(0);
		await this._refreshGroupTagCount(group);
	}

	async _applyLoadedContents(group, contents) {
		if ( this._groupListView && typeof this._groupListView.setBadge === 'function' ) this._groupListView.setBadge(group, contents.length);
		if ( this._groupContentsView.getCurrentGroup() && this._groupContentsView.getCurrentGroup().id === group.id ) {
			this._groupContentsView.setContents(contents);
			this._refreshGroupMetadata(group);
			await this._refreshGroupTagCount(group);
		}
	}

	_canPersistContentsSortOrder(group) {
		return group instanceof YLGroup && group.type === 'regular';
	}

	_syncSpecialGroups() {
		if ( !this._usesSpecialGroups() ) return;
		let importGroup = YLEditor.manager.importGroup || this._importGroup;
		let trashGroup = YLEditor.manager.trashGroup || this._trashGroup;
		if ( importGroup ) this._importGroup = importGroup;
		if ( trashGroup ) this._trashGroup = trashGroup;

		if ( this._groupListView ) {
			this._groupListView._importGroup = this._importGroup;
			this._groupListView._trashGroup = this._trashGroup;
			if ( this._groupListView._ui ) {
				this._groupListView._ui.import.attr('data-group-id', this._importGroup ? this._importGroup.id : '');
				this._groupListView._ui.trash.attr('data-group-id', this._trashGroup ? this._trashGroup.id : '');
			}
		}
	}

	async _initialize(initialGroup) {
		this._syncSpecialGroups();
		try {
			let groups = await this._loadGroups();
			let selectedGroup = this._setGroups(groups, initialGroup);
			if ( selectedGroup ) await this.selectGroup(selectedGroup, {force: true});
			else this._clearCurrentSelection();
		} catch (error) {
			this._groupListView.setGroups([]);
			this._clearCurrentSelection();
			if ( !this._workspaceRestoreSilent ) YLEditor.gui.reportError(error, null, this);
		}
	}

	_bindToolbarButtons() {
		this._groupListView.addButton.ui.on('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			void this._createGroup();
		});
		this._groupListView.removeButton.ui.on('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			void this._removeCurrentGroup();
		});
		this._metadataEditorView.saveButton.ui.on('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			void this.saveChanges();
		});
		this._metadataEditorView.resetButton.ui.on('click', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.discardChanges();
		});
	}
	
	/**
	 * respond to GUI close request, prompt user to save metadata or cancel operation
	 */
	async requestClose() {
		return this.askToSaveOrCancelChanges();
	}
	
	async askToSaveOrCancelChanges() {
		if ( this._savePromise ) return (await this._savePromise) && !this._metadataEditorView.hasChanges();
		if ( this._metadataEditorView.hasChanges() && YLEditor.gui.checkEditAbility(true) ) {
			let decision = await YLEditor.gui.displayUserChoiceDialog(t('groups.changedMetadata'), t('groups.saveChanges'));
			if ( decision == -1 ) return false;
			else if ( decision == 1 ) return (await this.saveChanges()) && !this._metadataEditorView.hasChanges();
		}
		return true;
	}
	
	
	
	get baseElement() {
		return this._group;
	}

	getWorkspaceType() {
		return 'group-browser';
	}

	getWorkspaceState() {
		let group = this._groupListView ? this._groupListView.getCurrentGroup() : this._group;
		return {groupID: group && Number.isFinite(group.id) ? group.id : null};
	}

	async restoreWorkspaceState() {
		try {
			await this._initializationPromise;
			return true;
		} finally {
			this._workspaceRestoreSilent = false;
		}
	}

	async focusImageImport() {
		try {
			await this._initializationPromise;
			if ( this._importGroup && (!this._group || this._group.id !== this._importGroup.id) ) {
				await this.selectGroup(this._importGroup);
			}
			return this._groupContentsView && typeof this._groupContentsView.focusImageImport === 'function'
				? this._groupContentsView.focusImageImport()
				: false;
		} catch (_error) {
			return false;
		}
	}

	handleViewIntent(intent, payload, sourceView) {
		this._syncSpecialGroups();
		switch (intent) {
		case 'group-list-can-edit':
		case 'group-metadata-can-edit':
		case 'group-contents-can-edit':
			return YLEditor.gui.checkEditAbility(true);
		case 'group-list-select':
			return this.selectGroup(payload ? payload.group : null);
		case 'group-list-menu-action':
			return this._handleGroupListMenuAction(payload ? payload.action : null, payload ? payload.group : null);
		case 'group-list-load-badge':
			return this._refreshGroupBadge(payload ? payload.group : null);
		case 'content-list-drag-context':
			return {
				projectID: YLEditor.manager && YLEditor.manager.getProject() ? YLEditor.manager.getProject().id : null,
				sourceGroupID: this._groupContentsView.getCurrentGroup() ? this._groupContentsView.getCurrentGroup().id : null,
				sourceGroupType: this._groupContentsView.getCurrentGroup() ? this._groupContentsView.getCurrentGroup().type : null
			};
		case 'group-list-dragover':
			return this._getGroupListDropEffect(payload ? payload.group : null, payload ? payload.event : null);
		case 'group-list-drop':
			return this._handleGroupListDrop(payload ? payload.group : null, payload ? payload.event : null, payload ? payload.insertAfter : false);
		case 'group-contents-dragover':
			return this._getGroupContentsDropEffect(payload ? payload.group : null, payload ? payload.event : null);
		case 'group-contents-drop':
			return this._handleGroupContentsDrop(payload ? payload.group : null, payload ? payload.event : null, payload ? payload.index : 0, payload ? payload.insertAfter : false);
		case 'group-contents-file-import':
			return this._importDroppedFiles(this._getActiveContentsGroup(payload ? payload.group : null), payload ? payload.files : [], 0, false);
		case 'group-contents-menu-action':
			return this._handleGroupContentsMenuAction(payload ? payload.action : null, payload ? payload.selection : null);
		case 'content-list-open':
			if ( this._groupContentsView.getCurrentGroup() && this._groupContentsView.getCurrentGroup().type === 'trash' ) {
				YLEditor.gui.displayInfoDialog(t('groups.trashItemTitle'), t('groups.trashItemCannotOpen'));
				return true;
			}
			return false;
		case 'group-contents-load-preview':
			if ( payload && payload.infoUI ) YLEditor.gui.loadPreview(payload.infoUI);
			return true;
		}

		return super.handleViewIntent(intent, payload, sourceView);
	}
	
	setGroupForContent(content) {
		if ( !(content instanceof YLQuickInfo) ) return;
		let group = this._resolveGroupReference(content.baseID);
		if ( group ) void this.selectGroup(group);
	}
	
	async loadGroup(group) {
		if ( !(group instanceof YLGroup) || this._disposed ) return;
		const token = {}, manager = YLEditor.manager, gui = YLEditor.gui;
		const context = gui._captureProjectContextToken?.();
		this._contentsLoadToken = token;
		// The same Group can be requested repeatedly, including after an A → B → A journey.
		const current = () => !this._disposed && this._contentsLoadToken === token && YLEditor.manager === manager
			&& (!context || gui._isProjectContextTokenCurrent(context))
			&& this._groupContentsView.getCurrentGroup()?.id === group.id;
		this._pendingLoadGroupID = group.id;
		try {
			let contents = await this._loadGroupContents(group);
			if ( !current() ) return;
			await this._applyLoadedContents(group, contents);
			if ( current() ) this._updateTitle();
		} catch (error) {
			if ( !current() ) return;
			this._groupContentsView.setContents(null);
			if ( !this._workspaceRestoreSilent ) YLEditor.gui.reportError(error, group, this);
		}
	}
	
	saveChanges() {
		if ( this._savePromise ) return this._savePromise;
		let operation = this._performSaveChanges();
		let guardedOperation = operation.finally(() => {
			if ( this._savePromise === guardedOperation ) this._savePromise = null;
		});
		this._savePromise = guardedOperation;
		return guardedOperation;
	}

	async _performSaveChanges() {
		let updateMetadata = this._metadataEditorView.hasChanges();
		let group = this._groupContentsView.getCurrentGroup();
		if ( !updateMetadata ) return true;
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;

		if ( updateMetadata ) {
			let records = this._metadataEditorView.getMetadata();
			let savepoint = createMetadataSavepoint(records);
			this._metadataEditorView.syncChanges();
			try {
				let saved = await YLEditor.manager.updateFlexMetadataRecords(records);
				if ( saved === false ) {
					restoreMetadataSavepoint(records, savepoint);
					this._metadataEditorView.markChangesPending();
					return false;
				}
				if ( group ) group.timestamp = Date.now();
				this._groupListView.updateUI();
				this._metadataEditorView.updateUI();
				this._updateTitle();
				if ( group ) YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, group, this);
				return true;
			} catch (error) {
				restoreMetadataSavepoint(records, savepoint);
				this._metadataEditorView.markChangesPending();
				YLEditor.gui.reportError(error, group, this);
				return false;
			}
		}
		return true;
	}

	updateLanguage() {
		super.updateLanguage();
		if ( this._groupListView && this._groupListView.getCurrentGroup() ) this._updateTitle();
		else {
			this.title = t('groups.browser');
			this.taskbarTitle = t('groups.browser');
		}
	}
	
	discardChanges() {
		if ( this._metadataEditorView.hasChanges() ) this._metadataEditorView.resetChanges();
	}

	async selectGroup(group, {force=false}={}) {
		let resolvedGroup = this._resolveGroupReference(group);
		if ( !(resolvedGroup instanceof YLGroup) ) return false;
		let currentGroup = this._groupListView.getCurrentGroup();
		if ( !force && currentGroup && currentGroup.id === resolvedGroup.id ) return true;

		if ( !force ) {
			let answer = await this.askToSaveOrCancelChanges();
			if ( !answer ) {
				if ( currentGroup ) this._groupListView.setSelectedGroup(currentGroup);
				return false;
			}
		}

		this._group = resolvedGroup;
		this._groupListView.setSelectedGroup(resolvedGroup);
		this._groupContentsView.prepareElementLoading();
		this._groupContentsView.setCurrentGroup(resolvedGroup);
		this._metadataEditorView.setGroup(resolvedGroup, this._getDefaultLanguageID());
		await this._prepareSelection(resolvedGroup);
		this._updateTitle();
		await this.loadGroup(resolvedGroup);
		this.notifyWorkspaceStateChanged();
		return true;
	}
	
		
	_updateTitle() {
		let group = this._groupListView.getCurrentGroup();
		if ( !group ) return;
		let title = MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(group, this._getDefaultLanguageID()));
		let taskbarTitle;
		if ( title == null || title.length == 0 ) {
			title = group.uuid;
			taskbarTitle = title;
		} else {
			taskbarTitle = title;
			title = '"'+title+'"';
		}
		if ( group.type == 'regular' ) this.title = t('groups.titleWithName', {title});
		if ( group.type == 'import' ) {
			this.title = t('groups.titleWithName', {title: t('groups.import')});
			taskbarTitle = '('+t('groups.import')+')';
		}
		if ( group.type == 'trash' ) {
			this.title = t('groups.titleWithName', {title: t('groups.trash')});
			taskbarTitle = '('+t('groups.trash')+')';
		}
		
		this.taskbarTitle = taskbarTitle;
	}

	_resolveSelection(selection) {
		if ( !Array.isArray(selection) ) selection = this._groupContentsView.getSelection();
		return selection.filter((content) => content instanceof YLQuickInfo);
	}

	_getGroupDisplayTitle(group) {
		if ( !(group instanceof YLGroup) ) return '';
		if ( group.type === 'import' ) return t('groups.import');
		if ( group.type === 'trash' ) return t('groups.trash');
		let title = MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(group, this._getDefaultLanguageID()));
		if ( title && title.length > 0 ) return title;
		return group.uuid || ('G'+group.id);
	}

	_getActiveContentsGroup(fallbackGroup=null) {
		let activeGroup = this._resolveGroupReference(this._groupListView.getCurrentGroup())
			|| this._resolveGroupReference(this._group)
			|| this._resolveGroupReference(this._groupContentsView.getCurrentGroup())
			|| this._resolveGroupReference(fallbackGroup);
		return activeGroup instanceof YLGroup ? activeGroup : null;
	}

	_sleep(milliseconds) {
		return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
	}

	_withTimeout(promise, milliseconds, label='Operation') {
		return new Promise((resolve, reject) => {
			let settled = false;
			let timeoutID = window.setTimeout(() => {
				if ( settled ) return;
				settled = true;
				reject(new Error(label + ' timed out after ' + milliseconds + 'ms'));
			}, milliseconds);
			Promise.resolve(promise).then((value) => {
				if ( settled ) return;
				settled = true;
				window.clearTimeout(timeoutID);
				resolve(value);
			}).catch((error) => {
				if ( settled ) return;
				settled = true;
				window.clearTimeout(timeoutID);
				reject(error);
			});
		});
	}

	async _waitForGroupContents(group, predicate, {attempts=8, delay=250}={}) {
		if ( !(group instanceof YLGroup) || typeof predicate !== 'function' ) return null;
		let lastError = null;
		for ( let attempt = 0; attempt < attempts; attempt++ ) {
			try {
				let contents = await this._withTimeout(YLEditor.manager.getGroupContents(group), 4000, 'getGroupContents(' + group.id + ')');
				if ( predicate(contents) ) return contents;
			} catch (error) {
				lastError = error;
			}
			if ( attempt + 1 < attempts ) await this._sleep(delay);
		}
		if ( lastError ) throw lastError;
		return null;
	}

	async _waitForBaseIDsInGroup(group, baseIDs, options={}) {
		let expectedIDs = Array.from(new Set((Array.isArray(baseIDs) ? baseIDs : [baseIDs]).filter((id) => Number.isFinite(id))));
		if ( !(group instanceof YLGroup) || expectedIDs.length === 0 ) return [];
		return this._waitForGroupContents(group, function(contents) {
			return expectedIDs.every((id) => contents.some((content) => content.baseID === id));
		}, options);
	}

	async _placeImportedObjectInTargetGroup(importedObjectID, targetGroup) {
		if ( !Number.isFinite(importedObjectID) || !(targetGroup instanceof YLGroup) ) return false;
		if ( this._importGroup && targetGroup.id === this._importGroup.id ) {
			let visibleInTarget = await this._waitForBaseIDsInGroup(targetGroup, [importedObjectID], {attempts: 10, delay: 250}).catch(() => null);
			return Array.isArray(visibleInTarget);
		}

		for ( let attempt = 0; attempt < 3; attempt++ ) {
			let placed = false;
			try {
				if ( this._importGroup ) placed = await this._withTimeout(YLEditor.manager.moveToGroup(importedObjectID, this._importGroup, targetGroup), 4000, 'moveToGroup(' + importedObjectID + ')');
				if ( !placed ) placed = await this._withTimeout(YLEditor.manager.copyToGroup(importedObjectID, targetGroup), 4000, 'copyToGroup(' + importedObjectID + ')');
			} catch (error) {
				if ( attempt === 2 ) throw error;
			}

			let visibleInTarget = await this._waitForBaseIDsInGroup(targetGroup, [importedObjectID], {attempts: placed ? 10 : 4, delay: 250}).catch(() => null);
			if ( Array.isArray(visibleInTarget) ) return true;
			if ( attempt < 2 ) await this._sleep(350);
		}

		return false;
	}

	async _appendItemsSortOrder(group, appendedIDs) {
		if ( !(group instanceof YLGroup) || !this._canPersistContentsSortOrder(group) || !Array.isArray(appendedIDs) || appendedIDs.length === 0 ) return false;
		let uniqueIDs = appendedIDs.filter((id, index) => Number.isFinite(id) && appendedIDs.indexOf(id) === index);
		if ( uniqueIDs.length === 0 ) return false;
		let currentIDs = this._groupContentsView.getContents().map((content) => content.baseID);
		let reorderedIDs = currentIDs.filter((id) => uniqueIDs.indexOf(id) < 0).concat(uniqueIDs);
		if ( reorderedIDs.join(',') === currentIDs.join(',') ) return false;
		group.sortOrder = reorderedIDs.join(',');
		await YLEditor.manager.updateGroupContentSortOrder(group, group.sortOrder);
		this._groupContentsView.setContents(this._groupContentsView.getContents().slice());
		YLEditor.gui.sendMessage(YLMessageTypes.GROUPCONTENTS_SORTORDER_CHANGED, group, this);
		return true;
	}

	async _handleGroupListMenuAction(action, group=this._group) {
		if ( action === 'create' ) return this._createGroup();
		if ( action === 'remove' ) return this._removeCurrentGroup();
		if ( action === 'setProjectStart' ) return this.setProjectStartObject(group);
		return false;
	}

	async _handleGroupContentsMenuAction(action, selection) {
		switch (action) {
		case 'newText':
		case 'newURL':
		case 'newLightTable':
		case 'newObject':
			return this._createContent(action);
		case 'groupFromSelection':
			return this._createGroupFromSelection(selection);
		case 'removeSelection':
			return this._removeSelectionFromCurrentGroup(selection);
		case 'moveSelectionToTrash':
			return this._moveSelectionToTrash(selection);
		case 'setProjectStart':
			if ( !Array.isArray(selection) || selection.length !== 1 || !(selection[0] instanceof YLQuickInfo) ) return false;
			return this.setProjectStartObject(selection[0]);
		default:
			return false;
		}
	}

	async _createContent(action) {
		this._syncSpecialGroups();
		let group = this._groupContentsView.getCurrentGroup();
		if ( !(group instanceof YLGroup) || group.type === 'trash' || !YLEditor.gui.checkEditAbility(false) ) return false;

		try {
			let newElement = null;
			if ( action === 'newText' ) newElement = await YLEditor.manager.createText();
			if ( action === 'newURL' ) newElement = await YLEditor.manager.createURL('', '', '');
			if ( action === 'newLightTable' ) newElement = await YLEditor.manager.createLightTable();
			if ( action === 'newObject' ) newElement = await YLEditor.manager.createObject();
			if ( !newElement ) return false;

			if ( !this._importGroup || group.id !== this._importGroup.id ) await YLEditor.manager.copyToGroup(newElement.id, group);

			let info = await YLEditor.manager.getBaseQuickInfo(newElement.id);
			group.timestamp = Date.now();
			await this._refreshGroupBadge(group);
			await this._refreshGroupBadge(this._importGroup);
			await this._refreshGroupBadge(this._trashGroup);
			if ( this._groupContentsView.getCurrentGroup() && this._groupContentsView.getCurrentGroup().id === group.id ) {
				await this.loadGroup(group);
				await this._appendItemsSortOrder(group, [newElement.id]);
			}
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newElement, this);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, group, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, group, this);
			if ( info ) YLEditor.gui.openContentEditor(info, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, group, this);
			return false;
		}
	}

	async _createGroupFromSelection(selection) {
		let group = this._groupContentsView.getCurrentGroup();
		let selectedContents = this._resolveSelection(selection);
		if ( !(group instanceof YLGroup) || group.type === 'trash' || selectedContents.length === 0 || !YLEditor.gui.checkEditAbility(false) ) return false;

		try {
			let newGroup = await YLEditor.manager.createGroup();
			let record = MetadataHelper.getDefaultMetadataRecord(newGroup, this._getDefaultLanguageID());
			if ( record ) {
				MetadataHelper.setValue('HIBase', 'title', t('groups.fromNamedSelection', {title: this._getGroupDisplayTitle(group)}), record);
				await YLEditor.manager.updateFlexMetadataRecords([record]);
			}

			let selectedIDs = [];
			for ( let content of selectedContents ) {
				if ( await YLEditor.manager.copyToGroup(content.baseID, newGroup) ) selectedIDs.push(content.baseID);
			}
			if ( selectedIDs.length > 0 ) await YLEditor.manager.updateGroupContentSortOrder(newGroup, selectedIDs.join(','));

			await this._reloadGroups(newGroup);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newGroup, this);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, newGroup, this);
			await this.selectGroup(newGroup, {force: true});
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, group, this);
			return false;
		}
	}

	async _removeSelectionFromCurrentGroup(selection) {
		let group = this._groupContentsView.getCurrentGroup();
		let selectedContents = this._resolveSelection(selection);
		if ( !(group instanceof YLGroup) || group.type === 'import' || group.type === 'trash' || selectedContents.length === 0 || !YLEditor.gui.checkEditAbility(false) ) return false;

		let answer = await YLEditor.gui.displayUserYesNoDialog(t('groups.removeSelectionTitle'), t('groups.removeSelectionQuestion'));
		if ( !answer ) return false;

		try {
			for ( let content of selectedContents ) await YLEditor.manager.removeFromGroup(content.baseID, group);
			group.timestamp = Date.now();
			await this._refreshGroupBadge(group);
			await this.loadGroup(group);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, group, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, group, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, group, this);
			return false;
		}
	}

	async _moveSelectionToTrash(selection) {
		this._syncSpecialGroups();
		let group = this._groupContentsView.getCurrentGroup();
		let selectedContents = this._resolveSelection(selection);
		if ( !(group instanceof YLGroup) || selectedContents.length === 0 || !YLEditor.gui.checkEditAbility(false) ) return false;

		let deleteFromProject = group.type === 'trash';
		let answer = await YLEditor.gui.displayUserYesNoDialog(
			deleteFromProject ? t('groups.deleteElementsTitle') : t('groups.trashElementsTitle'),
			deleteFromProject ? t('groups.deleteElementsQuestion') : t('groups.trashElementsQuestion')
		);
		if ( !answer ) return false;

		let skippedItems = selectedContents.filter((content) => content.type === 'HIGroup' || content.type === 'HILayer');
		let movableItems = selectedContents.filter((content) => skippedItems.indexOf(content) < 0);
		if ( skippedItems.length > 0 ) {
			YLEditor.gui.displayInfoDialog(t('groups.partialProcessedTitle'), deleteFromProject ? t('groups.containersCannotBeDeleted') : t('groups.containersCannotBeTrashed'));
		}
		if ( movableItems.length === 0 ) return false;

		try {
			for ( let content of movableItems ) {
				if ( deleteFromProject ) await YLEditor.manager.deleteFromProject(content.baseID);
				else await YLEditor.manager.moveToTrash(content.baseID);
			}

			group.timestamp = Date.now();
			await this._refreshGroupBadge(group);
			await this._refreshGroupBadge(this._trashGroup);
			await this.loadGroup(group);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, group, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, group, this);
			if ( !deleteFromProject ) {
				this._trashGroup.timestamp = Date.now();
				YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, this._trashGroup, this);
				YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._trashGroup, this);
				YLEditor.gui.sendMessage(YLMessageTypes.CONTENT_MOVED_TO_TRASH, null, this);
			}
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, group, this);
			return false;
		}
	}

	async _createGroup() {
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;
		let newGroup = null;
		let cleanupRequired = false;
		try {
			newGroup = await YLEditor.manager.createGroup();
			cleanupRequired = true;
			let defaultTitle = prepareDefaultEntityTitle(
				newGroup,
				'group',
				this._groupListView.getGroups(),
				this._getDefaultLanguageID()
			);
			if (!defaultTitle) throw new Error('New group has no writable default-language title record.');
			if (await YLEditor.manager.updateFlexMetadataRecords([defaultTitle.record]) === false) {
				throw new Error('New group title could not be stored.');
			}
			cleanupRequired = false;
			await this._reloadGroups(newGroup);
			await this.selectGroup(newGroup, {force: true});
			if (this._metadataEditorView && typeof this._metadataEditorView.focusTitle === 'function') this._metadataEditorView.focusTitle();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newGroup, this);
			return true;
		} catch (error) {
			if (cleanupRequired && newGroup && typeof YLEditor.manager.deleteGroup === 'function') {
				try { await YLEditor.manager.deleteGroup(newGroup); } catch (cleanupError) {}
			}
			console.log('CREATE GROUP::ERROR:', error);
			YLEditor.gui.reportError(error, null, this);
			return false;
		}
	}

	async _removeCurrentGroup() {
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;
		let group = this._groupListView.getCurrentGroup();
		if ( !(group instanceof YLGroup) || group.type !== 'regular' ) return false;
		let answer = await YLEditor.gui.displayUserYesNoDialog(t('groups.delete'), t('groups.deleteQuestion'));
		if ( !answer ) return false;
		this._metadataEditorView.resetChanges();
		try {
			await YLEditor.manager.deleteGroup(group);
			await this._reloadGroups(this._importGroup);
			await this.selectGroup(this._importGroup, {force: true});
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_REMOVED, group, this);
			return true;
		} catch (error) {
			console.log('REMOVE GROUP::ERROR:', error);
			YLEditor.gui.reportError(error, group, this);
			return false;
		}
	}

	_getDefaultLanguageID() {
		let project = YLEditor.manager.getProject();
		return project && project.defLang ? project.defLang.languageId : null;
	}

	_applyMetadataRecords(baseElement, records) {
		if ( !baseElement || !baseElement.model ) return;
		baseElement.model.metadata = Array.isArray(records) ? records.map(record => record.model) : [];
		baseElement.metadata = Array.isArray(records) ? records : [];
	}

	async _reloadGroupMetadataLanguages() {
		let groups = Array.isArray(this._groupListView._groups) ? this._groupListView._groups : [];
		let currentGroup = this._groupContentsView.getCurrentGroup();
		try {
			for ( let group of groups ) {
				if ( !(group instanceof YLGroup) || group.type !== 'regular' ) continue;
				let records = await YLEditor.manager.getFlexMetadataRecords(group);
				this._applyMetadataRecords(group, records);
			}
			this._groupListView.updateUI();
			if ( currentGroup ) {
				this._metadataEditorView.setGroup(currentGroup, this._getDefaultLanguageID());
				await this._refreshGroupTagCount(currentGroup);
			}
			this._updateTitle();
		} catch (error) {
			YLEditor.gui.reportError(error, currentGroup, this);
		}
	}

	_handleDefaultLanguageChanged() {
		let currentGroup = this._groupContentsView.getCurrentGroup();
		this._groupListView.setDefaultLanguage(this._getDefaultLanguageID());
		if ( currentGroup ) {
			this._groupContentsView.prepareElementLoading();
			void this.loadGroup(currentGroup);
		} else {
			this._groupListView.updateUI();
			this._updateTitle();
		}
	}

	_resolveGroupReference(groupOrId) {
		this._syncSpecialGroups();
		if ( groupOrId instanceof YLGroup ) {
			if ( groupOrId.type === 'import' ) return this._importGroup;
			if ( groupOrId.type === 'trash' ) return this._trashGroup;
			groupOrId = groupOrId.id;
		}
		if ( !Number.isFinite(groupOrId) ) return null;
		if ( this._importGroup && this._importGroup.id === groupOrId ) return this._importGroup;
		if ( this._trashGroup && this._trashGroup.id === groupOrId ) return this._trashGroup;
		return (this._groupListView._groups || []).find((group) => group.id === groupOrId) || null;
	}

	_setGroups(groups, preferredGroup=null) {
		this._syncSpecialGroups();
		this._groupListView.setGroups(this._reconcileGroups(groups));
		this._loadInitialBadges();
		let selectedGroup = this._resolveGroupReference(preferredGroup) || this._resolveGroupReference(this._group) || this._getDefaultSelection();
		if ( selectedGroup ) {
			this._group = selectedGroup;
			this._groupListView.setSelectedGroup(selectedGroup);
		} else this._groupListView.setSelectedGroup(null);
		return selectedGroup;
	}

	_hasPendingGroupDraft(group) {
		return !!(group && this._groupContentsView.getCurrentGroup()?.id === group.id
			&& (this._savePromise || this._metadataEditorView.hasChanges()));
	}

	_refreshGroupMetadata(group) {
		if (this._hasPendingGroupDraft(group)) this._metadataEditorView.updateUI();
		else this._metadataEditorView.setGroup(group, this._getDefaultLanguageID());
	}

	_mergeRemoteGroup(incoming, existing=this._resolveGroupReference(incoming)) {
		if (!(incoming instanceof YLGroup) || !existing || incoming.id !== existing.id) return incoming;
		// Retain the selected working wrapper; replacing its typed metadata would reset open fields.
		const preserve = this._hasPendingGroupDraft(existing), metadata = existing.metadata;
		const detached = new YLGroup(JSON.parse(JSON.stringify({...incoming.model,
			metadata: incoming.metadata.map(record => record.model)})));
		existing.model = detached.model;
		existing.metadata = preserve ? metadata : detached.metadata;
		existing.model.metadata = existing.metadata.map(record => record.model);
		return existing;
	}

	_reconcileGroups(groups) {
		const current = this._groupContentsView.getCurrentGroup();
		const existing = new Map((this._groupListView._groups || []).map(group => [group.id, group]));
		if (current) existing.set(current.id, current);
		const reconciled = groups.map(group => this._mergeRemoteGroup(group, existing.get(group.id)));
		if (current && reconciled.includes(current)) this._refreshGroupMetadata(current);
		return reconciled;
	}

	async _reloadGroups(preferredGroup=null) {
		let groups = await this._loadGroups();
		return this._setGroups(groups, preferredGroup);
	}

	async _refreshGroupBadge(group) {
		if ( !(group instanceof YLGroup) ) return null;
		try {
			let info = await YLEditor.manager.getBaseQuickInfo(group);
			if ( info && this._groupListView && typeof this._groupListView.setBadge === 'function' ) this._groupListView.setBadge(group, info.count);
			return info;
		} catch (error) {
			return null;
		}
	}

	async _refreshGroupTagCount(group) {
		if ( !(group instanceof YLGroup) ) return 0;
		try {
			let count = await YLEditor.manager.getTagCountForElement(group);
			if ( this._groupContentsView.getCurrentGroup() && this._groupContentsView.getCurrentGroup().id === group.id ) this._metadataEditorView.setTagCount(count);
			return count;
		} catch (error) {
			if ( this._groupContentsView.getCurrentGroup() && this._groupContentsView.getCurrentGroup().id === group.id ) this._metadataEditorView.setTagCount(0);
			return 0;
		}
	}

	_extractTransferPayload(event) {
		let project = YLEditor.manager && YLEditor.manager.getProject ? YLEditor.manager.getProject() : null;
		return readLegacyTransfer(event, {
			expectedProjectID: project ? project.id : null,
			requireSource: true,
			allowedSources: ['YLContentList', 'GroupListView', 'LayerListView', 'TagListView', 'YLObjectEditorContentList']
		});
	}

	_getTransferItems(payload) {
		if ( !payload || !Array.isArray(payload.items) ) return [];
		return payload.items.filter((item) => item && Number.isSafeInteger(item.baseID) && item.baseID > 0);
	}

	_getDataTransfer(event) {
		return event && event.originalEvent ? event.originalEvent.dataTransfer : null;
	}

	_hasDroppedFiles(event) {
		let dataTransfer = this._getDataTransfer(event);
		if ( !dataTransfer ) return false;
		if ( dataTransfer.files && dataTransfer.files.length > 0 ) return true;
		if ( dataTransfer.items && Array.from(dataTransfer.items).some((item) => item && item.kind === 'file') ) return true;
		if ( dataTransfer.types && Array.from(dataTransfer.types).indexOf('Files') >= 0 ) return true;
		return false;
	}

	_getDroppedFiles(event) {
		let dataTransfer = this._getDataTransfer(event);
		if ( !dataTransfer ) return [];
		let droppedFiles = [];
		if ( dataTransfer.files && dataTransfer.files.length > 0 ) droppedFiles = Array.from(dataTransfer.files);
		else if ( dataTransfer.items && dataTransfer.items.length > 0 ) {
			droppedFiles = Array.from(dataTransfer.items)
				.map((item) => (item && item.kind === 'file' && typeof item.getAsFile === 'function') ? item.getAsFile() : null);
		}
		return droppedFiles.filter((file) => file && typeof file.name === 'string' && file.name.length > 0);
	}

	_getGroupListDropEffect(targetGroup, event) {
		if ( !YLEditor.gui.checkEditAbility(true) || !(targetGroup instanceof YLGroup) ) return false;
		let payload = this._extractTransferPayload(event);
		let items = this._getTransferItems(payload);
		if ( !payload || items.length === 0 ) return false;

		if ( payload.source === 'GroupListView' ) {
			let draggedGroup = this._resolveGroupReference(items[0].baseID);
			if ( draggedGroup && draggedGroup.type === 'regular' && targetGroup.type === 'regular' && draggedGroup.id !== targetGroup.id ) return 'move';
			return false;
		}

		if ( targetGroup.type === 'import' ) return false;
		if ( targetGroup.type === 'trash' ) return items.some((item) => item.type !== 'HIGroup' && item.type !== 'HILayer') ? 'move' : false;
		if ( targetGroup.type !== 'regular' ) return false;

		let sourceGroup = this._resolveGroupReference(payload.sourceGroupID);
		if ( sourceGroup && sourceGroup.id === targetGroup.id ) return false;

		if ( items.every((item) => item.type === 'HIGroup' || item.type === 'HILayer') ) return 'link';
		if ( sourceGroup && (sourceGroup.type !== 'regular' || !(event && event.originalEvent && event.originalEvent.altKey)) ) return 'move';
		return 'copy';
	}

	_getGroupContentsDropEffect(targetGroup, event) {
		if ( !YLEditor.gui.checkEditAbility(true) || !(targetGroup instanceof YLGroup) ) return false;
		if ( this._hasDroppedFiles(event) ) return targetGroup.type === 'trash' ? false : 'copy';
		let payload = this._extractTransferPayload(event);
		let items = this._getTransferItems(payload);
		if ( !payload || items.length === 0 ) return false;
		if ( targetGroup.type === 'import' ) return false;
		if ( targetGroup.type === 'trash' ) return items.some((item) => item.type !== 'HIGroup' && item.type !== 'HILayer') ? 'move' : false;
		if ( payload.source === 'YLContentList' && payload.sourceGroupID === targetGroup.id ) return 'move';
		if ( items.every((item) => item.type === 'HIGroup' || item.type === 'HILayer') ) return 'link';
		let sourceGroup = this._resolveGroupReference(payload.sourceGroupID);
		if ( sourceGroup && sourceGroup.id === targetGroup.id ) return false;
		if ( sourceGroup && (sourceGroup.type !== 'regular' || !(event && event.originalEvent && event.originalEvent.altKey)) ) return 'move';
		return 'copy';
	}

	async _handleGroupListDrop(targetGroup, event, insertAfter=false) {
		let payload = this._extractTransferPayload(event);
		let items = this._getTransferItems(payload);
		if ( !(targetGroup instanceof YLGroup) || !payload || items.length === 0 ) return false;
		if ( payload.source === 'GroupListView' ) {
			let draggedGroup = this._resolveGroupReference(items[0].baseID);
			if ( draggedGroup && draggedGroup.type === 'regular' && targetGroup.type === 'regular' ) return this._reorderGroups(draggedGroup, targetGroup, insertAfter);
		}
		return this._transferItemsToGroup(targetGroup, payload, {event: event, dropIndex: null, insertAfter: insertAfter});
	}

	async _handleGroupContentsDrop(targetGroup, event, index=0, insertAfter=false) {
		let droppedFiles = this._getDroppedFiles(event);
		if ( droppedFiles.length > 0 ) return this._importDroppedFiles(this._getActiveContentsGroup(targetGroup), droppedFiles, index, insertAfter);
		let payload = this._extractTransferPayload(event);
		let items = this._getTransferItems(payload);
		if ( !(targetGroup instanceof YLGroup) || !payload || items.length === 0 ) return false;
		if ( payload.source === 'YLContentList' && payload.sourceGroupID === targetGroup.id ) return this._reorderGroupContents(targetGroup, items, index, insertAfter);
		return this._transferItemsToGroup(targetGroup, payload, {event: event, dropIndex: index, insertAfter: insertAfter});
	}

	async _importDroppedFiles(targetGroup, files, dropIndex=0, insertAfter=false) {
		this._syncSpecialGroups();
		targetGroup = this._getActiveContentsGroup(targetGroup);
		if ( !(targetGroup instanceof YLGroup) || targetGroup.type === 'trash' || !YLEditor.gui.checkEditAbility(false) ) return false;
		let importFiles = Array.isArray(files) ? files.filter((file) => file && typeof file.name === 'string' && file.name.length > 0) : [];
		if ( importFiles.length === 0 ) return false;

		let targetLabel = targetGroup.type === 'import' ? t('groups.importTarget') : t('groups.namedTarget', {title: this._getGroupDisplayTitle(targetGroup)});
		let question = tp('groups.importQuestion', importFiles.length, {target: targetLabel});
		let answer = await YLEditor.gui.displayUserYesNoDialog(t('groups.importFilesTitle'), question);
		if ( !answer ) return false;

		const repositoryIDString = '[HIEditor 3.0 - Direct Import]';
		let importedObjects = [];
		let placedObjectIDs = [];
		let uploadFailures = [];
		let placementFailures = [];
		let firstUploadError = null;
		let firstPlacementError = null;

		this._groupContentsView.setBusyState(true, tp('groups.importBusy', importFiles.length, {target: targetLabel}));
		try {
			for ( let index = 0; index < importFiles.length; index++ ) {
				let file = importFiles[index];
				let progressLabel = importFiles.length === 1
					? tp('groups.importBusy', 1, {target: targetLabel})
					: t('groups.importProgress', {current: index + 1, count: importFiles.length, target: targetLabel});
				this._groupContentsView.setBusyState(true, progressLabel);
				try {
					let importedObject = await YLEditor.manager.createObject();
					await YLEditor.manager.createView(
						importedObject.id,
						file.name,
						repositoryIDString,
						file,
						undefined,
						{discardEmptyObjectOnFailure: true}
					);
					importedObjects.push(importedObject);
					try {
						let placedInTarget = await this._placeImportedObjectInTargetGroup(importedObject.id, targetGroup);
						if ( placedInTarget ) placedObjectIDs.push(importedObject.id);
						else placementFailures.push(file.name);
					} catch (error) {
						if ( !firstPlacementError ) firstPlacementError = error;
						placementFailures.push(file.name);
					}
				} catch (error) {
					if ( !firstUploadError ) firstUploadError = error;
					uploadFailures.push(file.name);
				}
			}

			if ( importedObjects.length === 0 ) {
				if ( firstUploadError ) this._reportImportUploadError(firstUploadError, targetGroup);
				return false;
			}

			this._groupContentsView.setBusyState(true, t('groups.refreshingContents'));

			let importedObjectIDs = importedObjects.map((importedObject) => importedObject.id);
			if ( placedObjectIDs.length > 0 && targetGroup.type === 'regular' ) {
				let verifiedTargetContents = await this._waitForBaseIDsInGroup(targetGroup, placedObjectIDs, {attempts: 10, delay: 250}).catch((error) => {
					if ( !firstPlacementError ) firstPlacementError = error;
					return null;
				});
				if ( !Array.isArray(verifiedTargetContents) ) {
					placementFailures = placementFailures.concat(placedObjectIDs.map((id) => 'ID ' + id));
					placedObjectIDs = [];
				}
			}
			let importOnlyIDs = importedObjectIDs.filter((id) => placedObjectIDs.indexOf(id) < 0);
			if ( importOnlyIDs.length > 0 && this._importGroup ) {
				await this._waitForBaseIDsInGroup(this._importGroup, importOnlyIDs, {attempts: 10, delay: 250}).catch((error) => {
					if ( !firstPlacementError ) firstPlacementError = error;
					return null;
				});
			}

			if ( this._importGroup ) {
				this._importGroup.timestamp = Date.now();
				await this._refreshGroupBadge(this._importGroup);
			}
			targetGroup.timestamp = Date.now();
			if ( !this._importGroup || targetGroup.id !== this._importGroup.id ) await this._refreshGroupBadge(targetGroup);

			let currentGroup = this._getActiveContentsGroup(targetGroup);
			if ( currentGroup ) {
				await this.loadGroup(currentGroup);
				if ( currentGroup.id === targetGroup.id && placedObjectIDs.length > 0 && targetGroup.type === 'regular' ) {
					if ( Number.isFinite(dropIndex) ) await this._applyDroppedItemsSortOrder(targetGroup, placedObjectIDs, dropIndex, insertAfter);
					else await this._appendItemsSortOrder(targetGroup, placedObjectIDs);
				}
			}

			for ( let importedObject of importedObjects ) YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, importedObject, this);
			if ( this._importGroup ) {
				YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, this._importGroup, this);
				YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, this._importGroup, this);
			}
			if ( !this._importGroup || targetGroup.id !== this._importGroup.id ) {
				YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, targetGroup, this);
				YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, targetGroup, this);
			}

			if ( uploadFailures.length > 0 ) {
				if ( firstUploadError ) this._reportImportUploadError(firstUploadError, targetGroup);
				YLEditor.gui.displayInfoDialog(t('groups.filesNotImportedTitle'), tp('groups.importFailure', uploadFailures.length));
			}
			if ( placementFailures.length > 0 ) {
				if ( firstPlacementError ) YLEditor.gui.reportError(firstPlacementError, targetGroup, this);
				YLEditor.gui.displayInfoDialog(
					t('groups.placementFailureTitle'),
					tp('groups.placementFailure', placementFailures.length, {title: this._getGroupDisplayTitle(targetGroup)})
				);
			}
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, targetGroup, this);
			return false;
		} finally {
			this._groupContentsView.setBusyState(false);
		}
	}

	_reportImportUploadError(error, targetGroup) {
		let errorCode = error && typeof error.getResponseHeader === 'function'
			? error.getResponseHeader('X-Yenda-Error-Code')
			: null;
		if ( errorCode === 'media-storage-unavailable' ) {
			YLEditor.gui.displayInfoDialog(
				t('groups.mediaStorageUnavailableTitle'),
				t('groups.mediaStorageUnavailable')
			);
			return;
		}

		YLEditor.gui.reportError(error, targetGroup, this);
	}

	async _reorderGroups(draggedGroup, targetGroup, insertAfter=false) {
		if ( !(draggedGroup instanceof YLGroup) || !(targetGroup instanceof YLGroup) ) return false;
		if ( draggedGroup.id === targetGroup.id ) return false;
		let groups = (this._groupListView._groups || []).slice();
		let fromIndex = groups.findIndex((group) => group.id === draggedGroup.id);
		let targetIndex = groups.findIndex((group) => group.id === targetGroup.id);
		if ( fromIndex < 0 || targetIndex < 0 ) return false;

		let [movedGroup] = groups.splice(fromIndex, 1);
		if ( targetIndex > fromIndex ) targetIndex = targetIndex - 1;
		if ( insertAfter ) targetIndex = targetIndex + 1;
		targetIndex = Math.max(0, Math.min(targetIndex, groups.length));
		groups.splice(targetIndex, 0, movedGroup);
		this._setGroups(groups, this._group);

		try {
			await YLEditor.manager.updateProjectGroupSortOrder(groups.map((group) => group.id).join(','));
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_SORTORDER_CHANGED, null, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, draggedGroup, this);
			await this._reloadGroups(this._group);
			return false;
		}
	}

	async _reorderGroupContents(group, items, index=0, insertAfter=false) {
		if ( !(group instanceof YLGroup) ) return false;
		let currentIDs = this._groupContentsView.getContents().map((content) => content.baseID);
		let movingIDs = items.map((item) => item.baseID);
		let reorderedIDs = this._buildReorderedIDs(currentIDs, movingIDs, index, insertAfter);
		if ( reorderedIDs.length === 0 || reorderedIDs.join(',') === currentIDs.join(',') ) return false;

		try {
			group.sortOrder = reorderedIDs.join(',');
			await YLEditor.manager.updateGroupContentSortOrder(group, group.sortOrder);
			this._groupContentsView.setContents(this._groupContentsView.getContents().slice());
			YLEditor.gui.sendMessage(YLMessageTypes.GROUPCONTENTS_SORTORDER_CHANGED, group, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, group, this);
			await this.loadGroup(group);
			return false;
		}
	}

	_buildReorderedIDs(sourceIDs, movingIDs, index=0, insertAfter=false) {
		let orderedMovingIDs = sourceIDs.filter((id) => movingIDs.indexOf(id) >= 0);
		let remainingIDs = sourceIDs.filter((id) => movingIDs.indexOf(id) < 0);
		let insertionIndex = index + (insertAfter ? 1 : 0);
		let removedBefore = sourceIDs.slice(0, insertionIndex).filter((id) => movingIDs.indexOf(id) >= 0).length;
		insertionIndex = Math.max(0, Math.min(insertionIndex - removedBefore, remainingIDs.length));
		remainingIDs.splice(insertionIndex, 0, ...orderedMovingIDs);
		return remainingIDs;
	}

	async _transferItemsToGroup(targetGroup, payload, options={}) {
		if ( !(targetGroup instanceof YLGroup) || !YLEditor.gui.checkEditAbility(false) ) return false;
		let items = this._getTransferItems(payload);
		if ( items.length === 0 ) return false;
		if ( targetGroup.type === 'import' ) {
			YLEditor.gui.displayInfoDialog(t('groups.invalidTargetTitle'), t('groups.importTargetForbidden'));
			return false;
		}

		if ( targetGroup.type === 'trash' ) return this._moveItemsToTrash(targetGroup, payload, options);

		let sourceGroup = this._resolveGroupReference(payload.sourceGroupID);
		if ( sourceGroup && sourceGroup.id === targetGroup.id ) return false;

		let movedBaseIDs = [];
		let shouldMove = sourceGroup && (sourceGroup.type !== 'regular' || !(options.event && options.event.originalEvent && options.event.originalEvent.altKey));
		try {
			for ( let item of items ) {
				let success = false;
				if ( item.type === 'HIGroup' || item.type === 'HILayer' ) success = await YLEditor.manager.copyToGroup(item.baseID, targetGroup);
				else if ( shouldMove ) success = await YLEditor.manager.moveToGroup(item.baseID, sourceGroup, targetGroup);
				else success = await YLEditor.manager.copyToGroup(item.baseID, targetGroup);
				if ( success ) movedBaseIDs.push(item.baseID);
			}

			if ( movedBaseIDs.length === 0 ) return false;

			await this._refreshGroupBadge(targetGroup);
			if ( sourceGroup ) await this._refreshGroupBadge(sourceGroup);
			await this._refreshGroupBadge(this._trashGroup);

			let currentGroup = this._groupContentsView.getCurrentGroup();
			if ( currentGroup && (currentGroup.id === targetGroup.id || (sourceGroup && currentGroup.id === sourceGroup.id)) ) {
				await this.loadGroup(currentGroup);
				if ( currentGroup.id === targetGroup.id ) {
					if ( Number.isFinite(options.dropIndex) ) await this._applyDroppedItemsSortOrder(currentGroup, movedBaseIDs, options.dropIndex, options.insertAfter);
					else await this._appendItemsSortOrder(currentGroup, movedBaseIDs);
				}
			}

			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, targetGroup, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, targetGroup, this);
			if ( sourceGroup && sourceGroup.id !== targetGroup.id ) {
				YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, sourceGroup, this);
				YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, sourceGroup, this);
			}
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, targetGroup, this);
			return false;
		}
	}

	async _moveItemsToTrash(targetGroup, payload, options={}) {
		let items = this._getTransferItems(payload);
		let movableItems = items.filter((item) => item.type !== 'HIGroup' && item.type !== 'HILayer');
		let skippedItems = items.length - movableItems.length;
		if ( movableItems.length === 0 ) return false;

		let answer = await YLEditor.gui.displayUserYesNoDialog(t('groups.trashElementsTitle'), t('groups.trashElementsQuestion'));
		if ( !answer ) return false;

		let movedBaseIDs = [];
		try {
			for ( let item of movableItems ) {
				if ( await YLEditor.manager.moveToTrash(item.baseID) ) movedBaseIDs.push(item.baseID);
			}
		} catch (error) {
			YLEditor.gui.reportError(error, targetGroup, this);
			return false;
		}
		if ( skippedItems > 0 ) YLEditor.gui.displayInfoDialog(t('groups.partialMovedTitle'), t('groups.containersCannotBeTrashed'));
		if ( movedBaseIDs.length === 0 ) return false;

		let sourceGroup = this._resolveGroupReference(payload.sourceGroupID);
		await this._refreshGroupBadge(targetGroup);
		if ( sourceGroup ) await this._refreshGroupBadge(sourceGroup);

		let currentGroup = this._groupContentsView.getCurrentGroup();
		if ( currentGroup && (currentGroup.id === targetGroup.id || (sourceGroup && currentGroup.id === sourceGroup.id)) ) await this.loadGroup(currentGroup);

		YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, targetGroup, this);
		YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, targetGroup, this);
		if ( sourceGroup ) {
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, sourceGroup, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, sourceGroup, this);
		}
		YLEditor.gui.sendMessage(YLMessageTypes.CONTENT_MOVED_TO_TRASH, null, this);
		return true;
	}

	async _applyDroppedItemsSortOrder(group, movedBaseIDs, dropIndex=0, insertAfter=false) {
		let currentIDs = this._groupContentsView.getContents().map((content) => content.baseID);
		let reorderedIDs = this._buildReorderedIDs(currentIDs, movedBaseIDs, dropIndex, insertAfter);
		if ( reorderedIDs.join(',') === currentIDs.join(',') ) return false;
		group.sortOrder = reorderedIDs.join(',');
		await YLEditor.manager.updateGroupContentSortOrder(group, group.sortOrder);
		this._groupContentsView.setContents(this._groupContentsView.getContents().slice());
		YLEditor.gui.sendMessage(YLMessageTypes.GROUPCONTENTS_SORTORDER_CHANGED, group, this);
		return true;
	}

	async _refreshDisplayedContentInfo(base) {
		if ( !base || !Number.isFinite(base.id) || this._disposed ) return false;
		const manager = YLEditor.manager, project = manager.getProject();
		const group = this._groupContentsView.getCurrentGroup();
		const contents = this._groupContentsView.getContents();
		if ( !project || !(group instanceof YLGroup) ) return false;
		const affected = [...new Set(contents.filter(info => info instanceof YLQuickInfo
			&& (info.baseID === base.id || info.relatedID === base.id)).map(info => info.baseID))];
		if ( !this._quickInfoRequests ) this._quickInfoRequests = new Map();
		const requests = affected.map(baseID => {
			const token = {};
			this._quickInfoRequests.set(baseID, token);
			return {baseID, token};
		});
		let refreshed = false;
		for ( const {baseID, token} of requests ) {
			const current = () => !this._disposed && YLEditor.manager === manager && manager.getProject() === project
				&& this._groupContentsView.getCurrentGroup() === group && this._groupContentsView.getContents() === contents
				&& this._quickInfoRequests.get(baseID) === token;
			try {
				if ( !current() ) continue;
				const info = await manager.getBaseQuickInfo(baseID);
				if ( current() && info instanceof YLQuickInfo && info.baseID === baseID ) {
					refreshed = this._groupContentsView.updateQuickInfo(info) || refreshed;
				}
			} catch (error) {
				if ( current() ) YLEditor.gui.reportError(error, base, this);
			} finally {
				if ( this._quickInfoRequests.get(baseID) === token ) this._quickInfoRequests.delete(baseID);
			}
		}
		return refreshed;
	}

	dispose() {
		this._disposed = true;
		this._quickInfoRequests?.clear();
	}

	receiveMessage(message, base) {
		let currentGroup = this._groupContentsView.getCurrentGroup();
		switch (message) {
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
			void this._reloadGroupMetadataLanguages();
			break;
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			this._handleDefaultLanguageChanged();
			break;
		case YLMessageTypes.ENTITY_ADDED:
		case YLMessageTypes.ENTITY_REMOVED:
			if ( base instanceof YLGroup ) void this._reloadGroups(message === YLMessageTypes.ENTITY_REMOVED && currentGroup && base.id === currentGroup.id ? this._importGroup : currentGroup);
			break;
		case YLMessageTypes.GROUP_SORTORDER_CHANGED:
			void this._reloadGroups(currentGroup);
			break;
		case YLMessageTypes.ENTITY_CHANGED:
			void this._refreshDisplayedContentInfo(base);
			if ( base instanceof YLGroup ) {
				let knownGroup = this._resolveGroupReference(base);
				if ( knownGroup ) this._mergeRemoteGroup(base, knownGroup);
				this._groupListView.updateUI();
				void this._refreshGroupBadge(knownGroup || base);
				if ( currentGroup && base.id === currentGroup.id ) {
					this._refreshGroupMetadata(currentGroup);
					void this._refreshGroupTagCount(currentGroup);
					this._updateTitle();
				}
			}
			break;
		case YLMessageTypes.GROUP_CONTENTS_CHANGED:
		case YLMessageTypes.GROUPCONTENTS_SORTORDER_CHANGED:
			if ( base instanceof YLGroup ) {
				void this._refreshGroupBadge(base);
				if ( currentGroup && currentGroup.id === base.id ) void this.loadGroup(currentGroup);
			}
			break;
		case YLMessageTypes.CONTENT_MOVED_TO_TRASH:
			if ( currentGroup ) void this.loadGroup(currentGroup);
			void this._refreshGroupBadge(this._importGroup);
			void this._refreshGroupBadge(this._trashGroup);
			break;
		case YLMessageTypes.TAG_ADDED:
		case YLMessageTypes.TAG_MODIFIED:
		case YLMessageTypes.TAG_REMOVED:
			if ( currentGroup ) void this._refreshGroupTagCount(currentGroup);
			break;
		}
	}
	
}
