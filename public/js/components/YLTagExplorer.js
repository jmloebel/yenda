import YLGroup from '../model/YLGroup.js';
import YLQuickInfo from '../model/YLQuickInfo.js';
import YLMessageTypes from '../events/YLMessageTypes.js';
import YLGroupBrowser from './YLGroupBrowser.js';
import YLTagListView from '../gui/views/YLTagListView.js';
import GroupContentsView from '../gui/views/GroupContentsView.js';
import GroupPropertyEditorView from '../gui/views/GroupPropertyEditorView.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {createMetadataSavepoint, restoreMetadataSavepoint} from '../util/MetadataSavepoint.js';
import {getUILocale, t} from '../util/Localization.js';

export default class YLTagExplorer extends YLGroupBrowser {
	constructor(tag=null, options={}) {
		super(tag, {
			componentTitle: t('tags.explorer'),
			taskbarTitle: t('tags.explorer'),
			componentClass: 'tagexplorer',
			...options
		});
		this._tagListView = this._groupListView;
		this._tagContentsView = this._groupContentsView;
		this.configureHelpTour('tagexplorer', [
			{id: 'tags', selector: '.frame-panel1', icon: 'fas fa-tags'},
			{id: 'contents', selector: '.frame-panel2', icon: 'fas fa-th-large'},
			{id: 'metadata', selector: '.frame-panel3', icon: 'fas fa-pen'}
		]);
	}

	_usesSpecialGroups() {
		return false;
	}

	_createListView() {
		return new YLTagListView(this, this._getDefaultLanguageID());
	}

	_createContentsView() {
		return new GroupContentsView(this, {
			mode: 'tag',
			titleKey: 'tags.contents',
			initialDisplayStyle: 'icon',
			autoListThreshold: 80
		});
	}

	_createMetadataEditorView() {
		return new GroupPropertyEditorView(this, {
			titleKey: 'tags.metadata',
			editableTypes: ['tag'],
			showTagCount: false,
			emptyTextFormatter: (currentTag) => this._getTagEmptyText(currentTag)
		});
	}

	_loadInitialBadges() {
		return;
	}

	_getDefaultSelection() {
		return null;
	}

	_getInitialSelection(tag=null) {
		return (tag instanceof YLGroup && tag.type === 'tag') ? tag : null;
	}

	_loadGroups() {
		return YLEditor.manager.getTagGroups();
	}

	getWorkspaceType() {
		return 'tag-explorer';
	}

	getWorkspaceState() {
		let tag = this._groupListView ? this._groupListView.getCurrentGroup() : this._group;
		return {tagID: tag && Number.isFinite(tag.id) ? tag.id : null};
	}

	async _prepareSelection(group) {
		return true;
	}

	async _applyLoadedContents(group, contents) {
		if ( this._groupContentsView.getCurrentGroup() && this._groupContentsView.getCurrentGroup().id === group.id ) {
			this._groupContentsView.setContents(contents);
			this._refreshGroupMetadata(group);
		}
	}

	_canPersistContentsSortOrder(group) {
		return group instanceof YLGroup && group.type === 'tag';
	}

	_setTagListInteractionEnabled(enabled) {
		if ( this._groupListView && typeof this._groupListView.setInteractionEnabled === 'function' ) this._groupListView.setInteractionEnabled(enabled);
	}

	_setTagListLoading(loading) {
		if ( !Number.isFinite(this._tagListLoadDepth) ) this._tagListLoadDepth = 0;
		if ( loading ) this._tagListLoadDepth += 1;
		else this._tagListLoadDepth = Math.max(0, this._tagListLoadDepth - 1);
		this._setTagListInteractionEnabled(this._tagListLoadDepth === 0);
	}

	async loadGroup(tag) {
		if ( !(tag instanceof YLGroup) || tag.type !== 'tag' ) return super.loadGroup(tag);
		this._setTagListLoading(true);
		try {
			return await super.loadGroup(tag);
		} finally {
			this._setTagListLoading(false);
		}
	}

	async askToSaveOrCancelChanges() {
		if ( this._savePromise ) return this._savePromise;
		if ( this._metadataEditorView.hasChanges() && YLEditor.gui.checkEditAbility(true) ) {
			let decision = await YLEditor.gui.displayUserChoiceDialog(t('tags.changedMetadata'), t('groups.saveChanges'));
			if ( decision == -1 ) return false;
			if ( decision == 1 ) return this.saveChanges();
			this.discardChanges();
		}
		return true;
	}

	saveChanges() {
		if ( this._savePromise ) return this._savePromise;
		let operation = this._performTagSaveChanges();
		let guardedOperation = operation.finally(() => {
			if ( this._savePromise === guardedOperation ) this._savePromise = null;
		});
		this._savePromise = guardedOperation;
		return guardedOperation;
	}

	async _performTagSaveChanges() {
		let tag = this._groupContentsView.getCurrentGroup();
		if ( !this._metadataEditorView.hasChanges() ) return true;
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;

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
			if ( tag ) tag.timestamp = Date.now();
			this._groupListView.updateUI();
			this._metadataEditorView.updateUI();
			this._updateTitle();
			if ( tag ) {
				YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, tag, this);
				YLEditor.gui.sendMessage(YLMessageTypes.TAG_MODIFIED, tag, this);
			}
			return true;
		} catch (error) {
			restoreMetadataSavepoint(records, savepoint);
			this._metadataEditorView.markChangesPending();
			YLEditor.gui.reportError(error, tag, this);
			return false;
		}
	}

	selectTag(tag, options={}) {
		return this.selectGroup(tag, options);
	}

	loadTag(tag) {
		return this.loadGroup(tag);
	}

	handleViewIntent(intent, payload, sourceView) {
		switch (intent) {
		case 'tag-list-can-edit':
			return YLEditor.gui.checkEditAbility(true);
		case 'tag-list-select':
			return this.selectGroup(payload ? payload.tag : null);
		case 'tag-list-menu-action':
			return this._handleTagListMenuAction(payload ? payload.action : null, payload ? payload.tag : null);
		case 'tag-list-dragover':
			return this._getTagListDropEffect(payload ? payload.tag : null, payload ? payload.event : null);
		case 'tag-list-drop':
			return this._handleTagListDrop(payload ? payload.tag : null, payload ? payload.event : null);
		case 'group-contents-dragover':
			return this._getTagContentsDropEffect(payload ? payload.group : null, payload ? payload.event : null);
		case 'group-contents-drop':
			return this._handleTagContentsDrop(payload ? payload.group : null, payload ? payload.event : null, payload ? payload.index : 0, payload ? payload.insertAfter : false);
		case 'group-contents-menu-action':
			return this._handleTagContentsMenuAction(payload ? payload.action : null, payload ? payload.selection : null);
		default:
			return super.handleViewIntent(intent, payload, sourceView);
		}
	}

	setGroupForContent(content) {
		if ( !(content instanceof YLQuickInfo) ) return;
		let tag = this._resolveGroupReference(content.baseID);
		if ( tag ) {
			void this.selectGroup(tag);
			return;
		}
		YLEditor.gui.displayInfoDialog(t('tags.notFoundTitle'), t('tags.notFound'));
	}

	_getTagDisplayTitle(tag) {
		if ( !(tag instanceof YLGroup) ) return '';
		let title = MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(tag, this._getDefaultLanguageID()));
		if ( title && title.length > 0 ) return title;
		if ( tag.uuid && tag.uuid.length > 0 ) return tag.uuid;
		return 'Tag ' + tag.id;
	}

	_getTagEmptyText(tag) {
		if ( !(tag instanceof YLGroup) ) return '';
		if ( tag.uuid && tag.uuid.length > 0 ) {
			let uuidParts = tag.uuid.split('-');
			let uuidSuffix = uuidParts.length > 0 ? uuidParts[uuidParts.length - 1] : tag.uuid;
			return 'Tag (' + uuidSuffix + ')';
		}
		return 'Tag (' + tag.id + ')';
	}

	_getGroupDisplayTitle(group) {
		return this._getTagDisplayTitle(group);
	}

	_sortTags(tags) {
		let defaultLanguageID = this._getDefaultLanguageID();
		return (Array.isArray(tags) ? tags.slice() : [])
			.filter((tag) => tag instanceof YLGroup && tag.type === 'tag')
			.sort(function(left, right) {
				let leftTitle = MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(left, defaultLanguageID));
				let rightTitle = MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(right, defaultLanguageID));
				leftTitle = leftTitle && leftTitle.length > 0 ? leftTitle : (left.uuid || ('Tag ' + left.id));
				rightTitle = rightTitle && rightTitle.length > 0 ? rightTitle : (right.uuid || ('Tag ' + right.id));
					return leftTitle.localeCompare(rightTitle, getUILocale(), {sensitivity: 'base'});
			});
	}

	_resolveGroupReference(groupOrId) {
		if ( groupOrId instanceof YLGroup ) groupOrId = groupOrId.id;
		if ( !Number.isFinite(groupOrId) ) return null;
		return (this._groupListView && Array.isArray(this._groupListView._groups) ? this._groupListView._groups : []).find((tag) => tag.id === groupOrId) || null;
	}

	_setGroups(groups, preferredGroup=null) {
		let sortedTags = this._sortTags(this._reconcileGroups(groups));
		this._groupListView.setGroups(sortedTags);
		let selectedGroup = this._resolveGroupReference(preferredGroup) || this._resolveGroupReference(this._group) || (sortedTags.length > 0 ? sortedTags[0] : null);
		if ( selectedGroup ) {
			this._group = selectedGroup;
			this._groupListView.setSelectedGroup(selectedGroup);
		} else this._groupListView.setSelectedGroup(null);
		return selectedGroup;
	}

	_updateTitle() {
		let tag = this._groupListView.getCurrentGroup();
		if ( !(tag instanceof YLGroup) ) {
			this.title = t('tags.explorer');
			this.taskbarTitle = t('tags.explorer');
			return;
		}
		let title = MetadataHelper.findValue('HIBase', 'title', MetadataHelper.getDefaultMetadataRecord(tag, this._getDefaultLanguageID()));
		let taskbarTitle = title && title.length > 0 ? title : (tag.uuid || ('Tag ' + tag.id));
		this.title = t('tags.titleWithName', {title: title && title.length > 0 ? '"' + title + '"' : taskbarTitle});
		this.taskbarTitle = taskbarTitle;
	}

	updateLanguage() {
		super.updateLanguage();
		this._updateTitle();
	}

	async _handleTagListMenuAction(action) {
		if ( action === 'create' ) return this._createGroup();
		if ( action === 'remove' ) return this._removeCurrentGroup();
		return false;
	}

	async _handleTagContentsMenuAction(action, selection) {
		switch (action) {
		case 'groupFromSelection':
			return this._createGroupFromSelection(selection);
		case 'removeSelection':
			return this._removeSelectionFromCurrentGroup(selection);
		default:
			return false;
		}
	}

	async _createGroup() {
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;
		if ( !await this.askToSaveOrCancelChanges() ) return false;
		try {
			let newTag = await YLEditor.manager.createTagGroup();
			await this._reloadGroups(newTag);
			await this.selectGroup(newTag, {force: true});
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newTag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.TAG_ADDED, newTag, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, null, this);
			return false;
		}
	}

	async _removeCurrentGroup() {
		if ( !YLEditor.gui.checkEditAbility(false) ) return false;
		let tag = this._groupListView.getCurrentGroup();
		if ( !(tag instanceof YLGroup) || tag.type !== 'tag' ) return false;
		let answer = await YLEditor.gui.displayUserYesNoDialog(t('tags.delete'), t('tags.deleteQuestion'));
		if ( !answer ) return false;
		this._metadataEditorView.resetChanges();
		try {
			let deleted = await YLEditor.manager.deleteTagGroup(tag);
			if ( !deleted ) return false;
			let nextTag = await this._reloadGroups(null);
			if ( nextTag ) await this.selectGroup(nextTag, {force: true});
			else this._clearCurrentSelection();
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_REMOVED, tag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.TAG_REMOVED, tag, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, tag, this);
			return false;
		}
	}

	async _createGroupFromSelection(selection) {
		let currentTag = this._groupContentsView.getCurrentGroup();
		let selectedContents = this._resolveSelection(selection);
		if ( !(currentTag instanceof YLGroup) || currentTag.type !== 'tag' || selectedContents.length === 0 || !YLEditor.gui.checkEditAbility(false) ) return false;
		if ( !await this.askToSaveOrCancelChanges() ) return false;

		try {
			let newTag = await YLEditor.manager.createTagGroup();
			let record = MetadataHelper.getDefaultMetadataRecord(newTag, this._getDefaultLanguageID());
			if ( record ) {
				MetadataHelper.setValue('HIBase', 'title', t('tags.selectionTitle', {title: this._getTagDisplayTitle(currentTag)}), record);
				await YLEditor.manager.updateFlexMetadataRecords([record]);
			}

			let selectedIDs = [];
			for ( let content of selectedContents ) {
				if ( await YLEditor.manager.copyToGroup(content.baseID, newTag) ) selectedIDs.push(content.baseID);
			}
			if ( selectedIDs.length > 0 ) await YLEditor.manager.updateGroupContentSortOrder(newTag, selectedIDs.join(','));

			await this._reloadGroups(newTag);
			await this.selectGroup(newTag, {force: true});
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_ADDED, newTag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, newTag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.TAG_ADDED, newTag, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, currentTag, this);
			return false;
		}
	}

	async _removeSelectionFromCurrentGroup(selection) {
		let tag = this._groupContentsView.getCurrentGroup();
		let selectedContents = this._resolveSelection(selection);
		if ( !(tag instanceof YLGroup) || tag.type !== 'tag' || selectedContents.length === 0 || !YLEditor.gui.checkEditAbility(false) ) return false;

		let answer = await YLEditor.gui.displayUserYesNoDialog(t('tags.removeSelection'), t('tags.removeSelectionQuestion'));
		if ( !answer ) return false;

		try {
			for ( let content of selectedContents ) await YLEditor.manager.removeFromGroup(content.baseID, tag);
			tag.timestamp = Date.now();
			await this.loadGroup(tag);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, tag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, tag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.TAG_MODIFIED, tag, this);
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, tag, this);
			return false;
		}
	}

	_getSourceGroupType(payload) {
		if ( !payload ) return null;
		let sourceTag = this._resolveGroupReference(payload.sourceGroupID);
		if ( sourceTag ) return sourceTag.type;
		return typeof payload.sourceGroupType === 'string' ? payload.sourceGroupType : null;
	}

	_isTransferredTagItem(item) {
		if ( !item || item.type !== 'HIGroup' || !Number.isFinite(item.baseID) ) return false;
		let referencedGroup = this._resolveGroupReference(item.baseID);
		return referencedGroup instanceof YLGroup && referencedGroup.type === 'tag';
	}

	_getTagTransferDropEffect(targetTag, payload, event) {
		let items = this._getTransferItems(payload);
		if ( !payload || items.length === 0 ) return false;
		if ( items.some((item) => this._isTransferredTagItem(item)) ) return false;
		if ( items.some((item) => item.type === 'HIGroup' && item.baseID === targetTag.id) ) return false;
		if ( items.every((item) => item.type === 'HIGroup' || item.type === 'HILayer') ) return 'link';
		if ( Number.isFinite(payload.sourceGroupID) && payload.sourceGroupID === targetTag.id ) return false;
		let sourceGroupType = this._getSourceGroupType(payload);
		if ( Number.isFinite(payload.sourceGroupID) && sourceGroupType && (sourceGroupType !== 'regular' || !(event && event.originalEvent && event.originalEvent.altKey)) ) return 'move';
		return 'copy';
	}

	_getTagListDropEffect(targetTag, event) {
		if ( !YLEditor.gui.checkEditAbility(true) || !(targetTag instanceof YLGroup) || targetTag.type !== 'tag' ) return false;
		if ( this._hasDroppedFiles(event) ) return 'copy';
		let payload = this._extractTransferPayload(event);
		if ( payload && payload.source === 'YLContentList' && payload.sourceGroupID === targetTag.id ) return false;
		return this._getTagTransferDropEffect(targetTag, payload, event);
	}

	_getTagContentsDropEffect(targetTag, event) {
		if ( !YLEditor.gui.checkEditAbility(true) || !(targetTag instanceof YLGroup) || targetTag.type !== 'tag' ) return false;
		if ( this._hasDroppedFiles(event) ) return 'copy';
		let payload = this._extractTransferPayload(event);
		if ( payload && payload.source === 'YLContentList' && payload.sourceGroupID === targetTag.id ) return 'move';
		return this._getTagTransferDropEffect(targetTag, payload, event);
	}

	async _handleTagListDrop(targetTag, event) {
		let droppedFiles = this._getDroppedFiles(event);
		if ( droppedFiles.length > 0 ) return this._importDroppedFiles(targetTag, droppedFiles);
		let payload = this._extractTransferPayload(event);
		let items = this._getTransferItems(payload);
		if ( !(targetTag instanceof YLGroup) || !payload || items.length === 0 ) return false;
		return this._transferItemsToTag(targetTag, payload, {event: event, dropIndex: null, insertAfter: false});
	}

	async _handleTagContentsDrop(targetTag, event, index=0, insertAfter=false) {
		let droppedFiles = this._getDroppedFiles(event);
		if ( droppedFiles.length > 0 ) return this._importDroppedFiles(targetTag, droppedFiles, index, insertAfter);
		let payload = this._extractTransferPayload(event);
		let items = this._getTransferItems(payload);
		if ( !(targetTag instanceof YLGroup) || !payload || items.length === 0 ) return false;
		if ( payload.source === 'YLContentList' && payload.sourceGroupID === targetTag.id ) return this._reorderGroupContents(targetTag, items, index, insertAfter);
		return this._transferItemsToTag(targetTag, payload, {event: event, dropIndex: index, insertAfter: insertAfter});
	}

	async _transferItemsToTag(targetTag, payload, options={}) {
		if ( !(targetTag instanceof YLGroup) || targetTag.type !== 'tag' || !YLEditor.gui.checkEditAbility(false) ) return false;
		let items = this._getTransferItems(payload);
		if ( items.length === 0 ) return false;
		if ( items.some((item) => this._isTransferredTagItem(item)) ) return false;
		if ( items.some((item) => item.type === 'HIGroup' && item.baseID === targetTag.id) ) return false;
		if ( Number.isFinite(payload.sourceGroupID) && payload.sourceGroupID === targetTag.id ) return false;

		let sourceGroupType = this._getSourceGroupType(payload);
		let movedBaseIDs = [];
		let shouldMove = Number.isFinite(payload.sourceGroupID) && sourceGroupType && (sourceGroupType !== 'regular' || !(options.event && options.event.originalEvent && options.event.originalEvent.altKey));
		try {
			for ( let item of items ) {
				let success = false;
				if ( item.type === 'HIGroup' || item.type === 'HILayer' ) success = await YLEditor.manager.copyToGroup(item.baseID, targetTag);
				else if ( shouldMove ) success = await YLEditor.manager.moveToGroup(item.baseID, payload.sourceGroupID, targetTag);
				else success = await YLEditor.manager.copyToGroup(item.baseID, targetTag);
				if ( success ) movedBaseIDs.push(item.baseID);
			}

			if ( movedBaseIDs.length === 0 ) return false;

			let currentTag = this._groupContentsView.getCurrentGroup();
			if ( currentTag && (currentTag.id === targetTag.id || currentTag.id === payload.sourceGroupID) ) {
				await this.loadGroup(currentTag);
				if ( currentTag.id === targetTag.id ) {
					if ( Number.isFinite(options.dropIndex) ) await this._applyDroppedItemsSortOrder(currentTag, movedBaseIDs, options.dropIndex, options.insertAfter);
					else await this._appendItemsSortOrder(currentTag, movedBaseIDs);
				}
			}

			let sourceTag = this._resolveGroupReference(payload.sourceGroupID);
			YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, targetTag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, targetTag, this);
			YLEditor.gui.sendMessage(YLMessageTypes.TAG_MODIFIED, targetTag, this);
			if ( sourceTag && sourceTag.id !== targetTag.id ) {
				YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, sourceTag, this);
				YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, sourceTag, this);
				YLEditor.gui.sendMessage(YLMessageTypes.TAG_MODIFIED, sourceTag, this);
			}
			return true;
		} catch (error) {
			YLEditor.gui.reportError(error, targetTag, this);
			return false;
		}
	}

	_shouldReloadCurrentTagOnContentsChange(currentTag, changedGroup) {
		if ( !(currentTag instanceof YLGroup) ) return false;
		if ( currentTag.type !== 'regular' ) return true;
		return changedGroup instanceof YLGroup && currentTag.id === changedGroup.id;
	}

	receiveMessage(message, base) {
		let currentTag = this._groupContentsView.getCurrentGroup();
		switch (message) {
		case YLMessageTypes.LANGUAGE_ADDED:
		case YLMessageTypes.LANGUAGE_REMOVED:
		case YLMessageTypes.DEFAULT_LANGUAGE_CHANGED:
			this._groupListView.setDefaultLanguage(this._getDefaultLanguageID());
			void this._reloadGroups(currentTag).then((selectedTag) => {
				if ( selectedTag ) {
					if ( currentTag ) void this.loadGroup(selectedTag);
					else this._updateTitle();
				} else this._clearCurrentSelection();
			}).catch((error) => {
				YLEditor.gui.reportError(error, currentTag, this);
			});
			break;
		case YLMessageTypes.ENTITY_ADDED:
		case YLMessageTypes.ENTITY_REMOVED:
			if ( base instanceof YLGroup && base.type === 'tag' ) {
				void this._reloadGroups(message === YLMessageTypes.ENTITY_REMOVED && currentTag && base.id === currentTag.id ? null : currentTag).then((selectedTag) => {
					if ( selectedTag ) {
						if ( currentTag && selectedTag.id !== currentTag.id ) return;
						if ( currentTag ) void this.loadGroup(selectedTag);
						else this._updateTitle();
					} else this._clearCurrentSelection();
				}).catch((error) => {
					YLEditor.gui.reportError(error, base, this);
				});
			}
			break;
		case YLMessageTypes.GROUP_SORTORDER_CHANGED:
			void this._reloadGroups(currentTag);
			break;
		case YLMessageTypes.ENTITY_CHANGED:
			if ( base instanceof YLGroup && base.type === 'tag' ) {
				let knownTag = this._resolveGroupReference(base);
				if ( knownTag ) this._mergeRemoteGroup(base, knownTag);
				this._groupListView.updateGroup(knownTag || base);
				if ( currentTag && currentTag.id === base.id ) {
					this._refreshGroupMetadata(knownTag || base);
					this._updateTitle();
				}
			}
			void this._refreshDisplayedContentInfo(base);
			break;
		case YLMessageTypes.GROUP_CONTENTS_CHANGED:
			if ( this._shouldReloadCurrentTagOnContentsChange(currentTag, base) ) void this.loadGroup(currentTag);
			break;
		case YLMessageTypes.GROUPCONTENTS_SORTORDER_CHANGED:
			if ( base instanceof YLGroup && currentTag && currentTag.id === base.id ) void this.loadGroup(currentTag);
			break;
		case YLMessageTypes.CONTENT_MOVED_TO_TRASH:
		case YLMessageTypes.MOVED_TO_TRASH:
			if ( currentTag && currentTag.type === 'tag' ) void this.loadGroup(currentTag);
			break;
		}
	}
}
