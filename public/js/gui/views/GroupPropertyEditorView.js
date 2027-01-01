import GUIView from './GUIView.js';
import MetadataEditorControl from '../MetadataEditorControl.js';
import YLBaseTagsControl from '../YLBaseTagsControl.js';
import UIButton from '../UIButton.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class GroupPropertyEditorView extends GUIView {
	constructor(component=null, options={}) {
		let viewOptions = Object.assign({}, options || {});
		super(viewOptions.title || 'Metadaten der Gruppe', '#21498A');
		this._group = null;
		this.component = component;
		this._options = Object.assign({
			title: 'Metadaten der Gruppe',
			editableTypes: ['regular'],
			showTagCount: true,
			emptyTextFormatter: null
		}, viewOptions);

		this.initComponents();
		this.updateLanguage();

		this.setDisplayPanel(this._ui.panel);
	}

	initComponents() {
		this._preferredWidth = 300;
		this._preferredHeight = 420;
		// panel
		this._ui.panelTemplate = '<div></div>';
		this._ui.panel = $(this._ui.panelTemplate);

		this._metadataEditorControl = new MetadataEditorControl('title', 'Titel', null, null, 'comment', 'Anmerkung');
		this._ui.panel.append(this._metadataEditorControl.ui);
		if ( this._options.showTagCount ) this._ui.tagsButton = new YLBaseTagsControl();

		// toolbar buttons
		this._ui.toolbarTemplate = '<div class="ylbrowser-groupmetadata-info yltoolbar-info">&nbsp;<i class="far fa-clock text-secondary"></i> <span class="info-label text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.toolbarLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.resetButton = new UIButton('reset');
		this._ui.saveButton = new UIButton('save');
		this._ui.toolbar.append(this._ui.resetButton.ui);
		this._ui.toolbar.append(this._ui.saveButton.ui);
		if ( this._ui.tagsButton ) this._ui.toolbar.append(this._ui.tagsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);

		this.updateUI();
	}

	updateLanguage() {
		this.title = this._options.titleKey
			? t(this._options.titleKey)
			: (!this._options.title || this._options.title === 'Metadaten der Gruppe' ? t('groups.metadata') : this._options.title);
		this._metadataEditorControl.updateLanguage(t('metadata.title'), null, t('metadata.annotation'));
		if ( this._ui.tagsButton ) this._ui.tagsButton.updateLanguage();
		if ( this._group ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._group.timestamp));
	}

	updateUI() {
		let editable = !!this._group && this._options.editableTypes.indexOf(this._group.type) >= 0;
		let canEdit = !!this.emitIntent('group-metadata-can-edit', {group: this._group});

		if ( this._group ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._group.timestamp));

		this._metadataEditorControl.setEditable(editable && canEdit);
		this._ui.resetButton.setEnabled(editable && canEdit);
		this._ui.saveButton.setEnabled(editable && canEdit);
		if ( this._ui.tagsButton ) this._ui.tagsButton.setEnabled(editable && canEdit);
	}

	getMetadata() {
		return this._metadataEditorControl.getMetadata();
	}

	get saveButton() {
		return this._ui.saveButton;
	}

	get resetButton() {
		return this._ui.resetButton;
	}

	setTimeLabel(info) {
		this._ui.toolbarLabel.text(info);
	}

	setGroup(group, defLang) {
		this._group = group;
		let editable = !!group && this._options.editableTypes.indexOf(group.type) >= 0;
		if ( this._ui.tagsButton ) this._ui.tagsButton.setBase(editable ? group : null);
		if ( group != null ) {
			if ( editable ) {
				this._metadataEditorControl.baseID = group.id;
				let emptyText = (typeof this._options.emptyTextFormatter === 'function') ? this._options.emptyTextFormatter(group) : null;
				if ( !emptyText ) emptyText = group.uuid ? '('+group.uuid+')' : '('+group.id+')';
				this._metadataEditorControl.setEmptyText(emptyText);
				this._metadataEditorControl.setMetadata(this._group.metadata, defLang);
			}
			else {
				this._metadataEditorControl.baseID = null;
				this._metadataEditorControl.setEmptyText('');
				this._metadataEditorControl.setMetadata(null, defLang);
			}

		} else {
			this._metadataEditorControl.baseID = null;
			this._metadataEditorControl.setEmptyText('');
			this._metadataEditorControl.setMetadata(null, defLang);
		}
		if ( group == null || !this._options.showTagCount ) this.setTagCount(0);
		else void this.refreshTagCount();
		this.updateUI();
	}

	hasChanges() {
		return this._metadataEditorControl.hasChanges();
	}

	syncChanges() {
		this._metadataEditorControl.syncChanges();
	}

	markChangesPending() {
		this._metadataEditorControl.markChangesPending();
	}

	resetChanges() {
		this._metadataEditorControl.resetChanges();
	}

	focusTitle() {
		return this._metadataEditorControl.focusTitle({select: true});
	}

	refreshTagCount() {
		if ( !this._ui.tagsButton ) return Promise.resolve(0);
		return this._ui.tagsButton.refreshTagCount();
	}

	setTagCount(count) {
		if ( !this._ui.tagsButton ) return;
		this._ui.tagsButton.setTagCount(count);
	}

}
