import YLMessageTypes from '../../events/YLMessageTypes.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {t} from '../../util/Localization.js';

export default class YLPreferenceSettingsPanel {
	constructor() {
		this._project = null;
		this._selectedColorIndex = -1;
		this._selectedPolygonIndex = -1;
		this._pendingColorEditIndex = -1;
		this._busy = false;
		this._mutationPromise = null;
		this._polygonPreviewCache = new Map();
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
		this._project = nextProject;
		if ( !sameProject ) {
			this._selectedColorIndex = -1;
			this._selectedPolygonIndex = -1;
			this._pendingColorEditIndex = -1;
		}
		this._syncSelection();
		this._render();
	}

	refreshRuntimeState() {
		this._syncSelection();
		this._render();
	}

	updateLanguage() {
		this._ui.kicker.text(t('preferences.kicker'));
		this._ui.title.text(t('preferences.title'));
		this._ui.polygonTitle.text(t('preferences.polygons.title'));
		this._ui.colorTitle.text(t('preferences.colors.title'));
		this._ui.noteTitle.text(t('preferences.note.title'));
		this._ui.polygonList.attr({'role': 'listbox', 'aria-label': t('preferences.polygons.title')});
		this._ui.colorList.attr({'role': 'listbox', 'aria-label': t('preferences.colors.title')});
		this._ui.actions.attr({'role': 'group', 'aria-label': t('preferences.actions.label')});
		this._render();
	}

	_initUI() {
		this._ui = {};
		this._ui.element = $(
			'<section class="settings-section-panel preference-settings-panel">'
				+'<div class="preference-settings-grid">'
					+'<section class="settings-card preference-settings-library-card">'
						+'<div class="settings-card-kicker"></div>'
						+'<h2 class="settings-card-title"></h2>'
						+'<div class="project-settings-mode preference-settings-mode invisible" role="status" aria-live="polite"></div>'
						+'<div class="preference-settings-manager">'
							+'<div class="preference-settings-list-panel preference-settings-polygon-panel">'
								+'<div class="preference-settings-list-title"></div>'
								+'<div class="preference-settings-polygon-list"></div>'
								+'<div class="preference-settings-empty preference-settings-polygon-empty invisible" role="status"></div>'
							+'</div>'
							+'<div class="preference-settings-list-panel">'
								+'<div class="preference-settings-list-title"></div>'
								+'<div class="preference-settings-color-list"></div>'
								+'<div class="preference-settings-empty preference-settings-color-empty invisible" role="status"></div>'
							+'</div>'
							+'<div class="preference-settings-sidebar">'
								+'<div class="preference-settings-actions"></div>'
								+'<div class="preference-settings-note-card">'
									+'<div class="preference-settings-note-title"></div>'
									+'<div class="preference-settings-note"></div>'
								+'</div>'
							+'</div>'
						+'</div>'
						+'<div class="preference-settings-add-note"></div>'
						+'<input type="color" class="preference-settings-color-picker" tabindex="-1" aria-hidden="true" />'
					+'</section>'
				+'</div>'
			+'</section>'
		);

		this._ui.mode = this._ui.element.find('.preference-settings-mode');
		this._ui.kicker = this._ui.element.find('.settings-card-kicker');
		this._ui.title = this._ui.element.find('.settings-card-title');
		this._ui.polygonTitle = this._ui.element.find('.preference-settings-polygon-panel .preference-settings-list-title');
		this._ui.colorTitle = this._ui.element.find('.preference-settings-list-panel:not(.preference-settings-polygon-panel) .preference-settings-list-title');
		this._ui.noteTitle = this._ui.element.find('.preference-settings-note-title');
		this._ui.polygonList = this._ui.element.find('.preference-settings-polygon-list');
		this._ui.polygonEmpty = this._ui.element.find('.preference-settings-polygon-empty');
		this._ui.colorList = this._ui.element.find('.preference-settings-color-list');
		this._ui.colorEmpty = this._ui.element.find('.preference-settings-color-empty');
		this._ui.actions = this._ui.element.find('.preference-settings-actions');
		this._ui.note = this._ui.element.find('.preference-settings-note');
		this._ui.addNote = this._ui.element.find('.preference-settings-add-note');
		this._ui.colorPicker = this._ui.element.find('.preference-settings-color-picker');

		this._ui.colorPicker.on('change', () => {
			void this._commitPickedColor();
		});
	}

	_setBusy(busy) {
		this._busy = !!busy;
		this._ui.element.toggleClass('busy', this._busy);
		this._ui.element.attr('aria-busy', this._busy ? 'true' : 'false');
		this._render();
	}

	_trackMutation(operationFactory) {
		if ( this._mutationPromise ) return this._mutationPromise;
		let operation = Promise.resolve().then(operationFactory);
		let guardedOperation = operation.finally(() => {
			if ( this._mutationPromise === guardedOperation ) this._mutationPromise = null;
		});
		this._mutationPromise = guardedOperation;
		return guardedOperation;
	}

	async waitForPendingChanges() {
		if ( this._mutationPromise ) await this._mutationPromise;
		return true;
	}

	hasPendingChanges() { return !!this._mutationPromise; }

	_render() {
		this._syncSelection();
		this._renderMode();
		this._renderActions();
		this._renderPolygonList();
		this._renderColorList();
		this._renderNotes();
	}

	_renderMode() {
		let mode = '';
		if ( this._project ) {
			if ( this._busy ) mode = t('preferences.mode.updating');
			else if ( !this._canEdit() ) mode = t('preferences.mode.readOnly');
		}
		this._ui.mode.toggleClass('invisible', mode.length === 0);
		this._ui.mode.text(mode);
	}

	_renderActions() {
		let hasColorSelection = this._getSelectedColorIndex() >= 0;
		let hasPolygonSelection = this._getSelectedPolygonIndex() >= 0;
		this._ui.actions.empty();

		let editButton = $('<button type="button" class="btn btn-sm btn-light"><i class="fas fa-palette" aria-hidden="true"></i><span></span></button>');
		let removeButton = $('<button type="button" class="btn btn-sm btn-outline-light"><i class="fas fa-trash-alt" aria-hidden="true"></i><span></span></button>');
		editButton.find('span').text(t('preferences.actions.edit'));
		removeButton.find('span').text(t('preferences.actions.remove'));
		let editLabel = t('preferences.actions.editColor');
		let removeLabel = hasColorSelection
			? t('preferences.actions.removeColor')
			: (hasPolygonSelection ? t('preferences.actions.removePolygon') : t('preferences.actions.remove'));
		editButton.attr({'aria-label': editLabel, 'title': editLabel});
		removeButton.attr({'aria-label': removeLabel, 'title': removeLabel});

		editButton.prop('disabled', this._busy || !this._canEdit() || !hasColorSelection);
		removeButton.prop('disabled', this._busy || !this._canEdit() || (!hasColorSelection && !hasPolygonSelection));

		editButton.on('click', () => {
			this._openEditSelectedColor();
		});
		removeButton.on('click', () => {
			void this._removeSelectedLibraryItem();
		});

		this._ui.actions.append(editButton, removeButton);
	}

	_renderPolygonList() {
		let polygons = this._getProjectPolygons();
		let selectedIndex = this._getSelectedPolygonIndex(polygons);
		this._ui.polygonList.empty();

		for ( let [index, polygonModel] of polygons.entries() ) {
			let item = $('<div class="preference-settings-polygon-item" role="presentation"></div>');
			if ( index === selectedIndex ) item.addClass('active');

			let button = $('<button type="button" class="preference-settings-polygon-button btn btn-link"></button>');
			button.prop('disabled', this._busy);
			let polygonLabel = t('preferences.polygons.item', {index: index + 1});
			button.attr({
				'role': 'option',
				'aria-selected': index === selectedIndex ? 'true' : 'false',
				'tabindex': index === selectedIndex || (selectedIndex < 0 && index === 0) ? '0' : '-1',
				'title': polygonLabel,
				'aria-label': polygonLabel,
				'data-polygon-index': String(index)
			});
			button.on('click', () => {
				if ( this._busy ) return;
				this._selectPolygon(index);
				this._applySelectionState();
			});
			button.on('keydown', (event) => this._handleListKeydown(event, 'polygon', index, polygons.length));

			button.append(this._createPolygonPreviewElement(polygonModel));
			item.append(button);
			this._ui.polygonList.append(item);
		}

		let hasProject = !!this._project;
		let hasPolygons = polygons.length > 0;
		let emptyMessage = t('preferences.polygons.empty');
		if ( !hasProject ) emptyMessage = t('preferences.empty.noProject');
		else if ( this._busy ) emptyMessage = t('preferences.polygons.loading');
		this._ui.polygonEmpty.text(emptyMessage);
		this._ui.polygonList.toggleClass('invisible', !hasPolygons);
		this._ui.polygonEmpty.toggleClass('invisible', hasPolygons);
	}

	_renderColorList() {
		let colors = this._getProjectColors();
		let selectedIndex = this._getSelectedColorIndex(colors);
		this._ui.colorList.empty();

		for ( let [index, color] of colors.entries() ) {
			let item = $('<div class="preference-settings-item" role="presentation"></div>');
			if ( index === selectedIndex ) item.addClass('active');

			let button = $('<button type="button" class="preference-settings-item-button btn btn-link"></button>');
			button.prop('disabled', this._busy);
			button.attr({
				'role': 'option',
				'aria-selected': index === selectedIndex ? 'true' : 'false',
				'tabindex': index === selectedIndex || (selectedIndex < 0 && index === 0) ? '0' : '-1',
				'aria-label': this._getColorAriaLabel(color, index),
				'data-color-index': String(index)
			});
			button.on('click', () => {
				if ( this._busy ) return;
				this._selectColor(index);
				this._applySelectionState();
			});
			button.on('dblclick', () => {
				if ( this._busy ) return;
				this._selectColor(index);
				this._openEditSelectedColor();
			});
			button.on('keydown', (event) => this._handleListKeydown(event, 'color', index, colors.length));

			let swatch = $('<span class="preference-settings-color-swatch" aria-hidden="true"></span>');
			swatch.css('background-color', this._colorToCSS(color));
			let copy = $('<span class="preference-settings-item-copy"></span>');
			copy.append($('<span class="preference-settings-item-title"></span>').text(this._getColorLabel(index)));
			copy.append($('<span class="preference-settings-item-detail"></span>').text(this._getColorDetail(color)));

			button.append(swatch, copy);
			item.append(button);
			this._ui.colorList.append(item);
		}

		let hasProject = !!this._project;
		let hasColors = colors.length > 0;
		let emptyMessage = t('preferences.colors.empty');
		if ( !hasProject ) emptyMessage = t('preferences.empty.noProject');
		else if ( this._busy ) emptyMessage = t('preferences.colors.loading');
		this._ui.colorEmpty.text(emptyMessage);
		this._ui.colorList.toggleClass('invisible', !hasColors);
		this._ui.colorEmpty.toggleClass('invisible', hasColors);
	}

	_renderNotes() {
		if ( !this._project ) {
			this._ui.note.text('');
			this._ui.addNote.text('');
			return;
		}
		this._ui.note.text(t('preferences.note.existingLayers'));
		this._ui.addNote.text(t('preferences.note.addInLayerEditor'));
	}

	_getProjectColors() {
		let editor = this._getEditorRuntime();
		if ( this._project && editor && editor.manager && typeof editor.manager.getProjectColors === 'function' ) {
			let activeProject = (typeof editor.manager.getProject === 'function') ? editor.manager.getProject() : null;
			if ( activeProject && activeProject.id === this._project.id ) return editor.manager.getProjectColors() || [];
		}
		return this._parseProjectColorsPreference(this._project ? MetadataHelper.findPreferenceValue(this._project, 'colors') : '');
	}

	_getProjectPolygons() {
		let editor = this._getEditorRuntime();
		if ( this._project && editor && editor.manager && typeof editor.manager.getProjectPolygons === 'function' ) {
			let activeProject = (typeof editor.manager.getProject === 'function') ? editor.manager.getProject() : null;
			if ( activeProject && activeProject.id === this._project.id ) return editor.manager.getProjectPolygons() || [];
		}
		return this._parseProjectPolygonsPreference(this._project ? MetadataHelper.findPreferenceValue(this._project, 'polygons') : '');
	}

	_parseProjectColorsPreference(value) {
		let colors = [];
		if ( value == null || value.length === 0 ) return colors;
		for ( let chunk of value.split(':') ) {
			if ( !chunk ) continue;
			let parts = chunk.split(',');
			if ( parts.length < 3 ) return [];
			let red = parseInt(parts[0], 10);
			let green = parseInt(parts[1], 10);
			let blue = parseInt(parts[2], 10);
			if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return [];
			colors.push({red: red, green: green, blue: blue});
		}
		return colors;
	}

	_parseProjectPolygonsPreference(value) {
		let polygons = [];
		if ( value == null || value.length === 0 ) return polygons;
		for ( let chunk of value.split(':') ) {
			if ( !chunk ) continue;
			let normalized = this._normalizeProjectPolygonModel(chunk);
			if ( !normalized ) return [];
			if ( !polygons.includes(normalized) ) polygons.push(normalized);
		}
		return polygons;
	}

	_normalizeProjectPolygonModel(polygonModel) {
		if ( typeof polygonModel !== 'string' ) return null;
		let normalized = polygonModel.trim();
		if ( normalized.length === 0 ) return null;
		if ( normalized.length === 1 ) return 'U';
		return 'U'+normalized.substring(1);
	}

	_syncSelection(colors = this._getProjectColors(), polygons = this._getProjectPolygons()) {
		if ( !Array.isArray(colors) || colors.length === 0 ) {
			this._selectedColorIndex = -1;
			this._pendingColorEditIndex = -1;
		} else {
			if ( !Number.isInteger(this._selectedColorIndex) || this._selectedColorIndex < 0 || this._selectedColorIndex >= colors.length ) this._selectedColorIndex = -1;
			if ( !Number.isInteger(this._pendingColorEditIndex) || this._pendingColorEditIndex < 0 || this._pendingColorEditIndex >= colors.length ) this._pendingColorEditIndex = -1;
		}
		if ( !Array.isArray(polygons) || polygons.length === 0 ) {
			this._selectedPolygonIndex = -1;
		} else {
			if ( !Number.isInteger(this._selectedPolygonIndex) || this._selectedPolygonIndex < 0 || this._selectedPolygonIndex >= polygons.length ) this._selectedPolygonIndex = -1;
		}
		if ( this._selectedColorIndex >= 0 && this._selectedPolygonIndex >= 0 ) this._selectedPolygonIndex = -1;
	}

	_getSelectedColorIndex(colors = this._getProjectColors()) {
		this._syncSelection(colors, this._getProjectPolygons());
		return this._selectedColorIndex;
	}

	_getSelectedPolygonIndex(polygons = this._getProjectPolygons()) {
		this._syncSelection(this._getProjectColors(), polygons);
		return this._selectedPolygonIndex;
	}

	_getSelectedColor(colors = this._getProjectColors()) {
		let selectedIndex = this._getSelectedColorIndex(colors);
		return selectedIndex >= 0 ? colors[selectedIndex] : null;
	}

	_selectColor(index) {
		this._selectedColorIndex = index;
		this._selectedPolygonIndex = -1;
	}

	_selectPolygon(index) {
		this._selectedPolygonIndex = index;
		this._selectedColorIndex = -1;
		this._pendingColorEditIndex = -1;
	}

	_applySelectionState(focusType = null) {
		this._syncSelection();
		let updateOptions = (list, itemSelector, buttonSelector, selectedIndex) => {
			list.find(itemSelector).each((index, itemElement) => {
				let selected = index === selectedIndex;
				let button = $(itemElement).find(buttonSelector);
				$(itemElement).toggleClass('active', selected);
				button.attr({
					'aria-selected': selected ? 'true' : 'false',
					'tabindex': selected || (selectedIndex < 0 && index === 0) ? '0' : '-1'
				});
			});
		};

		updateOptions(
			this._ui.polygonList,
			'.preference-settings-polygon-item',
			'.preference-settings-polygon-button',
			this._selectedPolygonIndex
		);
		updateOptions(
			this._ui.colorList,
			'.preference-settings-item',
			'.preference-settings-item-button',
			this._selectedColorIndex
		);
		this._renderActions();

		if ( focusType === 'polygon' && this._selectedPolygonIndex >= 0 ) {
			this._ui.polygonList.find('[data-polygon-index="'+String(this._selectedPolygonIndex)+'"]').trigger('focus');
		}
		if ( focusType === 'color' && this._selectedColorIndex >= 0 ) {
			this._ui.colorList.find('[data-color-index="'+String(this._selectedColorIndex)+'"]').trigger('focus');
		}
	}

	_handleListKeydown(event, type, index, itemCount) {
		if ( this._busy || itemCount < 1 ) return;
		let nextIndex = null;
		if ( event.key === 'ArrowLeft' || event.key === 'ArrowUp' ) nextIndex = Math.max(0, index - 1);
		else if ( event.key === 'ArrowRight' || event.key === 'ArrowDown' ) nextIndex = Math.min(itemCount - 1, index + 1);
		else if ( event.key === 'Home' ) nextIndex = 0;
		else if ( event.key === 'End' ) nextIndex = itemCount - 1;
		if ( nextIndex == null ) return;

		event.preventDefault();
		if ( type === 'polygon' ) this._selectPolygon(nextIndex);
		else this._selectColor(nextIndex);
		this._applySelectionState(type);
	}

	_getColorLabel(index) {
		return t('preferences.colors.itemFallback', {index: index + 1});
	}

	_getColorDetail(color) {
		let normalized = this._normalizeColor(color);
		if ( !normalized ) return '';
		return t('preferences.colors.rgb', {
			red: normalized.red,
			green: normalized.green,
			blue: normalized.blue
		});
	}

	_getColorAriaLabel(color, index) {
		let normalized = this._normalizeColor(color);
		if ( !normalized ) return t('preferences.colors.itemFallback', {index: index + 1});
		return t('preferences.colors.item', {
			index: index + 1,
			red: normalized.red,
			green: normalized.green,
			blue: normalized.blue
		});
	}

	_getLegacyPolygonModelType(type, fallback = 'U') {
		if ( typeof type === 'string' && type.length > 0 ) {
			let normalized = type.charAt(0).toUpperCase();
			if ( normalized === 'R' || normalized === 'C' || normalized === 'A' || normalized === 'U' ) return normalized;
		}
		return fallback;
	}

	_normalizeRelativeCoordinate(value) {
		if ( !Number.isFinite(value) ) return 0;
		if ( Math.abs(value) < 1e-12 ) return 0;
		if ( Math.abs(value - 1) < 1e-12 ) return 1;
		return value;
	}

	_stringifyRelativeCoordinate(value) {
		let normalized = this._normalizeRelativeCoordinate(value);
		return String(Object.is(normalized, -0) ? 0 : normalized);
	}

	_serializeRelativeCoordinates(xRel, yRel) {
		return this._stringifyRelativeCoordinate(xRel)+'#'+this._stringifyRelativeCoordinate(yRel);
	}

	_normalizePolygonPreviewModel(model, forceType = null) {
		let type = this._getLegacyPolygonModelType(forceType, 'U');
		if ( typeof model !== 'string' || model.length === 0 ) return type+';0.0#0.0';
		let polygons = [];
		for ( let polygonChunk of model.split('|') ) {
			if ( !polygonChunk ) continue;
			let chunks = polygonChunk.split(';');
			type = this._getLegacyPolygonModelType(forceType || chunks.shift(), 'U');
			let vertices = [];
			for ( let chunk of chunks ) {
				if ( !chunk ) continue;
				let coords = chunk.split('#');
				if ( coords.length < 2 ) continue;
				let xRel = parseFloat(coords[0]);
				let yRel = parseFloat(coords[1]);
				if ( Number.isNaN(xRel) || Number.isNaN(yRel) ) continue;
				vertices.push(this._serializeRelativeCoordinates(xRel, yRel));
			}
			if ( vertices.length === 0 ) vertices.push('0.0#0.0');
			polygons.push(type+';'+vertices.join(';'));
		}
		if ( polygons.length === 0 ) polygons.push(type+';0.0#0.0');
		return polygons.join('|');
	}

	_parsePolygonPreviewShapes(model, size = 48) {
		let shapes = [];
		let normalizedModel = this._normalizePolygonPreviewModel(model, 'U');
		for ( let polygonChunk of normalizedModel.split('|') ) {
			if ( !polygonChunk ) continue;
			let chunks = polygonChunk.split(';');
			chunks.shift();
			let points = [];
			for ( let chunk of chunks ) {
				if ( !chunk ) continue;
				let coords = chunk.split('#');
				if ( coords.length < 2 ) continue;
				let xRel = parseFloat(coords[0]);
				let yRel = parseFloat(coords[1]);
				if ( Number.isNaN(xRel) || Number.isNaN(yRel) ) continue;
				points.push({x: xRel * size, y: yRel * size});
			}
			if ( points.length === 1 && points[0].x === 0 && points[0].y === 0 ) continue;
			if ( points.length >= 2 ) shapes.push(points);
		}
		return shapes;
	}

	_buildPolygonPreviewMarkup(model) {
		let normalizedModel = this._normalizePolygonPreviewModel(model, 'U');
		if ( this._polygonPreviewCache.has(normalizedModel) ) return this._polygonPreviewCache.get(normalizedModel);

		let previewSize = 48;
		let padding = 5;
		let shapes = this._parsePolygonPreviewShapes(normalizedModel, previewSize);
		let markup = '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="47" height="47" rx="2" fill="#ffffff" stroke="#bfc4cb" /></svg>';

		if ( shapes.length > 0 ) {
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for ( let points of shapes ) {
				for ( let point of points ) {
					minX = Math.min(minX, point.x);
					minY = Math.min(minY, point.y);
					maxX = Math.max(maxX, point.x);
					maxY = Math.max(maxY, point.y);
				}
			}

			if ( Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY) ) {
				let shapeWidth = Math.max(1, maxX - minX);
				let shapeHeight = Math.max(1, maxY - minY);
				let scale = Math.min((previewSize - (padding * 2)) / shapeWidth, (previewSize - (padding * 2)) / shapeHeight);
				if ( !Number.isFinite(scale) || scale <= 0 ) scale = 1;
				let offsetX = ((previewSize - (shapeWidth * scale)) / 2) - (minX * scale);
				let offsetY = ((previewSize - (shapeHeight * scale)) / 2) - (minY * scale);
				let polygonMarkup = shapes.map((points) => {
					let pointsAttr = points.map((point) => {
						let x = (point.x * scale) + offsetX;
						let y = (point.y * scale) + offsetY;
						return x.toFixed(2)+','+y.toFixed(2);
					}).join(' ');
					let tagName = points.length >= 3 ? 'polygon' : 'polyline';
					let fill = points.length >= 3 ? '#90959c' : 'none';
					return '<'+tagName+' points="'+pointsAttr+'" fill="'+fill+'" fill-rule="evenodd" stroke="#5f666d" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />';
				}).join('');
				markup = '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="47" height="47" rx="2" fill="#ffffff" stroke="#bfc4cb" />'+polygonMarkup+'</svg>';
			}
		}

		this._polygonPreviewCache.set(normalizedModel, markup);
		return markup;
	}

	_createPolygonPreviewElement(model) {
		let preview = $('<span class="preference-settings-polygon-preview" aria-hidden="true"></span>');
		preview.html(this._buildPolygonPreviewMarkup(model));
		return preview;
	}

	_normalizeColor(color) {
		if ( color == null ) return null;
		if ( Array.isArray(color) && color.length >= 3 ) {
			let red = parseInt(color[0], 10);
			let green = parseInt(color[1], 10);
			let blue = parseInt(color[2], 10);
			if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return null;
			return {red: red, green: green, blue: blue};
		}
		if ( typeof color === 'object' ) {
			if ( 'red' in color && 'green' in color && 'blue' in color ) {
				let red = parseInt(color.red, 10);
				let green = parseInt(color.green, 10);
				let blue = parseInt(color.blue, 10);
				if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return null;
				return {red: red, green: green, blue: blue};
			}
			if ( 'r' in color && 'g' in color && 'b' in color ) {
				let red = parseInt(color.r, 10);
				let green = parseInt(color.g, 10);
				let blue = parseInt(color.b, 10);
				if ( Number.isNaN(red) || Number.isNaN(green) || Number.isNaN(blue) ) return null;
				return {red: red, green: green, blue: blue};
			}
		}
		return null;
	}

	_colorToCSS(color) {
		let normalized = this._normalizeColor(color);
		if ( !normalized ) return 'rgb(204, 204, 204)';
		return 'rgb('+normalized.red+', '+normalized.green+', '+normalized.blue+')';
	}

	_rgbToHex(color) {
		let normalized = this._normalizeColor(color);
		if ( !normalized ) return '#cccccc';
		let toHex = (value) => Math.max(0, Math.min(255, value)).toString(16).padStart(2, '0');
		return '#'+toHex(normalized.red)+toHex(normalized.green)+toHex(normalized.blue);
	}

	_hexToRGB(value) {
		if ( typeof value !== 'string' ) return null;
		let hex = value.trim();
		if ( !/^#[0-9a-fA-F]{6}$/.test(hex) ) return null;
		return {
			red: parseInt(hex.substring(1, 3), 16),
			green: parseInt(hex.substring(3, 5), 16),
			blue: parseInt(hex.substring(5, 7), 16)
		};
	}

	_openEditSelectedColor() {
		let color = this._getSelectedColor();
		if ( !color || this._busy || !this._canEdit() ) return;
		this._pendingColorEditIndex = this._selectedColorIndex;
		this._ui.colorPicker.val(this._rgbToHex(color));
		let picker = this._ui.colorPicker.get(0);
		if ( picker ) picker.click();
	}

	_commitPickedColor() {
		return this._trackMutation(() => this._performCommitPickedColor());
	}

	async _performCommitPickedColor() {
		let editor = this._getEditorRuntime();
		let colorValue = this._ui.colorPicker.val();
		let index = this._pendingColorEditIndex;
		this._pendingColorEditIndex = -1;

		if ( this._busy || !this._project || !this._canEdit() || index < 0 ) return false;
		if ( !editor || !editor.gui || !editor.manager || typeof editor.manager.updateProjectColorAt !== 'function' ) return false;

		let nextColor = this._hexToRGB(colorValue);
		if ( !nextColor ) return false;

		this._setBusy(true);
		try {
			let changed = await editor.manager.updateProjectColorAt(index, nextColor);
			if ( changed ) {
				this._selectedColorIndex = index;
				editor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, this);
			}
			return changed === true;
		} catch (error) {
			editor.gui.reportError(error, this._project, this);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	async _removeSelectedLibraryItem() {
		if ( this._getSelectedColorIndex() >= 0 ) return this._removeSelectedColor();
		if ( this._getSelectedPolygonIndex() >= 0 ) return this._removeSelectedPolygon();
		return false;
	}

	async _confirmRemove() {
		let editor = this._getEditorRuntime();
		if ( !editor || !editor.gui ) return false;
		return editor.gui.displayUserYesNoDialog(
			t('preferences.confirm.removeTitle'),
			t('preferences.confirm.removeQuestion')+'<br><br>'+t('preferences.confirm.irreversible')
		);
	}

	_removeSelectedColor() {
		return this._trackMutation(() => this._performRemoveSelectedColor());
	}

	async _performRemoveSelectedColor() {
		let editor = this._getEditorRuntime();
		let index = this._getSelectedColorIndex();

		if ( this._busy || !this._project || !this._canEdit() || index < 0 ) return false;
		if ( !editor || !editor.gui || !editor.manager || typeof editor.manager.removeProjectColorAt !== 'function' ) return false;

		let proceed = await this._confirmRemove();
		if ( !proceed ) return false;

		this._setBusy(true);
		try {
			let changed = await editor.manager.removeProjectColorAt(index);
			if ( changed ) {
				let remainingColors = this._getProjectColors();
				this._selectedColorIndex = remainingColors.length > 0 ? Math.min(index, remainingColors.length - 1) : -1;
				editor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, this);
			}
			return changed === true;
		} catch (error) {
			editor.gui.reportError(error, this._project, this);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	_removeSelectedPolygon() {
		return this._trackMutation(() => this._performRemoveSelectedPolygon());
	}

	async _performRemoveSelectedPolygon() {
		let editor = this._getEditorRuntime();
		let index = this._getSelectedPolygonIndex();

		if ( this._busy || !this._project || !this._canEdit() || index < 0 ) return false;
		if ( !editor || !editor.gui || !editor.manager || typeof editor.manager.removeProjectPolygonAt !== 'function' ) return false;

		let proceed = await this._confirmRemove();
		if ( !proceed ) return false;

		this._setBusy(true);
		try {
			let changed = await editor.manager.removeProjectPolygonAt(index);
			if ( changed ) {
				let remainingPolygons = this._getProjectPolygons();
				this._selectedPolygonIndex = remainingPolygons.length > 0 ? Math.min(index, remainingPolygons.length - 1) : -1;
				editor.gui.sendMessage(YLMessageTypes.PREFERENCE_MODIFIED, null, this);
			}
			return changed === true;
		} catch (error) {
			editor.gui.reportError(error, this._project, this);
			return false;
		} finally {
			this._setBusy(false);
		}
	}

	_canEdit() {
		let editor = this._getEditorRuntime();
		return !!(editor && editor.manager && typeof editor.manager.canEditProject === 'function' && editor.manager.canEditProject());
	}
}
