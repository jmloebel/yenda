import YLMessageTypes from '../events/YLMessageTypes.js';
import YLBase from '../model/YLBase.js';
import YLGroup from '../model/YLGroup.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {getUILocale, t} from '../util/Localization.js';
import {showModal} from '../util/BootstrapComponents.js';

export default class YLBaseTagsControl {
	constructor() {
		this._base = null;
		this._baseID = null;
		this._count = 0;
		this._enabled = true;
		this._loading = false;
		this._projectTagCount = 0;
		this._assignedTags = [];
		this._availableTags = [];
		this._countToken = 0;
		this._loadToken = 0;
		this._ui = {};

		this._initComponents();
		this.updateLanguage();
	}

	get ui() {
		return this._ui.button;
	}

	get count() {
		return this._count;
	}

	setBase(base = null) {
		this._base = (base instanceof YLBase) ? base : null;
		let numericBaseID = (base instanceof YLBase) ? base.id : Number(base);
		this._baseID = (Number.isFinite(numericBaseID) && numericBaseID > 0) ? numericBaseID : null;
		this.setTagCount(0);
		this._assignedTags = [];
		this._availableTags = [];
		this._projectTagCount = 0;
		this._renderDialog();
	}

	setEnabled(enabled) {
		this._enabled = enabled !== false;
		this._updateButton();
	}

	setTagCount(count) {
		let numericCount = Number(count);
		this._count = (Number.isFinite(numericCount) && numericCount > 0) ? Math.round(numericCount) : 0;
		if ( this._ui.label ) this._ui.label.text(t('tags.title') + ' (' + this._count + ')');
		this._updateButton();
	}

	refreshTagCount() {
		let token = ++this._countToken;
		if ( !this._baseID ) {
			this.setTagCount(0);
			return Promise.resolve(0);
		}
		if ( typeof YLEditor === 'undefined' || !YLEditor.manager || typeof YLEditor.manager.getTagCountForElement !== 'function' ) {
			this.setTagCount(0);
			return Promise.resolve(0);
		}

		let control = this;
		return YLEditor.manager.getTagCountForElement(this._baseID).then(function(count) {
			if ( token !== control._countToken ) return count;
			control.setTagCount(count);
			return control._count;
		}).catch(function() {
			if ( token !== control._countToken ) return 0;
			control.setTagCount(0);
			return 0;
		});
	}

	openDialog() {
		if ( !this._canOpen() ) return Promise.resolve(false);
		let control = this;
		return this._loadDialogState().then(function(loaded) {
			if ( !loaded ) return false;
			control._showDialog();
			return true;
		}).catch(function(error) {
			control._reportError(error);
			return false;
		});
	}

	_initComponents() {
		this._ui.button = $('<button type="button" class="yl-base-tags-button"><span class="yl-base-tags-button-icon" aria-hidden="true"></span><span class="yl-base-tags-button-label">Tags (0)</span></button>');
		this._ui.label = this._ui.button.find('.yl-base-tags-button-label');
		this._ui.button.attr('title', 'Tags bearbeiten...');
		this._ui.button.on('click.ylbasetags', () => { void this.openDialog(); });

		this._ui.modal = $(
			'<div class="modal fade yl-base-tags-dialog" tabindex="-1" role="dialog">'
			+ '<div class="modal-dialog modal-dialog-centered" role="document">'
			+ '<div class="modal-content">'
			+ '<div class="modal-header">'
			+ '<h5 class="modal-title">Element Tags Bearbeiten</h5>'
			+ '<button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Schliessen"></button>'
			+ '</div>'
			+ '<div class="modal-body">'
			+ '<div class="yl-base-tags-panel">'
			+ '<div class="mb-2"><select class="form-select form-select-sm yl-base-tags-select"></select></div>'
			+ '<div class="yl-base-tags-loading text-muted small d-none"><i class="fas fa-spinner fa-spin"></i> Tags werden geladen...</div>'
			+ '<div class="yl-base-tags-list">'
			+ '<div class="yl-base-tags-empty text-muted small"></div>'
			+ '<div class="yl-base-tags-assigned"></div>'
			+ '</div>'
			+ '<div class="yl-base-tags-note text-muted small"></div>'
			+ '</div>'
			+ '</div>'
			+ '</div>'
			+ '</div>'
			+ '</div>'
		);
		$('body').prepend(this._ui.modal);

		this._ui.select = this._ui.modal.find('.yl-base-tags-select');
		this._ui.loading = this._ui.modal.find('.yl-base-tags-loading');
		this._ui.empty = this._ui.modal.find('.yl-base-tags-empty');
		this._ui.assigned = this._ui.modal.find('.yl-base-tags-assigned');
		this._ui.note = this._ui.modal.find('.yl-base-tags-note');
		this._ui.note.text('Hinweis: Änderungen werden sofort gespeichert.');
		this._ui.empty.text('- Keine Tags hinzugefügt -');

		this._ui.select.on('change.ylbasetags', () => {
			let selectedID = Number(this._ui.select.val());
			if ( Number.isFinite(selectedID) && selectedID > 0 ) void this._addTag(selectedID);
		});
		this._ui.assigned.on('click.ylbasetags', '.yl-base-tags-chip-remove', (event) => {
			let button = $(event.currentTarget);
			let tagID = Number(button.closest('.yl-base-tags-chip').attr('data-tag-id'));
			if ( Number.isFinite(tagID) && tagID > 0 ) void this._removeTag(tagID);
		});
		this._ui.modal.on('shown.bs.modal', () => {
			if ( this._ui.select && this._ui.select.length > 0 ) this._ui.select.trigger('focus');
		});

		this._renderDialog();
	}

	updateLanguage() {
		if ( !this._ui.button ) return;
		this._ui.label.text(t('tags.title') + ' (' + this._count + ')');
		this._ui.button.attr('title', t('tags.edit'));
		this._ui.modal.find('.modal-title').text(t('tags.editElement'));
		this._ui.modal.find('.btn-close').attr('aria-label', t('tags.close'));
		this._ui.loading.html('<i class="fas fa-spinner fa-spin"></i> ' + t('tags.loading'));
		this._ui.note.text(t('tags.immediateNote'));
		this._ui.empty.text(t('tags.noneAssigned'));
		this._renderDialog();
		this._updateButton();
	}

	_canOpen() {
		return !!this._baseID && this._enabled !== false && this._hasEditAbility();
	}

	_hasEditAbility() {
		return !!(typeof YLEditor !== 'undefined'
			&& YLEditor.gui
			&& typeof YLEditor.gui.checkEditAbility === 'function'
			&& YLEditor.gui.checkEditAbility(true));
	}

	_updateButton() {
		let disabled = !this._baseID || this._enabled === false || this._loading || !this._hasEditAbility();
		this._ui.button.prop('disabled', disabled);
		this._ui.button.attr('aria-disabled', disabled ? 'true' : 'false');
	}

	_showDialog() {
		showModal(this._ui.modal, {backdrop: 'static'});
	}

	_setLoading(loading) {
		this._loading = loading === true;
		if ( this._ui.loading ) this._ui.loading.toggleClass('d-none', !this._loading);
		this._renderDialog();
		this._updateButton();
	}

	_loadDialogState() {
		if ( !this._baseID ) return Promise.resolve(false);
		if ( typeof YLEditor === 'undefined' || !YLEditor.manager ) return Promise.resolve(false);

		let token = ++this._loadToken;
		this._setLoading(true);
		return Promise.all([
			YLEditor.manager.getTagGroups(),
			YLEditor.manager.getTagIDsForBase(this._baseID)
		]).then(([projectTags, assignedIDs]) => {
			if ( token !== this._loadToken ) return false;

			let tags = Array.isArray(projectTags)
				? projectTags.filter((tag) => tag instanceof YLGroup && tag.type === 'tag')
				: [];
			let assignedSet = new Set(Array.isArray(assignedIDs) ? assignedIDs.map((id) => Number(id)) : []);
			this._projectTagCount = tags.length;
			this._assignedTags = this._sortTags(tags.filter((tag) => assignedSet.has(tag.id)));
			this._availableTags = this._sortTags(tags.filter((tag) => !assignedSet.has(tag.id)));
			this.setTagCount(this._assignedTags.length);
			this._renderDialog();
			return true;
		}).finally(() => {
			if ( token === this._loadToken ) this._setLoading(false);
		});
	}

	_renderDialog() {
		if ( !this._ui.select ) return;

		this._ui.select.empty();
		let placeholder = $('<option value=""></option>');
		placeholder.text(this._projectTagCount > 0 ? t('tags.add') : t('tags.noneInProject'));
		this._ui.select.append(placeholder);
		for ( let tag of this._availableTags ) {
			let option = $('<option></option>');
			option.attr('value', tag.id);
			option.text(this._getTagName(tag));
			this._ui.select.append(option);
		}
		this._ui.select.val('');
		this._ui.select.prop('disabled', this._loading || this._availableTags.length === 0);

		this._ui.assigned.empty();
		let hasAssignedTags = this._assignedTags.length > 0;
		this._ui.empty.toggleClass('d-none', hasAssignedTags || this._loading);
		for ( let tag of this._assignedTags ) this._ui.assigned.append(this._createAssignedTagUI(tag));
	}

	_createAssignedTagUI(tag) {
		let chip = $('<div class="yl-base-tags-chip"></div>');
		chip.attr('data-tag-id', tag.id);
		let label = $('<span class="yl-base-tags-chip-label"></span>');
		label.text(this._getTagName(tag));
		let button = $('<button type="button" class="yl-base-tags-chip-remove">x</button>');
		button.attr('aria-label', t('tags.remove'));
		button.prop('disabled', this._loading);
		chip.append(label, button);
		return chip;
	}

	_sortTags(tags = []) {
		return tags.slice().sort((left, right) => this._getTagName(left).localeCompare(this._getTagName(right), getUILocale(), {sensitivity: 'base'}));
	}

	_getTagName(tag) {
		if ( !(tag instanceof YLGroup) ) return '';
		let record = MetadataHelper.getDefaultMetadataRecord(tag, this._getDefaultLanguageID());
		let title = MetadataHelper.findValue('HIBase', 'title', record);
		if ( typeof title === 'string' && title.trim().length > 0 ) return title.trim();
		if ( tag.uuid && tag.uuid.length > 0 ) {
			let parts = tag.uuid.split('-');
			let suffix = parts.length > 0 ? parts[parts.length - 1] : tag.uuid;
			return 'Tag (' + suffix + ')';
		}
		return 'Tag (' + tag.id + ')';
	}

	_getDefaultLanguageID() {
		let project = (typeof YLEditor !== 'undefined' && YLEditor.manager && typeof YLEditor.manager.getProject === 'function')
			? YLEditor.manager.getProject()
			: null;
		return project && project.defLang ? project.defLang.languageId : 'de';
	}

	_addTag(tagID) {
		if ( this._loading || !this._baseID || typeof YLEditor === 'undefined' || !YLEditor.manager ) return Promise.resolve(false);
		let tag = this._availableTags.find((entry) => entry.id === tagID) || null;
		if ( !(tag instanceof YLGroup) ) return Promise.resolve(false);

		this._setLoading(true);
		return YLEditor.manager.addToGroup(this._baseID, tag.id).then((success) => {
			if ( success === false ) return false;
			this._availableTags = this._availableTags.filter((entry) => entry.id !== tag.id);
			this._assignedTags = this._sortTags(this._assignedTags.concat([tag]));
			this.setTagCount(this._assignedTags.length);
			this._renderDialog();
			this._emitTagMembershipMessages(tag);
			return true;
		}).catch((error) => {
			this._reportError(error);
			return false;
		}).finally(() => {
			this._setLoading(false);
		});
	}

	_removeTag(tagID) {
		if ( this._loading || !this._baseID || typeof YLEditor === 'undefined' || !YLEditor.manager ) return Promise.resolve(false);
		let tag = this._assignedTags.find((entry) => entry.id === tagID) || null;
		if ( !(tag instanceof YLGroup) ) return Promise.resolve(false);

		this._setLoading(true);
		return YLEditor.manager.removeFromGroup(this._baseID, tag.id).then((success) => {
			if ( success === false ) return false;
			this._assignedTags = this._assignedTags.filter((entry) => entry.id !== tag.id);
			this._availableTags = this._sortTags(this._availableTags.concat([tag]));
			this.setTagCount(this._assignedTags.length);
			this._renderDialog();
			this._emitTagMembershipMessages(tag);
			return true;
		}).catch((error) => {
			this._reportError(error);
			return false;
		}).finally(() => {
			this._setLoading(false);
		});
	}

	_emitTagMembershipMessages(tag) {
		if ( !(tag instanceof YLGroup) ) return;
		if ( typeof YLEditor === 'undefined' || !YLEditor.gui || typeof YLEditor.gui.sendMessage !== 'function' ) return;
		YLEditor.gui.sendMessage(YLMessageTypes.GROUP_CONTENTS_CHANGED, tag, this);
		YLEditor.gui.sendMessage(YLMessageTypes.ENTITY_CHANGED, tag, this);
		YLEditor.gui.sendMessage(YLMessageTypes.TAG_MODIFIED, tag, this);
	}

	_reportError(error) {
		if ( typeof YLEditor === 'undefined' || !YLEditor.gui || typeof YLEditor.gui.reportError !== 'function' ) return;
		YLEditor.gui.reportError(error, this._base || null, this);
	}
}
