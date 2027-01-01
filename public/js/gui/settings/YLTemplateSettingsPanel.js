import YLMessageTypes from '../../events/YLMessageTypes.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {moveIDInCompleteOrder, normalizeCompleteIDOrder} from '../../util/LegacyTransfer.js';
import {getUILocale, t, tp} from '../../util/Localization.js';

export default class YLTemplateSettingsPanel {
	constructor() {
		this._project = null;
		this._selectedTemplateID = null;
		this._selectedFieldID = null;
		this._fieldScreenLanguage = null;
		this._formState = null;
		this._formSavePromise = null;
		this._busy = false;
		this._templateSortableActive = false;
		this._fieldSortableActive = false;
		this._initUI();
		this.updateLanguage();
	}

	get element() {
		return this._ui.element;
	}

	_getEditorRuntime() {
		return (typeof YLEditor !== 'undefined') ? YLEditor : null;
	}

	setProject(project) {
		let nextProject = project || null;
		let sameProject = this._project && nextProject && this._project.id === nextProject.id;
		let preserveTemplateSelection = sameProject ? this._selectedTemplateID : null;
		let preserveFieldSelection = sameProject ? this._selectedFieldID : null;
		let preserveFieldLanguage = sameProject ? this._fieldScreenLanguage : null;
		if ( !sameProject ) this._formState = null;

		this._project = nextProject;
		this._selectedTemplateID = preserveTemplateSelection;
		this._selectedFieldID = preserveFieldSelection;
		this._fieldScreenLanguage = preserveFieldLanguage;
		this._render();
	}

	refreshRuntimeState() {
		this._render();
	}

	updateLanguage() {
		this._ui.listKicker.text(t('template.kicker'));
		this._ui.listTitle.text(t('template.listTitle'));
		this._ui.detailKicker.text(t('template.detailKicker'));
		this._ui.detailTitle.text(t('template.detailTitle'));
		this._ui.actions.attr({'role': 'group', 'aria-label': t('template.actions.label')});
		this._ui.list.attr({'role': 'listbox', 'aria-label': t('template.listTitle')});
		this._ui.empty.text(t('template.empty.list'));
		this._render();
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $(
			'<section class="settings-section-panel template-settings-panel">'
				+'<div class="template-settings-grid">'
					+'<section class="settings-card template-settings-list-card">'
						+'<div class="settings-card-kicker"></div>'
						+'<h2 class="settings-card-title"></h2>'
						+'<div class="project-settings-mode template-settings-mode invisible"></div>'
						+'<div class="template-settings-note" role="status" aria-live="polite"></div>'
						+'<div class="template-settings-actions"></div>'
						+'<div class="template-settings-list"></div>'
						+'<div class="template-settings-empty invisible"></div>'
					+'</section>'
					+'<section class="settings-card template-settings-detail-card">'
						+'<div class="settings-card-kicker"></div>'
						+'<h2 class="settings-card-title"></h2>'
						+'<div class="template-settings-detail-host"></div>'
					+'</section>'
				+'</div>'
			+'</section>'
		);

		this._ui.list = this._ui.element.find('.template-settings-list');
		this._ui.empty = this._ui.element.find('.template-settings-empty');
		this._ui.note = this._ui.element.find('.template-settings-note');
		this._ui.mode = this._ui.element.find('.template-settings-mode');
		this._ui.actions = this._ui.element.find('.template-settings-actions');
		this._ui.detailHost = this._ui.element.find('.template-settings-detail-host');
		this._ui.listKicker = this._ui.element.find('.template-settings-list-card > .settings-card-kicker');
		this._ui.listTitle = this._ui.element.find('.template-settings-list-card > .settings-card-title');
		this._ui.detailKicker = this._ui.element.find('.template-settings-detail-card > .settings-card-kicker');
		this._ui.detailTitle = this._ui.element.find('.template-settings-detail-card > .settings-card-title');
	}

	_setBusy(busy) {
		this._busy = !!busy;
		this._ui.element.toggleClass('busy', this._busy);
		this._ui.element.attr('aria-busy', this._busy ? 'true' : 'false');
		this._render();
	}

	_render() {
		this._renderMode();
		this._renderNote();
		this._renderActions();
		this._renderList();
		this._renderSelection();
		this._configureSortables();
	}

	_renderMode() {
		let readOnly = !!this._project && !this._canAdmin();
		this._ui.mode.toggleClass('invisible', !readOnly);
		this._ui.mode.text(readOnly ? t('template.mode.readOnly') : '');
	}

	_renderNote() {
		let note = '';
		let templates = this._getVisibleTemplates();
		if ( !this._project ) {
			note = '';
		} else if ( this._busy ) {
			note = t('template.note.processing');
		} else if ( templates.length === 0 ) {
			note = t('template.note.noVisible');
		} else if ( this._canAdmin() ) {
			note = templates.length > 1
				? t('template.note.sortable')
				: t('template.note.single');
		} else {
			note = t('template.note.readOnly');
		}
		this._ui.note.text(note);
	}

	_renderActions() {
		this._ui.actions.empty();
		let templates = this._getVisibleTemplates();
		let selectedTemplate = this._resolveSelectedTemplate();
		let selectedIndex = selectedTemplate ? templates.findIndex((template) => template.id === selectedTemplate.id) : -1;
		let addButton = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('template.actions.add'));
		let editButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('template.actions.edit'));
		let removeButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('template.actions.remove'));
		let moveUpButton = $('<button type="button" class="btn btn-sm btn-outline-light template-settings-move-button"><i class="fas fa-arrow-up" aria-hidden="true"></i><span></span></button>');
		let moveDownButton = $('<button type="button" class="btn btn-sm btn-outline-light template-settings-move-button"><i class="fas fa-arrow-down" aria-hidden="true"></i><span></span></button>');
		moveUpButton.find('span').text(t('template.actions.moveUp'));
		moveDownButton.find('span').text(t('template.actions.moveDown'));

		addButton.prop('disabled', this._busy || !this._canAdmin() || this._getAvailableTemplateChoices().length === 0);
		editButton.prop('disabled', this._busy || !this._canAdmin() || !this._canEditSelectedTemplate());
		removeButton.prop('disabled', this._busy || !this._canAdmin() || !this._canRemoveSelectedTemplate());
		moveUpButton.prop('disabled', this._busy || !this._canAdmin() || selectedIndex <= 0);
		moveDownButton.prop('disabled', this._busy || !this._canAdmin() || selectedIndex < 0 || selectedIndex >= templates.length - 1);

		addButton.on('click', () => this._openAddTemplateForm());
		editButton.on('click', () => this._openEditTemplateForm());
		removeButton.on('click', () => { void this._removeSelectedTemplate(); });
		moveUpButton.on('click', () => { void this._moveSelectedTemplate(-1); });
		moveDownButton.on('click', () => { void this._moveSelectedTemplate(1); });

		this._ui.actions.append(addButton, editButton, removeButton, moveUpButton, moveDownButton);
	}

	_renderList() {
		let templates = this._getVisibleTemplates();
		let selectedTemplate = this._resolveSelectedTemplate();
		this._ui.list.empty();

		for ( let [index, template] of templates.entries() ) {
			let item = $('<div class="template-settings-item"></div>');
			item.attr('data-template-id', String(template.id));
			if ( selectedTemplate && template.id === selectedTemplate.id ) item.addClass('active');

			let button = $('<button type="button" class="template-settings-item-button btn btn-link"></button>');
			button.attr({'role': 'option', 'aria-selected': selectedTemplate && template.id === selectedTemplate.id ? 'true' : 'false'});
			button.prop('disabled', this._busy);
			button.on('click', () => {
				if ( this._busy ) return;
				this._selectedTemplateID = template.id;
				this._selectedFieldID = null;
				this._formState = null;
				this._render();
			});

			let itemIndex = $('<span class="template-settings-item-index"></span>').text(String(index + 1).padStart(2, '0'));
			let copy = $('<span class="template-settings-item-copy"></span>');
			copy.append($('<span class="template-settings-item-title"></span>').text(this._getTemplateDisplayName(template)));
			copy.append($('<span class="template-settings-item-subtitle"></span>').text(this._getTemplateSubtitle(template)));

			let handle = $('<span class="template-settings-item-handle fas fa-grip-vertical" aria-hidden="true"></span>');
			handle.toggleClass('disabled', !this._canAdmin() || this._busy || templates.length < 2);

			button.append(itemIndex);
			button.append(copy);
			item.append(button);
			item.append(handle);
			this._ui.list.append(item);
		}

		let hasTemplates = templates.length > 0;
		this._ui.list.toggleClass('invisible', !hasTemplates);
		this._ui.empty.toggleClass('invisible', hasTemplates);
		this._ui.empty.text(hasTemplates ? '' : t('template.empty.list'));
	}

	_renderSelection() {
		this._ui.fieldList = null;
		if ( this._formState && this._formState.mode === 'add' ) {
			this._renderAddTemplateForm();
			return;
		}

		if ( this._formState && this._formState.mode === 'edit' ) {
			this._renderEditTemplateForm();
			return;
		}

		let template = this._resolveSelectedTemplate();
		this._ui.detailHost.empty();

		if ( !this._project ) {
			this._ui.detailHost.append($('<div class="template-settings-empty-state"></div>').text(t('template.empty.noProject')));
			return;
		}

		if ( !template ) {
			this._ui.detailHost.append($('<div class="template-settings-empty-state"></div>').text(t('template.empty.noSelection')));
			return;
		}

		let shell = $('<div class="template-settings-detail-shell"></div>');
		let header = $('<div class="template-settings-detail-header"></div>');
		let titleBlock = $('<div class="template-settings-detail-title-block"></div>');
		titleBlock.append($('<div class="template-settings-detail-title"></div>').text(this._getTemplateDisplayName(template)));
		titleBlock.append($('<div class="template-settings-detail-subtitle"></div>').text(this._getTemplateHeaderSubtitle(template)));
		header.append(titleBlock);
		header.append($('<span class="template-settings-type-badge"></span>').text(this._getTemplateTypeLabel(template)));
		shell.append(header);

		let stats = $('<dl class="project-settings-stats template-settings-template-stats"></dl>');
		stats.append(this._createStatRow(t('template.stats.namespacePrefix'), template.namespacePrefix || '-'));
		stats.append(this._createStatRow(t('template.stats.namespaceURI'), template.namespaceURI || '-'));
		stats.append(this._createStatRow(t('template.stats.schemaLocation'), template.namespaceURL || '-'));
		stats.append(this._createStatRow(t('template.stats.fields'), String(Array.isArray(template.entries) ? template.entries.length : 0)));
		shell.append(stats);

		shell.append(this._renderFieldSection(template));

		this._ui.detailHost.append(shell);
	}

	_renderFieldSection(template) {
		let section = $('<div class="template-settings-field-section template-settings-field-manager"></div>');
		let selectedField = this._resolveSelectedField(template);
		let screenLanguage = this._resolveFieldScreenLanguage(template);
		let fieldLanguageOptions = this._getFieldScreenLanguageOptions(template);

		let toolbar = $('<div class="template-settings-field-toolbar"></div>');
		let toolbarCopy = $('<div class="template-settings-field-toolbar-copy"></div>');
		toolbarCopy.append($('<div class="project-settings-language-column-title"></div>').text(t('template.field.title')));
		toolbarCopy.append(
			$('<div class="template-settings-field-toolbar-note"></div>').text(
				this._isCustomTemplate(template)
					? t('template.field.helpCustom')
					: t('template.field.helpStandard')
			)
		);
		toolbar.append(toolbarCopy);

		let languageField = $('<label class="template-settings-field-language"></label>');
		languageField.append($('<span></span>').text(t('template.field.screenLanguage')));
		let languageSelect = $('<select class="form-control form-control-sm template-settings-form-select template-settings-field-language-select"></select>');
		for ( let languageID of fieldLanguageOptions ) {
			languageSelect.append($('<option></option>').val(languageID).text(this._formatLanguageLabel(languageID)));
		}
		languageSelect.val(screenLanguage);
		languageSelect.prop('disabled', this._busy || (this._formState && this._formState.mode === 'editField'));
		languageSelect.on('change', () => {
			this._fieldScreenLanguage = languageSelect.val() || screenLanguage;
			this._render();
		});
		languageField.append(languageSelect);
		toolbar.append(languageField);
		section.append(toolbar);

		let actions = $('<div class="template-settings-field-actions"></div>');
		actions.attr({'role': 'group', 'aria-label': t('template.field.actionsLabel')});
		let entries = Array.isArray(template.entries) ? template.entries : [];
		let selectedFieldIndex = selectedField ? entries.findIndex((entry) => entry.id === selectedField.id) : -1;
		let editButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('template.actions.editDisplayName'));
		let addButton = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('template.actions.addField'));
		let removeButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('template.actions.removeField'));
		let moveUpButton = $('<button type="button" class="btn btn-sm btn-outline-light template-settings-move-button"><i class="fas fa-arrow-up" aria-hidden="true"></i><span></span></button>');
		let moveDownButton = $('<button type="button" class="btn btn-sm btn-outline-light template-settings-move-button"><i class="fas fa-arrow-down" aria-hidden="true"></i><span></span></button>');
		moveUpButton.find('span').text(t('template.actions.moveUp'));
		moveDownButton.find('span').text(t('template.actions.moveDown'));
		editButton.prop('disabled', this._busy || !this._canEditFieldDisplayName(template) || !selectedField);
		addButton.prop('disabled', this._busy || !this._canModifyFields(template));
		removeButton.prop('disabled', this._busy || !this._canModifyFields(template) || !selectedField);
		moveUpButton.prop('disabled', this._busy || !this._canSortFields(template) || selectedFieldIndex <= 0);
		moveDownButton.prop('disabled', this._busy || !this._canSortFields(template) || selectedFieldIndex < 0 || selectedFieldIndex >= entries.length - 1);
		editButton.on('click', () => this._openEditFieldForm(template));
		addButton.on('click', () => this._openAddFieldForm(template));
		removeButton.on('click', () => { void this._removeSelectedField(template); });
		moveUpButton.on('click', () => { void this._moveSelectedField(-1, template); });
		moveDownButton.on('click', () => { void this._moveSelectedField(1, template); });
		actions.append(editButton, addButton, removeButton, moveUpButton, moveDownButton);
		section.append(actions);

		let fieldsList = $('<div class="template-settings-field-list" role="listbox"></div>');
		fieldsList.attr('aria-label', t('template.field.title'));
		this._ui.fieldList = fieldsList;
		if ( entries.length === 0 ) {
			fieldsList.append(
				$('<div class="template-settings-empty-state compact"></div>').text(
					this._canModifyFields(template)
						? t('template.field.emptyCustom')
						: t('template.field.emptyStandard')
				)
			);
		} else {
			for ( let [index, entry] of entries.entries() ) {
				let row = $('<div class="template-settings-field-row"></div>');
				row.attr('data-field-id', String(entry.id));
				if ( selectedField && entry.id === selectedField.id ) row.addClass('active');
				let rowMain = $('<div class="template-settings-field-row-main"></div>');
				let selectButton = $('<button type="button" class="template-settings-field-select btn btn-link" role="option"></button>');
				selectButton.attr('aria-selected', selectedField && entry.id === selectedField.id ? 'true' : 'false');
				selectButton.prop('disabled', this._busy);
				selectButton.on('click', () => {
					if ( this._busy ) return;
					let shouldResetForm = !!(this._formState && this._formState.mode === 'addField');
					if ( this._formState && this._formState.mode === 'editField' && this._formState.fieldID !== entry.id ) shouldResetForm = true;
					this._selectedFieldID = entry.id;
					if ( shouldResetForm ) this._formState = null;
					this._render();
				});

				let copy = $('<div class="template-settings-field-copy"></div>');
				copy.append($('<div class="template-settings-field-label"></div>').text(this._getTemplateFieldLabel(template, entry, screenLanguage)));
				copy.append($('<div class="template-settings-field-key"></div>').text(this._getTemplateFieldMetaLabel(entry)));
				selectButton.append(copy);
				rowMain.append(selectButton);
				let handle = $('<span class="template-settings-field-handle fas fa-grip-vertical" aria-hidden="true"></span>');
				handle.toggleClass('disabled', !this._canSortFields(template));
				rowMain.append(handle);
				row.append(rowMain);
				if ( this._formState && this._formState.mode === 'editField' && this._formState.fieldID === entry.id ) {
					row.append(this._renderEditFieldForm(template, entry, screenLanguage));
				}
				fieldsList.append(row);
			}
		}
		if ( this._formState && this._formState.mode === 'addField' ) section.append(this._renderAddFieldForm(template));
		section.append(fieldsList);

		return section;
	}

	_renderEditFieldForm(template, selectedField, screenLanguage) {
		let activeField = selectedField || this._resolveSelectedField(template);
		if ( !activeField ) return $('<div class="template-settings-empty-state compact"></div>').text(t('template.empty.noField'));
		let activeLanguage = this._formState && this._formState.languageID ? this._formState.languageID : screenLanguage;

		let form = $('<div class="template-settings-inline-editor"></div>');
		form.on('click', (event) => event.stopPropagation());

		let displayNameField = $('<label class="template-settings-inline-editor-field" for="template-settings-field-displayname"></label>');
		displayNameField.append($('<span></span>').text(t('template.field.displayName', {language: activeLanguage})));
		let displayNameInput = $('<input id="template-settings-field-displayname" type="text" class="form-control form-control-sm" />').val(this._formState.displayName || '');
		displayNameField.append(displayNameInput);
		form.append(displayNameField);

		let actions = $('<div class="template-settings-inline-editor-actions"></div>');
		let cancelButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('common.cancel'));
		let saveButton = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('template.actions.saveChanges'));

		let updateState = () => {
			this._formState.displayName = displayNameInput.val() == null ? '' : String(displayNameInput.val());
			saveButton.prop('disabled', this._busy || this._formState.displayName === this._formState.initialDisplayName);
		};

		cancelButton.on('click', () => this._closeForm());
		saveButton.on('click', () => { updateState(); void this.saveChanges(); });
		displayNameInput.on('input', updateState);
		displayNameInput.on('keydown', (event) => {
			if ( event.key !== 'Enter' ) return;
			event.preventDefault();
			updateState();
			if ( !saveButton.prop('disabled') ) void this.saveChanges();
		});
		updateState();
		actions.append(cancelButton, saveButton);
		form.append(actions);

		return form;
	}

	_renderAddFieldForm(template) {
		if ( !this._formState || this._formState.mode !== 'addField' ) return $('<div></div>');

		let validationState = this._validateAddFieldState(template, this._formState.tagname || '');
		let form = $('<div class="template-settings-form-shell template-settings-field-detail"></div>');
		form.append($('<div class="settings-card-kicker"></div>').text(t('template.form.addKicker')));
		form.append($('<h2 class="settings-card-title"></h2>').text(t('template.form.addFieldTitle')));

		let tagField = $('<div class="project-settings-field"></div>');
		tagField.append($('<label for="template-settings-field-tagname"></label>').text(t('template.form.xmlTagName')));
		let tagInput = $('<input id="template-settings-field-tagname" type="text" class="form-control form-control-sm" />').val(this._formState.tagname || '');
		tagInput.prop('disabled', this._busy);
		tagField.append(tagInput);
		form.append(tagField);

		let typeField = $('<div class="project-settings-field"></div>');
		typeField.append($('<label for="template-settings-field-type"></label>').text(t('template.form.fieldType')));
		let typeSelect = $('<select id="template-settings-field-type" class="form-control form-control-sm template-settings-form-select"></select>');
		typeSelect.append($('<option></option>').val('singleLine').text(t('template.field.type.singleLine')));
		typeSelect.append($('<option></option>').val('richText').text(t('template.field.type.richText')));
		typeSelect.val(this._formState.richText ? 'richText' : 'singleLine');
		typeSelect.prop('disabled', this._busy);
		typeField.append(typeSelect);
		form.append(typeField);

		form.append($('<div class="template-settings-form-note"></div>').text(t('template.form.addFieldNote')));
		let validation = $('<div class="template-settings-form-validation"></div>');
		validation.text(validationState.valid ? '' : validationState.message);
		form.append(validation);

		let actions = $('<div class="project-settings-actions template-settings-form-actions"></div>');
		let cancelButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('common.cancel'));
		let saveButton = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('template.actions.addField'));
		saveButton.prop('disabled', this._busy || !validationState.valid);

		let updateState = () => {
			this._formState.tagname = (tagInput.val() || '').trim();
			this._formState.richText = typeSelect.val() === 'richText';
			let nextState = this._validateAddFieldState(template, this._formState.tagname);
			validation.text(nextState.valid ? '' : nextState.message);
			saveButton.prop('disabled', this._busy || !nextState.valid);
		};

		cancelButton.on('click', () => this._closeForm());
		saveButton.on('click', () => { updateState(); void this.saveChanges(); });
		tagInput.on('input', updateState);
		typeSelect.on('change', updateState);
		actions.append(cancelButton, saveButton);
		form.append(actions);

		return form;
	}

	_renderAddTemplateForm() {
		this._ui.detailHost.empty();
		let choices = this._getAvailableTemplateChoices();
		let form = $('<div class="template-settings-form-shell"></div>');
		form.append($('<div class="settings-card-kicker"></div>').text(t('template.form.addKicker')));
		form.append($('<h2 class="settings-card-title"></h2>').text(t('template.form.addTemplateTitle')));

		let field = $('<div class="project-settings-field"></div>');
		field.append($('<label for="template-settings-choice"></label>').text(t('template.form.selectTemplate')));
		let select = $('<select id="template-settings-choice" class="form-control form-control-sm template-settings-form-select"></select>');
		for ( let choice of choices ) select.append($('<option></option>').val(choice.key).text(choice.label));
		select.val(this._formState && this._formState.choiceKey ? this._formState.choiceKey : (choices[0] ? choices[0].key : ''));
		field.append(select);
		form.append(field);

		form.append($('<div class="template-settings-form-note"></div>').text(t('template.form.addTemplateNote')));
		let validation = $('<div class="template-settings-form-validation"></div>');
		if ( choices.length === 0 ) validation.text(t('template.form.noChoices'));
		form.append(validation);

		let actions = $('<div class="project-settings-actions template-settings-form-actions"></div>');
		let cancelButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('common.cancel'));
		let saveButton = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('template.actions.add'));
		saveButton.prop('disabled', this._busy || choices.length === 0);
		cancelButton.on('click', () => this._closeForm());
		saveButton.on('click', () => { this._formState.choiceKey = select.val() || ''; void this.saveChanges(); });
		select.on('change', () => {
			this._formState.choiceKey = select.val() || '';
			validation.text('');
		});
		actions.append(cancelButton, saveButton);
		form.append(actions);

		this._ui.detailHost.append(form);
	}

	_renderEditTemplateForm() {
		this._ui.detailHost.empty();
		let form = $('<div class="template-settings-form-shell"></div>');
		form.append($('<div class="settings-card-kicker"></div>').text(t('template.form.editKicker')));
		form.append($('<h2 class="settings-card-title"></h2>').text(t('template.form.editTemplateTitle')));

		let prefixField = $('<div class="project-settings-field"></div>');
		prefixField.append($('<label></label>').text(t('template.form.prefix')));
		prefixField.append($('<div class="template-settings-static-value"></div>').text(this._formState.namespacePrefix || '-'));
		form.append(prefixField);

		let uriField = $('<div class="project-settings-field"></div>');
		uriField.append($('<label for="template-settings-uri"></label>').text(t('template.form.namespaceURI')));
		let uriInput = $('<input id="template-settings-uri" type="text" class="form-control form-control-sm" />').val(this._formState.namespaceURI || '');
		uriField.append(uriInput);
		form.append(uriField);

		let urlField = $('<div class="project-settings-field"></div>');
		urlField.append($('<label for="template-settings-url"></label>').text(t('template.form.schemaURL')));
		let urlInput = $('<input id="template-settings-url" type="text" class="form-control form-control-sm" />').val(this._formState.namespaceURL || '');
		urlField.append(urlInput);
		form.append(urlField);

		let validation = $('<div class="template-settings-form-validation"></div>');
		let state = this._validateEditState(this._formState.namespaceURI || '', this._formState.namespaceURL || '');
		if ( !state.valid ) validation.text(state.message);
		form.append(validation);

		let actions = $('<div class="project-settings-actions template-settings-form-actions"></div>');
		let cancelButton = $('<button type="button" class="btn btn-sm btn-outline-light"></button>').text(t('common.cancel'));
		let saveButton = $('<button type="button" class="btn btn-sm btn-light"></button>').text(t('template.actions.saveChanges'));
		saveButton.prop('disabled', this._busy || !state.valid || !this.hasChanges());

		let updateState = () => {
			this._formState.namespaceURI = uriInput.val() || '';
			this._formState.namespaceURL = urlInput.val() || '';
			let nextState = this._validateEditState(this._formState.namespaceURI, this._formState.namespaceURL);
			validation.text(nextState.valid ? '' : nextState.message);
			saveButton.prop('disabled', this._busy || !nextState.valid || !this.hasChanges());
		};

		cancelButton.on('click', () => this._closeForm());
		saveButton.on('click', () => { updateState(); void this.saveChanges(); });
		uriInput.on('input', updateState);
		urlInput.on('input', updateState);
		actions.append(cancelButton, saveButton);
		form.append(actions);

		this._ui.detailHost.append(form);
	}

	_createStatRow(label, value) {
		let row = $('<div></div>');
		row.append($('<dt></dt>').text(label));
		row.append($('<dd></dd>').text(value));
		return row;
	}

	_getVisibleTemplates() {
		if ( !this._project || !Array.isArray(this._project.templates) ) return [];
		return this._project.templates.filter((template) => template && template.namespacePrefix !== 'HIBase');
	}

	_getAllTemplates() {
		return this._project && Array.isArray(this._project.templates) ? this._project.templates : [];
	}

	_getAvailableTemplateChoices() {
		let existingPrefixes = new Set(this._getAllTemplates().map((template) => String(template && template.namespacePrefix ? template.namespacePrefix : '').toLowerCase()));
		let choices = [];
		if ( !existingPrefixes.has('dc') ) {
			choices.push({key: 'dc', namespacePrefix: 'dc', label: t('template.choice.dc')});
			choices.push({key: 'dcRichText', namespacePrefix: 'dc', label: t('template.choice.dcRichText')});
		}
		if ( !existingPrefixes.has('cdwalite') ) {
			choices.push({key: 'cdwa', namespacePrefix: 'cdwalite', label: t('template.choice.cdwa')});
			choices.push({key: 'cdwaRichText', namespacePrefix: 'cdwalite', label: t('template.choice.cdwaRichText')});
		}
		if ( !existingPrefixes.has('vra4') ) choices.push({key: 'vra4RichText', namespacePrefix: 'vra4', label: t('template.choice.vra4RichText')});
		if ( !existingPrefixes.has('vra4hdlbg') ) choices.push({key: 'vra4hdlbgRichText', namespacePrefix: 'vra4hdlbg', label: t('template.choice.vra4hdlbgRichText')});
		if ( !existingPrefixes.has('custom') ) choices.push({key: 'custom', namespacePrefix: 'custom', label: t('template.choice.custom')});
		return choices;
	}

	_findTemplateByPrefix(namespacePrefix) {
		if ( typeof namespacePrefix !== 'string' || namespacePrefix.length === 0 ) return null;
		let normalized = namespacePrefix.toLowerCase();
		return this._getAllTemplates().find((template) => template && String(template.namespacePrefix || '').toLowerCase() === normalized) || null;
	}

	_canEditSelectedTemplate() {
		let template = this._resolveSelectedTemplate();
		return !!(template && String(template.namespacePrefix || '').toLowerCase() === 'custom');
	}

	_canRemoveSelectedTemplate() {
		let template = this._resolveSelectedTemplate();
		if ( !template ) return false;
		if ( String(template.namespacePrefix || '').toLowerCase() === 'hiinternal' ) return false;
		return this._getVisibleTemplates().length > 1;
	}

	_resolveSelectedTemplate() {
		let templates = this._getVisibleTemplates();
		if ( templates.length === 0 ) {
			this._selectedTemplateID = null;
			return null;
		}

		let selectedTemplate = templates.find((template) => template.id === this._selectedTemplateID) || null;
		if ( !selectedTemplate ) {
			selectedTemplate = templates[0];
			this._selectedTemplateID = selectedTemplate.id;
		}

		return selectedTemplate;
	}

	_getTemplateTypeLabel(template) {
		let prefix = String(template && template.namespacePrefix ? template.namespacePrefix : '').toLowerCase();
		if ( prefix === 'custom' ) return t('template.type.custom');
		if ( prefix === 'hiinternal' ) return t('template.type.internal');
		return t('template.type.standard');
	}

	_getInterfaceLanguageID() {
		return getUILocale();
	}

	_getTemplateDisplayName(template) {
		let label = MetadataHelper.getTemplateDisplayName(template, this._getInterfaceLanguageID());
		if ( label && label.length > 0 ) return label;
		return template && template.namespacePrefix ? template.namespacePrefix : '-';
	}

	_getTemplateSubtitle(template) {
		let entryCount = Array.isArray(template.entries) ? template.entries.length : 0;
		return tp('template.count.fields', entryCount) + ' · ' + this._getTemplateTypeLabel(template);
	}

	_getTemplateHeaderSubtitle(template) {
		let subtitle = this._getTemplateSubtitle(template);
		if ( template.namespaceURI ) subtitle += ' · ' + template.namespaceURI;
		return subtitle;
	}

	_getTemplateFieldLabel(template, entry, languageID=null) {
		if ( !languageID ) languageID = this._project && this._project.defLang ? this._project.defLang.languageId : 'de';
		let label = MetadataHelper.getTemplateKeyDisplayName(template, entry, languageID);
		if ( label && label.length > 0 ) return label;
		return entry && entry.tagname ? entry.tagname : '-';
	}

	_getTemplateFieldMetaLabel(entry) {
		if ( !entry ) return '-';
		let parts = [];
		if ( entry.tagname ) parts.push(entry.tagname);
		parts.push(entry.richText ? t('template.field.type.richText') : t('template.field.type.singleLine'));
		return parts.join(' · ');
	}

	_getFieldScreenLanguageOptions(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		let languages = [];
		let appendLanguage = (languageID) => {
			if ( typeof languageID !== 'string' || languageID.length === 0 ) return;
			if ( !languages.includes(languageID) ) languages.push(languageID);
		};

		if ( this._project && this._project.defLang && this._project.defLang.languageId ) appendLanguage(this._project.defLang.languageId);
		for ( let language of (this._project && Array.isArray(this._project.languages) ? this._project.languages : []) ) {
			appendLanguage(language && language.languageId ? language.languageId : null);
		}
		for ( let entry of (activeTemplate && Array.isArray(activeTemplate.entries) ? activeTemplate.entries : []) ) {
			for ( let displayName of (entry && Array.isArray(entry.displayNames) ? entry.displayNames : []) ) {
				appendLanguage(displayName && displayName.language ? displayName.language : null);
			}
		}

		if ( languages.length === 0 ) appendLanguage('de');
		return languages;
	}

	_resolveFieldScreenLanguage(template=null) {
		let languages = this._getFieldScreenLanguageOptions(template);
		if ( !languages.includes(this._fieldScreenLanguage) ) {
			let defaultLanguage = this._project && this._project.defLang ? this._project.defLang.languageId : null;
			this._fieldScreenLanguage = defaultLanguage && languages.includes(defaultLanguage) ? defaultLanguage : languages[0];
		}
		return this._fieldScreenLanguage;
	}

	_formatLanguageLabel(languageID) {
		if ( typeof languageID !== 'string' || languageID.length === 0 ) return '-';
		try {
			if ( typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function' ) {
				let displayNames = new Intl.DisplayNames([getUILocale()], {type: 'language'});
				let label = displayNames.of(languageID);
				if ( label && label.length > 0 ) return label + ' (' + languageID + ')';
			}
		} catch (error) {
		}
		return languageID;
	}

	_resolveSelectedField(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		let entries = activeTemplate && Array.isArray(activeTemplate.entries) ? activeTemplate.entries : [];
		if ( entries.length === 0 ) {
			this._selectedFieldID = null;
			return null;
		}

		let selectedField = entries.find((entry) => entry.id === this._selectedFieldID) || null;
		if ( !selectedField ) {
			selectedField = entries[0];
			this._selectedFieldID = selectedField.id;
		}

		return selectedField;
	}

	_findFieldByTagname(template, tagname) {
		if ( !template || typeof tagname !== 'string' || tagname.length === 0 ) return null;
		return (template.entries || []).find((entry) => entry && entry.tagname === tagname) || null;
	}

	_hasExplicitFieldDisplayName(entry, languageID) {
		if ( !entry || typeof languageID !== 'string' || languageID.length === 0 || !Array.isArray(entry.displayNames) ) return false;
		return entry.displayNames.some((displayName) => displayName && displayName.language === languageID);
	}

	_getExplicitFieldDisplayName(entry, languageID) {
		if ( !entry || typeof languageID !== 'string' || languageID.length === 0 ) return '';
		let match = Array.isArray(entry.displayNames)
			? entry.displayNames.find((displayName) => displayName && displayName.language === languageID)
			: null;
		return match && match.displayName != null ? String(match.displayName) : '';
	}

	_isCustomTemplate(template) {
		return !!(template && String(template.namespacePrefix || '').toLowerCase() === 'custom');
	}

	_canModifyFields(template) {
		return this._canAdmin() && this._isCustomTemplate(template);
	}

	_canEditFieldDisplayName(template) {
		return this._canModifyFields(template);
	}

	_canSortFields(template) {
		return !!(this._canAdmin() && template && Array.isArray(template.entries) && template.entries.length > 1);
	}

	_openAddTemplateForm() {
		if ( this._busy || !this._canAdmin() ) return false;
		let choices = this._getAvailableTemplateChoices();
		if ( choices.length === 0 ) {
			let editor = this._getEditorRuntime();
			if ( editor && editor.gui ) editor.gui.displayInfoDialog(t('template.error.addTemplateTitle'), t('template.form.noChoices'));
			return false;
		}
		this._formState = {mode: 'add', choiceKey: choices[0].key};
		this._render();
		return true;
	}

	_openEditTemplateForm() {
		if ( this._busy || !this._canAdmin() ) return false;
		let template = this._resolveSelectedTemplate();
		if ( !template || String(template.namespacePrefix || '').toLowerCase() !== 'custom' ) return false;
		this._formState = {
			mode: 'edit',
			templateID: template.id,
			namespacePrefix: template.namespacePrefix,
			namespaceURI: template.namespaceURI || '',
			namespaceURL: template.namespaceURL || '',
			initialNamespaceURI: template.namespaceURI || '',
			initialNamespaceURL: template.namespaceURL || ''
		};
		this._render();
		return true;
	}

	_openAddFieldForm(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		if ( this._busy || !this._canModifyFields(activeTemplate) ) return false;
		this._formState = {mode: 'addField', tagname: '', richText: false};
		this._render();
		return true;
	}

	_openEditFieldForm(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		let selectedField = this._resolveSelectedField(activeTemplate);
		let languageID = this._resolveFieldScreenLanguage(activeTemplate);
		if ( this._busy || !this._canEditFieldDisplayName(activeTemplate) || !selectedField ) return false;

		this._formState = {
			mode: 'editField',
			fieldID: selectedField.id,
			languageID: languageID,
			hasExplicitDisplayNameEntry: this._hasExplicitFieldDisplayName(selectedField, languageID),
			explicitDisplayName: this._getExplicitFieldDisplayName(selectedField, languageID),
			displayName: this._getTemplateFieldLabel(activeTemplate, selectedField, languageID),
			initialDisplayName: this._getTemplateFieldLabel(activeTemplate, selectedField, languageID)
		};
		this._render();
		return true;
	}

	_closeForm() {
		this._formState = null;
		this._render();
	}

	hasChanges() {
		if ( !this._formState ) return false;
		switch (this._formState.mode) {
		case 'edit':
			return String(this._formState.namespaceURI || '') !== String(this._formState.initialNamespaceURI || '')
				|| String(this._formState.namespaceURL || '') !== String(this._formState.initialNamespaceURL || '');
		case 'addField':
			return String(this._formState.tagname || '').trim().length > 0 || this._formState.richText === true;
		case 'editField':
			return String(this._formState.displayName || '') !== String(this._formState.initialDisplayName || '');
		default:
			return false;
		}
	}

	resetChanges() {
		if ( this._busy || this._formSavePromise ) return false;
		this._closeForm();
		return true;
	}

	waitForPendingChanges() {
		return this._formSavePromise || Promise.resolve(true);
	}

	hasPendingChanges() { return !!this._formSavePromise; }

	saveChanges() {
		if ( this._formSavePromise ) return this._formSavePromise;
		let operation = this._performFormSave();
		let guardedOperation = operation.finally(() => {
			if ( this._formSavePromise === guardedOperation ) this._formSavePromise = null;
		});
		this._formSavePromise = guardedOperation;
		return guardedOperation;
	}

	async _performFormSave() {
		if ( !this._formState ) return true;
		switch (this._formState.mode) {
		case 'add':
			return this._submitAddTemplateForm();
		case 'edit':
			return this._submitEditTemplateForm();
		case 'addField':
			return this._submitAddFieldForm();
		case 'editField':
			return this._submitEditFieldForm();
		default:
			return false;
		}
	}

	_validateEditState(namespaceURI, namespaceURL) {
		if ( namespaceURI && !/^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s]+$/.test(namespaceURI) ) return {valid: false, message: t('template.validation.invalidURI')};
		if ( namespaceURL ) {
			try {
				new URL(namespaceURL);
			} catch (error) {
				return {valid: false, message: t('template.validation.invalidURL')};
			}
		}
		return {valid: true, message: ''};
	}

	_validateAddFieldState(template, tagname) {
		let normalizedTagname = typeof tagname === 'string' ? tagname.trim() : '';
		if ( normalizedTagname.length === 0 ) return {valid: false, message: t('template.validation.emptyTag')};
		if ( !/^[a-zA-Z][a-zA-Z0-9]*$/.test(normalizedTagname) ) return {valid: false, message: t('template.validation.invalidTag')};
		let exists = !!(template && Array.isArray(template.entries) && template.entries.some((entry) => entry && entry.tagname === normalizedTagname));
		if ( exists ) return {valid: false, message: t('template.validation.existingTag')};
		return {valid: true, message: ''};
	}

	async _applyTemplateMutationResult(updatedProject, options={}) {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui || !updatedProject ) return false;
		let hasSelectedFieldID = Object.prototype.hasOwnProperty.call(options, 'selectedFieldID');
		let selectedTemplateID = Number.isFinite(options.selectedTemplateID) ? options.selectedTemplateID : null;
		let selectedPrefix = typeof options.selectedPrefix === 'string' ? options.selectedPrefix : null;
		let selectedFieldTagname = typeof options.selectedFieldTagname === 'string' ? options.selectedFieldTagname : null;
		let settingsPerspective = editor.gui.getPerspective('settings');
		if ( settingsPerspective && typeof settingsPerspective.setProject === 'function' ) settingsPerspective.setProject(updatedProject);
		else this.setProject(updatedProject);

		if ( Number.isFinite(selectedTemplateID) ) this._selectedTemplateID = selectedTemplateID;
		else if ( selectedPrefix ) {
			let selectedTemplate = this._findTemplateByPrefix(selectedPrefix);
			this._selectedTemplateID = selectedTemplate ? selectedTemplate.id : this._selectedTemplateID;
		}

		let activeTemplate = this._resolveSelectedTemplate();
		if ( hasSelectedFieldID ) this._selectedFieldID = Number.isFinite(options.selectedFieldID) ? options.selectedFieldID : null;
		else if ( selectedFieldTagname && activeTemplate ) {
			let selectedField = this._findFieldByTagname(activeTemplate, selectedFieldTagname);
			this._selectedFieldID = selectedField ? selectedField.id : null;
		}

		this._formState = null;
		this._render();
		void editor.gui.loadProjectsOverview(false);
		editor.gui.sendMessage(YLMessageTypes.TEMPLATE_CHANGED, null, this);
		editor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, this);
		return true;
	}

	async _submitAddTemplateForm() {
		if ( this._busy || !this._formState || this._formState.mode !== 'add' ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) return false;
		let choice = this._getAvailableTemplateChoices().find((entry) => entry.key === this._formState.choiceKey) || null;
		if ( !choice ) return false;
		let template = MetadataHelper.getTemplateBlueprintByChoice(choice.key);
		if ( !template ) return false;

		this._setBusy(true);
		try {
			let updatedProject = await editor.manager.addTemplateToProject(template, this._project ? this._project.id : null);
			if ( !updatedProject ) {
				editor.gui.displayInfoDialog(t('template.error.addTemplateTitle'), t('template.error.addTemplate'));
				return false;
			}
			return this._applyTemplateMutationResult(updatedProject, {selectedPrefix: choice.namespacePrefix});
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async _submitAddFieldForm(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		if ( this._busy || !this._formState || this._formState.mode !== 'addField' || !this._canModifyFields(activeTemplate) ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui || !activeTemplate ) return false;
		let tagname = typeof this._formState.tagname === 'string' ? this._formState.tagname.trim() : '';
		let validation = this._validateAddFieldState(activeTemplate, tagname);
		if ( !validation.valid ) {
			this._render();
			return false;
		}

		this._setBusy(true);
		try {
			let updatedProject = await editor.manager.addSetToTemplate(activeTemplate.id, tagname, !!this._formState.richText);
			if ( !updatedProject ) {
				editor.gui.displayInfoDialog(t('template.error.addFieldTitle'), t('template.error.addField'));
				return false;
			}
			return this._applyTemplateMutationResult(updatedProject, {selectedTemplateID: activeTemplate.id, selectedFieldTagname: tagname});
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async _submitEditFieldForm(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		if ( this._busy || !this._formState || this._formState.mode !== 'editField' || !this._canEditFieldDisplayName(activeTemplate) ) return false;

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui || !activeTemplate ) return false;

		let selectedField = activeTemplate && Array.isArray(activeTemplate.entries)
			? activeTemplate.entries.find((entry) => entry && entry.id === this._formState.fieldID)
			: null;
		if ( !selectedField ) return false;

		let nextDisplayName = this._formState.displayName == null ? '' : String(this._formState.displayName);
		if ( nextDisplayName === this._formState.initialDisplayName ) {
			this._closeForm();
			return false;
		}

		this._setBusy(true);
		try {
			let updatedProject = !this._formState.hasExplicitDisplayNameEntry
				? await editor.manager.createSetDisplayName(selectedField.id, this._formState.languageID, nextDisplayName)
				: await editor.manager.updateSetDisplayName(selectedField.id, this._formState.languageID, nextDisplayName);
			if ( !updatedProject ) {
				editor.gui.displayInfoDialog(t('template.error.editDisplayNameTitle'), t('template.error.editDisplayName'));
				return false;
			}
			return this._applyTemplateMutationResult(updatedProject, {selectedTemplateID: activeTemplate.id, selectedFieldID: selectedField.id});
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async _submitEditTemplateForm() {
		if ( this._busy || !this._formState || this._formState.mode !== 'edit' ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) return false;
		let validation = this._validateEditState(this._formState.namespaceURI, this._formState.namespaceURL);
		if ( !validation.valid ) {
			this._render();
			return false;
		}

		this._setBusy(true);
		try {
			let updatedProject = await editor.manager.updateTemplate(this._formState.templateID, this._formState.namespaceURI, this._formState.namespaceURL);
			if ( !updatedProject ) {
				editor.gui.displayInfoDialog(t('template.error.editTemplateTitle'), t('template.error.editTemplate'));
				return false;
			}
			return this._applyTemplateMutationResult(updatedProject, {selectedTemplateID: this._formState.templateID});
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async _removeSelectedField(template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		let selectedField = this._resolveSelectedField(activeTemplate);
		if ( this._busy || !this._canModifyFields(activeTemplate) || !selectedField ) return false;

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) return false;

		let confirmed = await editor.gui.displayUserYesNoDialog(
			t('template.error.removeFieldTitle'),
			t('template.confirm.removeField')
		);
		if ( !confirmed ) return false;

		this._setBusy(true);
		try {
			let updatedProject = await editor.manager.removeSetFromTemplate(selectedField.id);
			if ( !updatedProject ) {
				editor.gui.displayInfoDialog(t('template.error.removeFieldTitle'), t('template.error.removeField'));
				return false;
			}
			return this._applyTemplateMutationResult(updatedProject, {selectedTemplateID: activeTemplate.id, selectedFieldID: null});
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async _removeSelectedTemplate() {
		if ( this._busy || !this._canAdmin() ) return false;
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) return false;
		let template = this._resolveSelectedTemplate();
		if ( !template || !this._canRemoveSelectedTemplate() ) return false;

		let confirmed = await editor.gui.displayUserYesNoDialog(
			t('template.error.removeTemplateTitle'),
			t('template.confirm.removeTemplate')
		);
		if ( !confirmed ) return false;

		this._setBusy(true);
		try {
			let updatedProject = await editor.manager.removeTemplateFromProject(template.id);
			if ( !updatedProject ) {
				editor.gui.displayInfoDialog(t('template.error.removeTemplateTitle'), t('template.error.removeTemplate'));
				return false;
			}
			let fallbackTemplate = (updatedProject.templates || []).find((entry) => entry && entry.namespacePrefix !== 'HIBase') || null;
			return this._applyTemplateMutationResult(updatedProject, {selectedTemplateID: fallbackTemplate ? fallbackTemplate.id : null});
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	_configureSortables() {
		this._configureTemplateSortable();
		this._configureFieldSortable();
	}

	_configureTemplateSortable() {
		if ( this._templateSortableActive ) {
			try {
				this._ui.list.sortable('destroy');
			} catch (error) {
			}
			this._templateSortableActive = false;
		}

		if ( !this._project || this._busy || !this._canAdmin() ) return;
		if ( this._getVisibleTemplates().length < 2 ) return;
		if ( !this._ui.list || this._ui.list.length === 0 ) return;
		if ( typeof this._ui.list.sortable !== 'function' ) return;

		this._ui.list.sortable({
			axis: 'y',
			containment: 'parent',
			cursor: 'grabbing',
			handle: '.template-settings-item-handle',
			items: '> .template-settings-item',
			tolerance: 'pointer',
			placeholder: 'template-settings-sort-placeholder',
			update: () => {
				void this._persistSortOrderFromDOM();
			}
		});
		this._templateSortableActive = true;
	}

	_configureFieldSortable() {
		if ( this._fieldSortableActive && this._ui.fieldList && this._ui.fieldList.length > 0 ) {
			try {
				this._ui.fieldList.sortable('destroy');
			} catch (error) {
			}
		}
		this._fieldSortableActive = false;

		let template = this._resolveSelectedTemplate();
		if ( !template || this._busy || !this._canSortFields(template) ) return;
		if ( !this._ui.fieldList || this._ui.fieldList.length === 0 ) return;
		if ( typeof this._ui.fieldList.sortable !== 'function' ) return;

		this._ui.fieldList.sortable({
			axis: 'y',
			containment: 'parent',
			cursor: 'grabbing',
			handle: '.template-settings-field-handle',
			items: '> .template-settings-field-row',
			tolerance: 'pointer',
			placeholder: 'template-settings-field-sort-placeholder',
			update: () => {
				void this._persistFieldSortOrderFromDOM();
			}
		});
		this._fieldSortableActive = true;
	}

	_readTemplateOrderFromDOM() {
		let order = [];
		this._ui.list.children('.template-settings-item').each(function() {
			let templateID = Number($(this).attr('data-template-id'));
			if ( Number.isFinite(templateID) ) order.push(templateID);
		});
		return order;
	}

	_readFieldOrderFromDOM() {
		let order = [];
		if ( !this._ui.fieldList || this._ui.fieldList.length === 0 ) return order;
		this._ui.fieldList.children('.template-settings-field-row').each(function() {
			let fieldID = Number($(this).attr('data-field-id'));
			if ( Number.isFinite(fieldID) ) order.push(fieldID);
		});
		return order;
	}

	async _moveSelectedTemplate(offset) {
		let templates = this._getVisibleTemplates();
		let selectedTemplate = this._resolveSelectedTemplate();
		let order = selectedTemplate ? moveIDInCompleteOrder(templates.map((template) => template.id), selectedTemplate.id, offset) : null;
		if ( this._busy || !this._canAdmin() || !order ) return false;
		return this._persistTemplateOrder(order);
	}

	async _moveSelectedField(offset, template=null) {
		let activeTemplate = template || this._resolveSelectedTemplate();
		let selectedField = this._resolveSelectedField(activeTemplate);
		let entries = activeTemplate && Array.isArray(activeTemplate.entries) ? activeTemplate.entries : [];
		let order = selectedField ? moveIDInCompleteOrder(entries.map((entry) => entry.id), selectedField.id, offset) : null;
		if ( this._busy || !this._canSortFields(activeTemplate) || !order ) return false;
		return this._persistFieldOrder(activeTemplate, order);
	}

	async _persistSortOrderFromDOM() {
		return this._persistTemplateOrder(this._readTemplateOrderFromDOM());
	}

	async _persistTemplateOrder(templateIDs=[]) {
		if ( this._busy || !this._project || !this._canAdmin() ) {
			this._render();
			return false;
		}

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) {
			this._render();
			return false;
		}

		let currentIDs = this._getVisibleTemplates().map((template) => template.id);
		let normalizedOrder = normalizeCompleteIDOrder(templateIDs, currentIDs);
		if ( !normalizedOrder ) {
			this._render();
			return false;
		}
		let sortOrder = normalizedOrder.join(',');
		this._setBusy(true);
		try {
			let success = await editor.manager.updateProjectTemplateSortOrder(sortOrder);
			if ( !success ) {
				editor.gui.displayInfoDialog(t('template.error.sortTemplatesTitle'), t('template.error.sortTemplates'));
				return false;
			}

			editor.gui.sendMessage(YLMessageTypes.TEMPLATE_CHANGED, null, this);
			editor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, this);
			return true;
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
			this._render();
		}
	}

	async _persistFieldSortOrderFromDOM() {
		let template = this._resolveSelectedTemplate();
		return this._persistFieldOrder(template, this._readFieldOrderFromDOM());
	}

	async _persistFieldOrder(template, fieldIDs=[]) {
		if ( this._busy || !this._project || !template || !this._canSortFields(template) ) {
			this._render();
			return false;
		}

		let editor = this._getEditorRuntime();
		if ( !editor || !editor.manager || !editor.gui ) {
			this._render();
			return false;
		}

		let currentIDs = Array.isArray(template.entries) ? template.entries.map((entry) => entry.id) : [];
		let normalizedOrder = normalizeCompleteIDOrder(fieldIDs, currentIDs);
		if ( !normalizedOrder ) {
			this._render();
			return false;
		}
		let sortOrder = normalizedOrder.join(',');
		this._setBusy(true);
		try {
			let success = await editor.manager.updateTemplateFieldSortOrder(template.id, sortOrder);
			if ( !success ) {
				editor.gui.displayInfoDialog(t('template.error.sortFieldsTitle'), t('template.error.sortFields'));
				return false;
			}

			editor.gui.sendMessage(YLMessageTypes.TEMPLATE_CHANGED, null, this);
			editor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, this);
			return true;
		} catch (error) {
			editor.gui.reportError(error, this._project, null);
			return false;
		} finally {
			this._setBusy(false);
			this._render();
		}
	}

	_canAdmin() {
		let editor = this._getEditorRuntime();
		return !!(editor && editor.manager && typeof editor.manager.canAdministrateProject === 'function' && editor.manager.canAdministrateProject());
	}
}
