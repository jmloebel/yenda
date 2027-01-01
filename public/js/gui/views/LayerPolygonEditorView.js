import GUIView from './GUIView.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import UIButton from '../UIButton.js';
import YLContextMenu from '../YLContextMenu.js';
import LayerSmartSelectionTool from '../LayerSmartSelectionTool.js';
import {t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class LayerPolygonEditorView extends GUIView {

	/**
	 * Polygon Types - matching the old Java HiPolygonTypes enum
	 */
	static POLYGON_TYPES = {
		HI_FREEDESIGN: 'FREEDESIGN',
		HI_RECTANGLE: 'RECTANGLE',
		HI_CIRCLE: 'CIRCLE',
		HI_ARROW: 'ARROW',
		HI_FREEHAND: 'FREEHAND',
		HI_USERDESIGN: 'USERDESIGN'
	};
	static ADD_ACTION_COMMANDS = {
		ADD_FREEFORM: 'add_freeform',
		ADD_FREE: 'add_free',
		ADD_SMART: 'add_smart',
		ADD_RECTANGLE: 'add_rectangle',
		ADD_CIRCLE: 'add_circle',
		ADD_ARROW: 'add_arrow'
	};

	static _polygonClipboard = null;
	static _instanceCounter = 0;
	
	constructor (layers, projectPolygons, width, height, defaultLanguage = 'de') {
		super('Bereiche annotieren', '#91B9FA');
		
		this._layers = layers;
		this._defaultLanguage = String(defaultLanguage && (defaultLanguage.languageId || defaultLanguage.id || defaultLanguage) || 'de');
		this._ui.dispLayers = new WeakMap();
		this._projectPolygons = projectPolygons || [];
		this._polygonPreviewCache = new Map();
		this._layerPolygonDirty = new WeakMap();
		for (let layer of this._layers) {
			this._layerPolygonDirty.set(layer, false);
		}

		this._scale = 1.0;
		this._minimumScale = 0.25;
		this._width = width;
		this._height = height;
		this._needsPreview = true;
		this._imageError = false;

		// Polygon editor state
		this._polygonEditorViewCommand = ''; // Current drawing mode
		this._posX = 0; // Last mouse X position
		this._posY = 0; // Last mouse Y position
		this._isolationMode = false; // Isolation mode flag
		this._activePolygonLayer = null; // Currently edited Leaflet polygon
		this._activePolygon = null;
		this._selectedPolygon = null;
		this._drawnLayers = []; // Temporary drawn layers in edit mode
		this._placeFirstAnchorMode = false;
		this._pendingNewPolygonLayer = null;
		this._pendingNewPolygonType = null;
		this._freehandDrawing = null;
		this._drawingPolygon = null;
		this._syncingZoomSlider = false;
		this._hasFocus = false;
		this._cursorMode = null;
		this._cursorOverride = null;
		this._hoverPolygon = null;
		this._smartSelectionTool = this._createSmartSelectionTool();
		this._smartPreviewDelay = 280;
		this._smartPreviewTimer = null;
		this._smartPreviewRevision = 0;
		this._smartPreviewPendingLatLng = null;
		this._smartPreviewRequestLatLng = null;
		this._smartPreviewLatLngs = null;
		this._smartPreviewSeedLatLng = null;
		this._smartPreviewGeneratorProfile = null;
		this._smartPreviewPromise = null;
		this._smartReview = null;
		this._assistanceAdoption = null;
		this._smartReviewError = null;
		this._eventNamespace = '.layerpolygoneditor' + (++LayerPolygonEditorView._instanceCounter);
		this._resizeObserver = null;
		this._lastViewerLatLng = null;
		this._rotationDragging = false;
		this._rotationDragLast = null;
		this._scaleDragging = false;
		this._scaleDragLast = null;

		// UI Buttons
		this._ui.buttons = {};
		
		this.initComponents();
		this.updateLanguage();
		
		this._generateLayerUI();
		this._attachEventListeners();

		this.setDisplayPanel(this._ui.panel);
		this.updateUI();
	}

	_canEdit(silent = true) {
		return this.emitIntent('layer-polygon:can-edit', {
			silent: silent,
			layer: this._userSelectedLayer,
			activeLayer: this.getActiveLayer(),
			polygon: this._selectedPolygon || this._activePolygon
		}) === true;
	}

	setDefaultLanguage(language) {
		this._defaultLanguage = String(language && (language.languageId || language.id || language) || 'de');
		if ( this._ui && this._ui.contextMenu ) this._updateContextMenuState();
	}

	_getCommandForAddAction(action) {
		if (!action) return null;
		return LayerPolygonEditorView.ADD_ACTION_COMMANDS[action] || null;
	}

	_hasLayerContext() {
		return !!this._userSelectedLayer || !!this.getActiveLayer() || (Array.isArray(this._layers) && this._layers.length > 0);
	}

	_createSmartSelectionTool() {
		return new LayerSmartSelectionTool({
			getImageWidth: () => this._width,
			getImageHeight: () => this._height,
			getImageElement: () => (this._ui && this._ui.image) ? (this._ui.image.getElement ? this._ui.image.getElement() : (this._ui.image._image || null)) : null,
			latLngToImagePoint: (latlng) => this._latLngToImagePoint(latlng),
			imagePointToLatLng: (point) => this._imagePointToLatLng(point)
		});
	}

	_isSmartSelectionBusy() {
		return !!this._smartSelectionTool && this._smartSelectionTool.isBusy();
	}

	_cloneLatLngs(latlngs = []) {
		return Array.isArray(latlngs) ? latlngs.map((latlng) => L.latLng(latlng.lat, latlng.lng)) : [];
	}

	_isSameSmartPreviewSeed(leftLatLng, rightLatLng, tolerance = 5) {
		if (!leftLatLng || !rightLatLng) return false;
		let left = this._latLngToImagePoint(leftLatLng);
		let right = this._latLngToImagePoint(rightLatLng);
		let dx = left.x - right.x;
		let dy = left.y - right.y;
		return ((dx * dx) + (dy * dy)) <= (tolerance * tolerance);
	}

	_getSmartPreviewDisplayLayer() {
		return this._userSelectedLayer || this.getActiveLayer() || null;
	}

	_getSmartPreviewStyle() {
		let displayLayer = this._getSmartPreviewDisplayLayer();
		let color = displayLayer
			? 'rgb(' + displayLayer.red + ',' + displayLayer.green + ',' + displayLayer.blue + ')'
			: '#4169AA';
		return {
			color: color,
			fillColor: color,
			weight: 2,
			opacity: 0.95,
			fillOpacity: 0.2,
			dashArray: '4 4',
			interactive: false,
			className: 'yl-smart-selection-preview',
			pane: 'yl-smart-preview-pane'
		};
	}

	_isSmartPreviewEnabled() {
		return this._polygonEditorViewCommand === 'add_smart'
			&& this._hasLayerContext()
			&& this._canEdit(true)
			&& !!this._ui
			&& !!this._ui.viewer
			&& !this._freehandDrawing
			&& !this._drawingPolygon;
	}

	_clearSmartPreviewTimer() {
		if (this._smartPreviewTimer) {
			window.clearTimeout(this._smartPreviewTimer);
			this._smartPreviewTimer = null;
		}
	}

	_removeSmartPreviewOverlay() {
		if (!this._ui || !this._ui.smartPreviewLayer || !this._ui.smartPreviewPolygon) return;
		this._ui.smartPreviewLayer.removeLayer(this._ui.smartPreviewPolygon);
		this._ui.smartPreviewPolygon = null;
	}

	_removeSmartReviewOverlay() {
		if (!this._ui || !this._ui.smartReviewLayer) return;
		for (let key of ['smartReviewHalo', 'smartReviewPolygon']) {
			if (this._ui[key]) this._ui.smartReviewLayer.removeLayer(this._ui[key]);
			this._ui[key] = null;
		}
	}

	_getSmartReviewStyle(layer, halo = false) {
		let channel = (value) => Math.max(0, Math.min(255, Number.isFinite(Number(value)) ? Number(value) : 65));
		let red = channel(layer?.red);
		let green = channel(layer?.green);
		let blue = channel(layer?.blue);
		let luminance = ((0.2126 * red) + (0.7152 * green) + (0.0722 * blue)) / 255;
		if (halo) return {
			color: luminance > 0.58 ? '#172033' : '#ffffff',
			weight: 7,
			opacity: 0.92,
			fill: false,
			dashArray: '10 7',
			interactive: false,
			className: 'yl-smart-selection-review-halo',
			pane: 'yl-smart-review-pane'
		};
		let color = `rgb(${red},${green},${blue})`;
		return {
			color,
			fillColor: color,
			weight: 3,
			opacity: 1,
			fillOpacity: 0.3,
			dashArray: '10 7',
			interactive: false,
			className: 'yl-smart-selection-review-outline',
			pane: 'yl-smart-review-pane'
		};
	}

	_renderSmartReviewOverlay() {
		let review = this._smartReview;
		if (!review || !Array.isArray(review.latlngs) || review.latlngs.length < 3 || !this._ui?.smartReviewLayer) {
			this._removeSmartReviewOverlay();
			return;
		}
		let definitions = [
			['smartReviewHalo', this._getSmartReviewStyle(review.layer, true)],
			['smartReviewPolygon', this._getSmartReviewStyle(review.layer, false)]
		];
		for (let [key, style] of definitions) {
			if (!this._ui[key]) {
				this._ui[key] = L.polygon(review.latlngs, style);
				this._ui.smartReviewLayer.addLayer(this._ui[key]);
			} else {
				this._ui[key].setStyle(style);
				this._ui[key].setLatLngs(review.latlngs);
				if (!this._ui.smartReviewLayer.hasLayer(this._ui[key])) this._ui.smartReviewLayer.addLayer(this._ui[key]);
			}
			if (this._ui[key].bringToFront) this._ui[key].bringToFront();
		}
	}

	_clearSmartPreview({preserveResult = false} = {}) {
		this._smartPreviewRevision++;
		this._clearSmartPreviewTimer();
		this._smartPreviewPendingLatLng = null;
		this._smartPreviewRequestLatLng = null;
		this._removeSmartPreviewOverlay();
		if (!preserveResult) {
			this._smartPreviewLatLngs = null;
			this._smartPreviewSeedLatLng = null;
			this._smartPreviewGeneratorProfile = null;
		}
	}

	_renderSmartPreviewOverlay(latlngs) {
		if (!this._ui || !this._ui.smartPreviewLayer || !Array.isArray(latlngs) || latlngs.length < 3) {
			this._removeSmartPreviewOverlay();
			return;
		}
		let style = this._getSmartPreviewStyle();
		if (!this._ui.smartPreviewPolygon) {
			this._ui.smartPreviewPolygon = L.polygon(latlngs, style);
			this._ui.smartPreviewLayer.addLayer(this._ui.smartPreviewPolygon);
		} else {
			this._ui.smartPreviewPolygon.setStyle(style);
			this._ui.smartPreviewPolygon.setLatLngs(latlngs);
			if (!this._ui.smartPreviewLayer.hasLayer(this._ui.smartPreviewPolygon))
				this._ui.smartPreviewLayer.addLayer(this._ui.smartPreviewPolygon);
		}
		if (this._ui.smartPreviewPolygon.bringToFront) this._ui.smartPreviewPolygon.bringToFront();
	}

	_scheduleSmartPreview(latlng, delay = this._smartPreviewDelay) {
		if (!latlng || !this._isSmartPreviewEnabled()) {
			this._clearSmartPreview();
			return;
		}
		let clampedLatLng = this._clampLatLngToImageBounds(latlng);
		this._smartPreviewPendingLatLng = clampedLatLng;
		if (this._smartPreviewLatLngs && this._isSameSmartPreviewSeed(clampedLatLng, this._smartPreviewSeedLatLng)) {
			this._renderSmartPreviewOverlay(this._smartPreviewLatLngs);
			return;
		}
		this._clearSmartPreviewTimer();
		this._smartPreviewTimer = window.setTimeout(() => {
			this._smartPreviewTimer = null;
			void this._runSmartPreview();
		}, delay);
	}

	async _runSmartPreview() {
		if (!this._isSmartPreviewEnabled()) {
			this._clearSmartPreview();
			return;
		}
		if (!this._smartPreviewPendingLatLng) return;
		if (this._smartPreviewPromise) return;
		if (!this._smartSelectionTool || this._smartSelectionTool.isBusy()) return;

		let revision = this._smartPreviewRevision;
		let requestLatLng = this._smartPreviewPendingLatLng;
		this._smartPreviewRequestLatLng = requestLatLng;
		let promise = this._smartSelectionTool.inferPolygonSuggestion(requestLatLng);
		this._smartPreviewPromise = promise;
		let suggestion = null;
		try {
			suggestion = await promise;
		} catch (error) {
			suggestion = null;
		} finally {
			if (this._smartPreviewPromise === promise) this._smartPreviewPromise = null;
		}

		if (revision !== this._smartPreviewRevision) return;
		if (!this._isSmartPreviewEnabled()) return;
		if (this._smartPreviewPendingLatLng && !this._isSameSmartPreviewSeed(this._smartPreviewPendingLatLng, requestLatLng)) {
			this._scheduleSmartPreview(this._smartPreviewPendingLatLng, 80);
			return;
		}

		this._smartPreviewRequestLatLng = null;
		let latlngs = suggestion && Array.isArray(suggestion.latlngs) ? suggestion.latlngs : null;
		if (latlngs && latlngs.length >= 3) latlngs = this._simplifyFreehandLatLngs(latlngs);
		if (!latlngs || latlngs.length < 3) {
			this._smartPreviewSeedLatLng = requestLatLng;
			this._smartPreviewLatLngs = null;
			this._smartPreviewGeneratorProfile = null;
			this._removeSmartPreviewOverlay();
			return;
		}

		this._smartPreviewSeedLatLng = requestLatLng;
		this._smartPreviewLatLngs = this._cloneLatLngs(latlngs);
		this._smartPreviewGeneratorProfile = suggestion.generatorProfile;
		this._renderSmartPreviewOverlay(this._smartPreviewLatLngs);
	}

	async _resolveSmartSelectionLatLngs(latlng) {
		if (!latlng || !this._smartSelectionTool) return null;
		let clampedLatLng = this._clampLatLngToImageBounds(latlng);
		this._clearSmartPreviewTimer();

		if (this._smartPreviewLatLngs && this._isSameSmartPreviewSeed(clampedLatLng, this._smartPreviewSeedLatLng))
			return {latlngs: this._cloneLatLngs(this._smartPreviewLatLngs), generatorProfile: this._smartPreviewGeneratorProfile || 'yenda-color-region-v1'};

		if (this._smartPreviewPromise && this._smartPreviewRequestLatLng && this._isSameSmartPreviewSeed(clampedLatLng, this._smartPreviewRequestLatLng)) {
			let preview = await Promise.resolve(this._smartPreviewPromise).catch(() => null);
			let previewLatLngs = preview && Array.isArray(preview.latlngs) ? preview.latlngs : null;
			if (previewLatLngs && previewLatLngs.length >= 3) {
				previewLatLngs = this._simplifyFreehandLatLngs(previewLatLngs);
				this._smartPreviewSeedLatLng = clampedLatLng;
				this._smartPreviewLatLngs = this._cloneLatLngs(previewLatLngs);
				this._smartPreviewGeneratorProfile = preview.generatorProfile;
				this._renderSmartPreviewOverlay(this._smartPreviewLatLngs);
				return {latlngs: this._cloneLatLngs(this._smartPreviewLatLngs), generatorProfile: this._smartPreviewGeneratorProfile};
			}
		}

		if (this._smartSelectionTool.isBusy() && this._smartPreviewPromise) {
			await Promise.resolve(this._smartPreviewPromise).catch(() => null);
			if (this._smartPreviewLatLngs && this._isSameSmartPreviewSeed(clampedLatLng, this._smartPreviewSeedLatLng))
				return {latlngs: this._cloneLatLngs(this._smartPreviewLatLngs), generatorProfile: this._smartPreviewGeneratorProfile || 'yenda-color-region-v1'};
		}

		let suggestion = await this._smartSelectionTool.inferPolygonSuggestion(clampedLatLng);
		let latlngs = suggestion && Array.isArray(suggestion.latlngs) ? suggestion.latlngs : null;
		if (latlngs && latlngs.length >= 3) latlngs = this._simplifyFreehandLatLngs(latlngs);
		if (!latlngs || latlngs.length < 3) return null;
		this._smartPreviewSeedLatLng = clampedLatLng;
		this._smartPreviewLatLngs = this._cloneLatLngs(latlngs);
		this._smartPreviewGeneratorProfile = suggestion.generatorProfile;
		this._renderSmartPreviewOverlay(this._smartPreviewLatLngs);
		return {latlngs: this._cloneLatLngs(this._smartPreviewLatLngs), generatorProfile: this._smartPreviewGeneratorProfile};
	}

	_clearPendingDrawingCommand(stopDrawing = true) {
		this._clearSmartPreview();
		this._polygonEditorViewCommand = '';
		this.setPlaceFirstAnchorMode(false);
		if (stopDrawing && this._ui.viewer && this._ui.viewer.editTools && this._ui.viewer.editTools.drawing())
			this._ui.viewer.editTools.stopDrawing();
		this.updateToolbarButtons();
	}

	_notifyPendingChangesUpdated(layer = this._userSelectedLayer) {
		this.emitIntent('layer-polygon:pending-changes-updated', {layer});
	}

	_activateAddAction(action) {
		let command = this._getCommandForAddAction(action);
		if (!command) return false;
		if (command !== 'add_smart') this._clearSmartPreview();
		this._polygonEditorViewCommand = command;
		this.setPlaceFirstAnchorMode(true);
		if (this._ui.viewer && this._ui.viewer.editTools && this._ui.viewer.editTools.drawing())
			this._ui.viewer.editTools.stopDrawing();
		this.updateToolbarButtons();
		if (command === 'add_smart' && this._lastViewerLatLng) this._scheduleSmartPreview(this._lastViewerLatLng, 120);
		return true;
	}

	_toggleToolbarAddAction(action) {
		let command = this._getCommandForAddAction(action);
		if (!command) return false;
		if (this._polygonEditorViewCommand === command) {
			this._clearPendingDrawingCommand();
			return true;
		}
		if (!this._hasLayerContext()) return false;
		return this._activateAddAction(action);
	}

	async _ensureDrawingLayer() {
		if (this._userSelectedLayer) return this._userSelectedLayer;
		if (!this._hasLayerContext()) return this.getActiveLayer() || null;
		if (!this._canEdit(false)) return null;
		let layer = await Promise.resolve(this.emitIntent('layer-polygon:ensure-drawing-layer', {
			command: this._polygonEditorViewCommand,
			latlng: this._popupLatLng || null
		}));
		return layer || this._userSelectedLayer || this.getActiveLayer() || null;
	}
	
	_convertPoints(pointstring, width, height) {
		var converted = [];
		var polchunks = pointstring.split('|');
		polchunks.forEach(function(polchunk){
			var chunks = polchunk.split(';');
			var type = chunks.shift();
			var item = [];
			chunks.forEach(function(chunk) {
				var points = chunk.split('#');
				item.push([
					height-(points[1]*height), 
					points[0]*width
				]);
			});
			converted.push(item);
		});
		return converted;
	}

	_getLegacyPolygonModelType(type, fallback = 'F') {
		if (typeof type === 'string' && type.length > 0) {
			let normalized = type.charAt(0).toUpperCase();
			if (normalized === 'R' || normalized === 'C' || normalized === 'A' || normalized === 'U') return normalized;
		}
		return fallback;
	}

	_normalizeRelativeCoordinate(value) {
		if (!Number.isFinite(value)) return 0;
		if (Math.abs(value) < 1e-12) return 0;
		if (Math.abs(value - 1) < 1e-12) return 1;
		return value;
	}

	_stringifyRelativeCoordinate(value) {
		let normalized = this._normalizeRelativeCoordinate(value);
		return String(Object.is(normalized, -0) ? 0 : normalized);
	}

	_serializeRelativeCoordinates(xRel, yRel) {
		return this._stringifyRelativeCoordinate(xRel) + '#' + this._stringifyRelativeCoordinate(yRel);
	}

	_normalizePolygonModel(model, forceType = null) {
		let type = this._getLegacyPolygonModelType(forceType, 'F');
		if (typeof model !== 'string' || model.length === 0) return type + ';0.0#0.0';
		let chunks = model.split(';');
		type = this._getLegacyPolygonModelType(forceType || chunks.shift(), 'F');
		let vertices = [];
		for (let chunk of chunks) {
			if (!chunk) continue;
			let coords = chunk.split('#');
			if (coords.length < 2) continue;
			let xRel = parseFloat(coords[0]);
			let yRel = parseFloat(coords[1]);
			if (Number.isNaN(xRel) || Number.isNaN(yRel)) continue;
			vertices.push(this._serializeRelativeCoordinates(xRel, yRel));
		}
		if (vertices.length === 0) vertices.push('0.0#0.0');
		return type + ';' + vertices.join(';');
	}

	_parsePolygonPreviewShapes(model, size = 48) {
		let shapes = [];
		let normalizedModel = this._normalizePolygonModel(model, 'U');
		for (let polygonChunk of normalizedModel.split('|')) {
			if (!polygonChunk) continue;
			let chunks = polygonChunk.split(';');
			chunks.shift();
			let points = [];
			for (let chunk of chunks) {
				if (!chunk) continue;
				let coords = chunk.split('#');
				if (coords.length < 2) continue;
				let xRel = parseFloat(coords[0]);
				let yRel = parseFloat(coords[1]);
				if (Number.isNaN(xRel) || Number.isNaN(yRel)) continue;
				points.push({x: xRel * size, y: yRel * size});
			}
			if (points.length === 1 && points[0].x === 0 && points[0].y === 0) continue;
			if (points.length >= 2) shapes.push(points);
		}
		return shapes;
	}

	_buildPolygonPreviewMarkup(model) {
		let normalizedModel = this._normalizePolygonModel(model, 'U');
		if (this._polygonPreviewCache.has(normalizedModel)) return this._polygonPreviewCache.get(normalizedModel);

		let previewSize = 48;
		let padding = 5;
		let shapes = this._parsePolygonPreviewShapes(normalizedModel, previewSize);
		let markup = '<svg viewBox="0 0 48 48" aria-hidden="true" focusable="false"><rect x="0.5" y="0.5" width="47" height="47" rx="2" fill="#ffffff" stroke="#bfc4cb" /></svg>';

		if (shapes.length > 0) {
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (let points of shapes) {
				for (let point of points) {
					minX = Math.min(minX, point.x);
					minY = Math.min(minY, point.y);
					maxX = Math.max(maxX, point.x);
					maxY = Math.max(maxY, point.y);
				}
			}

			if (Number.isFinite(minX) && Number.isFinite(minY) && Number.isFinite(maxX) && Number.isFinite(maxY)) {
				let shapeWidth = Math.max(1, maxX - minX);
				let shapeHeight = Math.max(1, maxY - minY);
				let scale = Math.min((previewSize - (padding * 2)) / shapeWidth, (previewSize - (padding * 2)) / shapeHeight);
				if (!Number.isFinite(scale) || scale <= 0) scale = 1;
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
		let preview = $('<span class="yl-context-polygon-preview" aria-hidden="true"></span>');
		preview.html(this._buildPolygonPreviewMarkup(model));
		return preview;
	}

	_buildLegacyShapeImagePoints(type, anchorPoint) {
		if (!anchorPoint) return [];
		let normalizedType = this._getLegacyPolygonModelType(type, 'F');
		let x = Math.round(anchorPoint.x);
		let y = Math.round(anchorPoint.y);
		if (normalizedType === 'R') {
			return [
				{x: x, y: y},
				{x: x + 120, y: y},
				{x: x + 120, y: y + 50},
				{x: x, y: y + 50}
			];
		}
		if (normalizedType === 'C') {
			let points = [];
			for (let phi = 0; phi <= 640; phi += 6) {
				points.push({
					x: x + (60 * Math.cos(phi / 100.0)),
					y: y + (60 * Math.sin(phi / 100.0))
				});
			}
			return points;
		}
		if (normalizedType === 'A') {
			return [
				{x: x - 80, y: y - 7},
				{x: x, y: y - 7},
				{x: x, y: y - 14},
				{x: x + Math.trunc(160 / 3), y: y},
				{x: x, y: y + 14},
				{x: x, y: y + 7},
				{x: x - 80, y: y + 7},
				{x: x - 80, y: y - 7}
			];
		}
		return [];
	}

	_parsePolygons(pointstring, width, height) {
		let results = [];
		if (!pointstring || pointstring.length === 0) return results;
		let polchunks = pointstring.split('|');
		for (let polchunk of polchunks) {
			if (!polchunk) continue;
			let chunks = polchunk.split(';');
			let type = this._getLegacyPolygonModelType(chunks.shift(), 'F');
			let points = [];
			for (let chunk of chunks) {
				if (!chunk) continue;
				let coords = chunk.split('#');
				if (coords.length < 2) continue;
				let xRel = parseFloat(coords[0]);
				let yRel = parseFloat(coords[1]);
				if (Number.isNaN(xRel) || Number.isNaN(yRel)) continue;
				let x = xRel * width;
				let y = yRel * height;
				points.push(this._imagePointToLatLng({x: x, y: y}));
			}
			if (points.length === 1) {
				let test = chunks[0] ? chunks[0].split('#') : [];
				if (test.length === 2 && parseFloat(test[0]) === 0.0 && parseFloat(test[1]) === 0.0) continue;
			}
			results.push({ type: type, points: points });
		}
		return results;
	}

	_latLngToImagePoint(latlng) {
		return { x: latlng.lng, y: (this._height - latlng.lat) };
	}

	_imagePointToLatLng(point) {
		return L.latLng(this._height - point.y, point.x);
	}

	_clampLatLngToImageBounds(latlng) {
		// Clamp coordinates to image dimensions
		// latlng is in Leaflet coordinates: lat = height - y, lng = x
		let clampedLng = Math.max(0, Math.min(this._width, latlng.lng));
		let clampedLat = Math.max(0, Math.min(this._height, latlng.lat));
		return L.latLng(clampedLat, clampedLng);
	}

	_simplifyRadialDist(points, epsilon) {
		if (!points || points.length === 0) return [];
		let prevPoint = points[0];
		let newPoints = [prevPoint];
		let point = null;
		for (let i = 1; i < points.length; i++) {
			point = points[i];
			let dx = point.x - prevPoint.x;
			let dy = point.y - prevPoint.y;
			if ((dx * dx + dy * dy) > epsilon) {
				newPoints.push(point);
				prevPoint = point;
			}
		}
		if (point && (prevPoint.x !== point.x || prevPoint.y !== point.y)) {
			newPoints.push(point);
		}
		return newPoints;
	}

	_findPerpendicularDistance(p, p1, p2) {
		let x = p1.x;
		let y = p1.y;
		let dx = p2.x - x;
		let dy = p2.y - y;
		if (dx !== 0 || dy !== 0) {
			let t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
			if (t > 1) {
				x = p2.x;
				y = p2.y;
			} else if (t > 0) {
				x += dx * t;
				y += dy * t;
			}
		}
		dx = p.x - x;
		dy = p.y - y;
		return dx * dx + dy * dy;
	}

	_simplifyPath(points, epsilon) {
		if (!points || points.length < 3) return points || [];
		let firstPoint = points[0];
		let lastPoint = points[points.length - 1];
		let index = -1;
		let dist = 0;
		for (let i = 1; i < points.length - 1; i++) {
			let cDist = this._findPerpendicularDistance(points[i], firstPoint, lastPoint);
			if (cDist > dist) {
				dist = cDist;
				index = i;
			}
		}
		if (dist > epsilon && index >= 0) {
			let l1 = points.slice(0, index + 1);
			let l2 = points.slice(index);
			let r1 = this._simplifyPath(l1, epsilon);
			let r2 = this._simplifyPath(l2, epsilon);
			return r1.slice(0, r1.length - 1).concat(r2);
		}
		return [firstPoint, lastPoint];
	}

	_simplifyFreehandLatLngs(latlngs) {
		if (!latlngs || latlngs.length < 3) return latlngs || [];
		let points = latlngs.map((latlng) => this._latLngToImagePoint(latlng));
		let simplified = this._simplifyRadialDist(points, 6.0);
		simplified = this._simplifyPath(simplified, 6.0);
		return simplified.map((point) => this._imagePointToLatLng(point));
	}

	_clearSmartSelectCache() {
		if (this._smartSelectionTool) this._smartSelectionTool.clearImageCache();
	}

	_getLayerGroup(layer) {
		return this._ui.dispLayers.get(layer);
	}

	_getPolygonLatLngs(polygon) {
		let latlngs = polygon.getLatLngs ? polygon.getLatLngs() : [];
		if (latlngs.length > 0 && Array.isArray(latlngs[0])) latlngs = latlngs[0];
		return latlngs;
	}

	_isFreeformType(type) {
		return (type === 'F');
	}

	_isOpenPolygonPath(feature) {
		return !!feature && feature instanceof L.Polyline && !(feature instanceof L.Polygon);
	}

	_isPolygonPointEditable(polygon) {
		if (!polygon) return false;
		let type = polygon._ylType || 'F';
		return this._isFreeformType(type);
	}

	_getPolygonBoundsInImage(polygon) {
		if (!polygon || !polygon.getLatLngs) return null;
		let latlngs = polygon.getLatLngs();
		let points = [];
		this._collectLatLngs(latlngs, points);
		if (points.length === 0) return null;
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (let latlng of points) {
			let imgPoint = this._latLngToImagePoint(latlng);
			minX = Math.min(minX, imgPoint.x);
			minY = Math.min(minY, imgPoint.y);
			maxX = Math.max(maxX, imgPoint.x);
			maxY = Math.max(maxY, imgPoint.y);
		}
		if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return null;
		return {minX: minX, minY: minY, maxX: maxX, maxY: maxY};
	}

	_getSelectionBoundsLatLng(boundsImg) {
		if (!boundsImg) return null;
		let sw = this._imagePointToLatLng({x: boundsImg.minX, y: boundsImg.maxY});
		let ne = this._imagePointToLatLng({x: boundsImg.maxX, y: boundsImg.minY});
		return L.latLngBounds(sw, ne);
	}

	_getRotateHandleLatLng(boundsImg) {
		if (!boundsImg) return null;
		let x = boundsImg.maxX + 9;
		let y = boundsImg.minY - 10;
		return this._imagePointToLatLng({x: x, y: y});
	}

	_getScaleHandleLatLng(boundsImg) {
		if (!boundsImg) return null;
		let x = boundsImg.maxX + 6;
		let y = boundsImg.maxY + 6;
		return this._imagePointToLatLng({x: x, y: y});
	}

	_mapLatLngs(latlngs, mapper) {
		if (!Array.isArray(latlngs)) return latlngs;
		if (latlngs.length > 0 && latlngs[0] && typeof latlngs[0].lat === 'number') {
			return latlngs.map(mapper);
		}
		return latlngs.map((child) => this._mapLatLngs(child, mapper));
	}

	_rotatePolygonBy(polygon, theta) {
		if (!polygon || !polygon.getLatLngs) return;
		let latlngs = polygon.getLatLngs();
		let points = [];
		this._collectLatLngs(latlngs, points);
		if (points.length === 0) return;

		let scaled = points.map((latlng) => {
			let imgPoint = this._latLngToImagePoint(latlng);
			return {x: imgPoint.x, y: imgPoint.y};
		});

		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (let p of scaled) {
			minX = Math.min(minX, p.x);
			minY = Math.min(minY, p.y);
			maxX = Math.max(maxX, p.x);
			maxY = Math.max(maxY, p.y);
		}
		let oldX = minX;
		let oldY = minY;

		let cos = Math.cos(theta);
		let sin = Math.sin(theta);
		let rotated = scaled.map((p) => {
			return {x: (p.x * cos) - (p.y * sin), y: (p.x * sin) + (p.y * cos)};
		});
		let minX2 = Infinity, minY2 = Infinity, maxX2 = -Infinity, maxY2 = -Infinity;
		for (let p of rotated) {
			minX2 = Math.min(minX2, p.x);
			minY2 = Math.min(minY2, p.y);
			maxX2 = Math.max(maxX2, p.x);
			maxY2 = Math.max(maxY2, p.y);
		}

		let transX = oldX - minX2;
		let transY = oldY - minY2;
		let mapPoint = (latlng) => {
			let imgPoint = this._latLngToImagePoint(latlng);
			let x = imgPoint.x;
			let y = imgPoint.y;
			let rx = (x * cos) - (y * sin) + transX;
			let ry = (x * sin) + (y * cos) + transY;
			return this._imagePointToLatLng({x: rx, y: ry});
		};

		let newLatLngs = this._mapLatLngs(latlngs, mapPoint);
		polygon.setLatLngs(newLatLngs);
		if (polygon.redraw) polygon.redraw();
		if (polygon.editor && polygon.editor.reset) polygon.editor.reset();
	}

	_scalePolygonBy(polygon, dx, dy) {
		if (!polygon || !polygon.getLatLngs) return;
		let bounds = this._getPolygonBoundsInImage(polygon);
		if (!bounds) return;
		let width = bounds.maxX - bounds.minX;
		let height = bounds.maxY - bounds.minY;
		if (width <= 0 || height <= 0) return;
		if ((width + dx) < 10 || (height + dy) < 10) return;
		let relX = (width + dx) / width;
		let relY = (height + dy) / height;
		let latlngs = polygon.getLatLngs();
		let minX = bounds.minX;
		let minY = bounds.minY;
		let mapPoint = (latlng) => {
			let imgPoint = this._latLngToImagePoint(latlng);
			let x = (imgPoint.x - minX) * relX + minX;
			let y = (imgPoint.y - minY) * relY + minY;
			return this._imagePointToLatLng({x: x, y: y});
		};
		let newLatLngs = this._mapLatLngs(latlngs, mapPoint);
		polygon.setLatLngs(newLatLngs);
		if (polygon.redraw) polygon.redraw();
		if (polygon.editor && polygon.editor.reset) polygon.editor.reset();
	}

	_clearSelectionOverlay() {
		if (!this._ui.selectionLayer) return;
		if (this._ui.selectionRect) this._ui.selectionLayer.removeLayer(this._ui.selectionRect);
		if (this._ui.rotateHandle) this._ui.selectionLayer.removeLayer(this._ui.rotateHandle);
		if (this._ui.scaleHandle) this._ui.selectionLayer.removeLayer(this._ui.scaleHandle);
		this._ui.selectionRect = null;
		this._ui.rotateHandle = null;
		this._ui.scaleHandle = null;
	}

	_updateSelectionOverlay(options = {}) {
		if (!this._ui.selectionLayer) return;
		let canEdit = this._canEdit(true);
		if (!canEdit) {
			this._clearSelectionOverlay();
			return;
		}
		let polygon = this._selectedPolygon;
		if (!polygon || !(polygon instanceof L.Polygon)) {
			this._clearSelectionOverlay();
			return;
		}
		let boundsImg = this._getPolygonBoundsInImage(polygon);
		if (!boundsImg) {
			this._clearSelectionOverlay();
			return;
		}
		let bounds = this._getSelectionBoundsLatLng(boundsImg);
		if (!this._ui.selectionRect) {
			this._ui.selectionRect = L.rectangle(bounds, {
				color: '#000000',
				weight: 1,
				fill: false,
				interactive: false,
				className: 'yl-selection-rect',
				pane: 'yl-selection-pane'
			});
			this._ui.selectionLayer.addLayer(this._ui.selectionRect);
		} else {
			this._ui.selectionRect.setBounds(bounds);
		}
		if (options.skipHandle) return;
		let handleLatLng = this._getRotateHandleLatLng(boundsImg);
		if (!this._ui.rotateHandle) {
			let icon = L.divIcon({className: 'yl-rotate-handle', iconSize: [10, 10], iconAnchor: [5, 5]});
			this._ui.rotateHandle = L.marker(handleLatLng, {
				draggable: true,
				icon: icon,
				pane: 'yl-selection-pane',
				zIndexOffset: 1000
			});
			this._ui.rotateHandle.on('dragstart', (e) => { this._handleRotateDragStart(e); });
			this._ui.rotateHandle.on('drag', (e) => { this._handleRotateDrag(e); });
			this._ui.rotateHandle.on('dragend', (e) => { this._handleRotateDragEnd(e); });
			this._ui.rotateHandle.on('mouseover', () => {
				this._cursorOverride = 'default';
				this._applyCursorMode();
			});
			this._ui.rotateHandle.on('mouseout', () => {
				if (this._cursorOverride === 'default') this._cursorOverride = null;
				this._applyCursorMode();
			});
			this._ui.selectionLayer.addLayer(this._ui.rotateHandle);
		} else {
			this._ui.rotateHandle.setLatLng(handleLatLng);
		}
		let scaleHandleLatLng = this._getScaleHandleLatLng(boundsImg);
		if (!this._ui.scaleHandle) {
			let icon = L.divIcon({className: 'yl-scale-handle', iconSize: [10, 10], iconAnchor: [5, 5]});
			this._ui.scaleHandle = L.marker(scaleHandleLatLng, {
				draggable: true,
				icon: icon,
				pane: 'yl-selection-pane',
				zIndexOffset: 1000
			});
			this._ui.scaleHandle.on('dragstart', (e) => { this._handleScaleDragStart(e); });
			this._ui.scaleHandle.on('drag', (e) => { this._handleScaleDrag(e); });
			this._ui.scaleHandle.on('dragend', (e) => { this._handleScaleDragEnd(e); });
			this._ui.scaleHandle.on('mouseover', () => {
				this._cursorOverride = 'resize';
				this._applyCursorMode();
			});
			this._ui.scaleHandle.on('mouseout', () => {
				if (this._cursorOverride === 'resize') this._cursorOverride = null;
				this._applyCursorMode();
			});
			this._ui.selectionLayer.addLayer(this._ui.scaleHandle);
		} else {
			this._ui.scaleHandle.setLatLng(scaleHandleLatLng);
		}
	}

	_getDragClientPoint(e) {
		if (e && e.originalEvent && typeof e.originalEvent.clientX === 'number') {
			return {x: e.originalEvent.clientX, y: e.originalEvent.clientY};
		}
		if (e && e.containerPoint) return {x: e.containerPoint.x, y: e.containerPoint.y};
		if (e && e.latlng && this._ui.viewer) {
			let pt = this._ui.viewer.latLngToContainerPoint(e.latlng);
			return {x: pt.x, y: pt.y};
		}
		return null;
	}

	_handleRotateDragStart(e) {
		this._rotationDragging = true;
		this._rotationDragLast = this._getDragClientPoint(e);
		if (this._ui.viewer && this._ui.viewer.dragging) this._ui.viewer.dragging.disable();
	}

	_handleRotateDrag(e) {
		if (!this._selectedPolygon) return;
		if (this._scaleDragging) return;
		let current = this._getDragClientPoint(e);
		if (!current) return;
		if (!this._rotationDragLast) this._rotationDragLast = current;
		let dx = current.x - this._rotationDragLast.x;
		this._rotationDragLast = current;
		if (dx === 0) return;
		this._rotatePolygonBy(this._selectedPolygon, dx / 100.0);
		let layer = this._selectedPolygon._ylLayer || this._selectedPolygon.model;
		if (layer) this._markLayerDirty(layer);
		this._updateSelectionOverlay({skipHandle: true});
	}

	_handleRotateDragEnd() {
		this._rotationDragging = false;
		this._rotationDragLast = null;
		if (this._ui.viewer && this._ui.viewer.dragging) this._ui.viewer.dragging.enable();
		this._updateSelectionOverlay();
	}

	_handleScaleDragStart(e) {
		this._scaleDragging = true;
		this._scaleDragLast = e && e.latlng ? e.latlng : (this._ui.scaleHandle ? this._ui.scaleHandle.getLatLng() : null);
		if (this._ui.viewer && this._ui.viewer.dragging) this._ui.viewer.dragging.disable();
	}

	_handleScaleDrag(e) {
		if (!this._selectedPolygon) return;
		if (this._rotationDragging) return;
		let currentLatLng = e && e.latlng ? e.latlng : null;
		if (!currentLatLng) return;
		if (!this._scaleDragLast) this._scaleDragLast = currentLatLng;
		let lastImg = this._latLngToImagePoint(this._scaleDragLast);
		let currentImg = this._latLngToImagePoint(currentLatLng);
		let dx = currentImg.x - lastImg.x;
		let dy = currentImg.y - lastImg.y;
		this._scaleDragLast = currentLatLng;
		if (dx === 0 && dy === 0) return;
		this._scalePolygonBy(this._selectedPolygon, dx, dy);
		let layer = this._selectedPolygon._ylLayer || this._selectedPolygon.model;
		if (layer) this._markLayerDirty(layer);
		this._updateSelectionOverlay({skipHandle: true});
	}

	_handleScaleDragEnd() {
		this._scaleDragging = false;
		this._scaleDragLast = null;
		if (this._ui.viewer && this._ui.viewer.dragging) this._ui.viewer.dragging.enable();
		this._updateSelectionOverlay();
	}

	_setCursorMode(mode) {
		if (!this._ui.viewer) return;
		let container = this._ui.viewer.getContainer();
		if (!container) return;
		if (this._cursorMode === mode) return;
		if (this._cursorMode) container.classList.remove('yl-cursor-' + this._cursorMode);
		this._cursorMode = mode;
		if (mode) container.classList.add('yl-cursor-' + mode);
	}

	_applyCursorMode() {
		let mode = null;
		if (this._cursorOverride) {
			mode = this._cursorOverride;
		} else if (this._hoverPolygon) {
			let isOpen = (this._hoverPolygon instanceof L.Polyline && !(this._hoverPolygon instanceof L.Polygon));
			let isFree = this._isPolygonPointEditable(this._hoverPolygon);
			if (isOpen && isFree) mode = 'add';
			else mode = 'move';
		} else if (this._placeFirstAnchorMode) {
			mode = 'crosshair';
		} else {
			mode = 'move';
		}
		this._setCursorMode(mode);
	}

	_collectLatLngs(latlngs, output) {
		if (!latlngs) return;
		if (Array.isArray(latlngs)) {
			for (let item of latlngs) this._collectLatLngs(item, output);
		} else if (latlngs.lat != null && latlngs.lng != null) {
			output.push(latlngs);
		}
	}

	_clampPolygonToImageBounds(polygon) {
		if (!polygon || !polygon.getLatLngs) return;
		let latlngs = polygon.getLatLngs();
		if (!latlngs || latlngs.length === 0) return;
		let points = [];
		this._collectLatLngs(latlngs, points);
		if (points.length === 0) return;
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (let latlng of points) {
			let imgPoint = this._latLngToImagePoint(latlng);
			minX = Math.min(minX, imgPoint.x);
			minY = Math.min(minY, imgPoint.y);
			maxX = Math.max(maxX, imgPoint.x);
			maxY = Math.max(maxY, imgPoint.y);
		}
		if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return;
		let spanX = maxX - minX;
		let spanY = maxY - minY;
		let dx = 0, dy = 0;
		if (spanX <= this._width) {
			if (minX < 0) dx = -minX;
			else if (maxX > this._width) dx = this._width - maxX;
		} else if (minX < 0) {
			dx = -minX;
		} else if (maxX > this._width) {
			dx = this._width - maxX;
		}
		if (spanY <= this._height) {
			if (minY < 0) dy = -minY;
			else if (maxY > this._height) dy = this._height - maxY;
		} else if (minY < 0) {
			dy = -minY;
		} else if (maxY > this._height) {
			dy = this._height - maxY;
		}
		if (dx === 0 && dy === 0) return;
		let shiftLatLng = (latlng) => {
			let imgPoint = this._latLngToImagePoint(latlng);
			imgPoint.x = Math.max(0, Math.min(this._width, imgPoint.x + dx));
			imgPoint.y = Math.max(0, Math.min(this._height, imgPoint.y + dy));
			return this._imagePointToLatLng(imgPoint);
		};
		let newLatLngs = Array.isArray(latlngs[0])
			? latlngs.map((ring) => ring.map(shiftLatLng))
			: latlngs.map(shiftLatLng);
		polygon.setLatLngs(newLatLngs);
		if (polygon.redraw) polygon.redraw();
		if (polygon.editor && polygon.editor.reset) polygon.editor.reset();
	}

	_movePolygonBy(polygon, dx, dy) {
		if (!polygon || !polygon.getLatLngs || (dx === 0 && dy === 0)) return false;
		let latlngs = polygon.getLatLngs();
		let nextLatLngs = this._mapLatLngs(latlngs, (latlng) => {
			let point = this._latLngToImagePoint(latlng);
			return this._imagePointToLatLng({x: point.x + dx, y: point.y + dy});
		});
		polygon.setLatLngs(nextLatLngs);
		this._clampPolygonToImageBounds(polygon);
		if (polygon.redraw) polygon.redraw();
		if (polygon.editor && polygon.editor.reset) polygon.editor.reset();
		return true;
	}

	_registerPolygon(polygon, layer, type) {
		polygon.model = layer;
		polygon._ylLayer = layer;
		polygon._ylType = this._getLegacyPolygonModelType(type, 'F');
		let polygoneditor = this;
		polygon.on('click', function(e) {
			if ( polygoneditor._userSelectedLayer != polygon.model ) {
				let handled = polygoneditor.emitIntent('layer-polygon:polygon-click', {
					polygon: polygon,
					layer: polygon.model,
					latlng: e ? e.latlng : null
				});
				if (handled !== undefined) return;
				return;
			}
			polygoneditor._selectPolygon(polygon);
		});
		polygon.on('contextmenu', function(e) {
			if (e && e.originalEvent) {
				e.originalEvent.preventDefault();
				e.originalEvent.stopPropagation();
			}
			polygoneditor._selectPolygon(polygon);
			polygoneditor._showContextMenu(e);
		});
		polygon.on('mouseover', function() {
			polygoneditor._activePolygon = polygon;
			polygoneditor._hoverPolygon = polygon;
			polygoneditor._applyCursorMode();
			polygoneditor._refreshSelectionHighlights();
		});
		polygon.on('drag', function() {
			polygoneditor._clampPolygonToImageBounds(polygon);
			if (polygoneditor._selectedPolygon === polygon) polygoneditor._updateSelectionOverlay();
		});
		polygon.on('dragend', function() {
			polygoneditor._clampPolygonToImageBounds(polygon);
			polygoneditor._markLayerDirty(layer);
			if (polygoneditor._selectedPolygon === polygon) polygoneditor._updateSelectionOverlay();
		});
		polygon.on('mouseout', function() {
			if ( polygoneditor._activePolygon === polygon && polygoneditor._selectedPolygon !== polygon )
				polygoneditor._activePolygon = null;
			if (polygoneditor._hoverPolygon === polygon) polygoneditor._hoverPolygon = null;
			polygoneditor._applyCursorMode();
			polygoneditor._refreshSelectionHighlights();
		});
		polygon.on('editable:editing', function() {
			polygoneditor._markLayerDirty(layer);
		});
		return polygon;
	}

	_createPolygonLayer(points, layer, type) {
		let polygon = L.polygon(points, {
			draggable: true,
			fillRule: 'evenodd',
			weight: 1,
			color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')',
			fillColor: 'rgb('+layer.red+','+layer.green+','+layer.blue+')',
			opacity: 1,
			fillOpacity: layer.opacity
		});
		return this._registerPolygon(polygon, layer, type);
	}

	_selectPolygon(polygon) {
		this._selectedPolygon = polygon;
		this._activePolygon = polygon;
		this.updateUI();
		this._refreshSelectionHighlights();
		this._clearSelectionOverlay();
		this._updateSelectionOverlay();
	}

	_clearSelection() {
		this._selectedPolygon = null;
		this._activePolygon = null;
		this.updateUI();
		this._refreshSelectionHighlights();
		this._clearSelectionOverlay();
	}

	_markLayerDirty(layer) {
		if (!layer) return;
		this._layerPolygonDirty.set(layer, true);
		this._notifyPendingChangesUpdated(layer);
	}

	_clearLayerDirty(layer) {
		if (!layer) return;
		this._layerPolygonDirty.set(layer, false);
		this._notifyPendingChangesUpdated(layer);
	}

	_applyIsolationStyles() {
		for (let layer of this._layers) {
			let group = this._getLayerGroup(layer);
			if (!group) continue;
			let color = 'rgb('+layer.red+','+layer.green+','+layer.blue+')';
			for (let polygon of group.getLayers()) {
				if (!this._isolationMode) {
					if (polygon.setStyle) polygon.setStyle({
						color: color,
						fillColor: color,
						opacity: 1,
						fillOpacity: layer.opacity
					});
				} else if (layer === this._userSelectedLayer) {
					if (polygon.setStyle) polygon.setStyle({
						color: color,
						fillColor: color,
						opacity: 1,
						fillOpacity: layer.opacity
					});
					if (polygon.bringToFront) polygon.bringToFront();
				} else {
					if (polygon.setStyle) polygon.setStyle({
						color: '#777',
						fillColor: '#777',
						opacity: 0.6,
						fillOpacity: 0.08
					});
					if (polygon.bringToBack) polygon.bringToBack();
				}
			}
		}
	}

	_iterateVertexIcons(polygon, callback) {
		if (!polygon || !polygon.editor || !polygon.editor.editLayer) return;
		polygon.editor.editLayer.eachLayer(function(layer) {
			if (!layer || !layer._icon) return;
			if (!layer._icon.classList.contains('leaflet-vertex-icon')) return;
			callback(layer._icon);
		});
	}

	_refreshSelectionHighlights() {
		for (let layer of this._layers) {
			let group = this._getLayerGroup(layer);
			if (!group) continue;
			for (let polygon of group.getLayers()) {
				if (polygon.setStyle) {
					let weight = 1;
					if (polygon === this._selectedPolygon) weight = 3;
					else if (polygon === this._activePolygon) weight = 2;
					polygon.setStyle({ weight: weight });
				}
				if (polygon.getElement) {
					let element = polygon.getElement();
					if (element) {
						element.classList.toggle('yl-polygon-selected', polygon === this._selectedPolygon);
						element.classList.toggle('yl-polygon-active', polygon === this._activePolygon);
					}
				}
				this._iterateVertexIcons(polygon, (icon) => {
					icon.classList.remove('yl-vertex-selected');
					icon.classList.remove('yl-vertex-active');
				});
			}
		}
		if (this._selectedPolygon) {
			this._iterateVertexIcons(this._selectedPolygon, (icon) => {
				icon.classList.add('yl-vertex-selected');
			});
		}
		if (this._activePolygon && this._activePolygon !== this._selectedPolygon) {
			this._iterateVertexIcons(this._activePolygon, (icon) => {
				icon.classList.add('yl-vertex-active');
			});
		}
	}

	_addPolygonToLayerGroup(layer, polygon, markDirty = false) {
		let group = this._getLayerGroup(layer);
		if (!group) {
			group = L.featureGroup();
			group.model = layer;
			this._ui.dispLayers.set(layer, group);
			this._ui.viewer.addLayer(group);
		}
		if (!group.hasLayer(polygon)) group.addLayer(polygon);
		if (this._userSelectedLayer === layer) {
			if (this._isPolygonPointEditable(polygon)) {
				if (!polygon.editor && polygon.enableEdit) polygon.enableEdit();
			} else if (polygon.editor && polygon.disableEdit) {
				polygon.disableEdit();
			}
			if (polygon.dragging) polygon.dragging.enable();
		}
		this.sortLayerUI();
		this._selectPolygon(polygon);
		if (markDirty) this._markLayerDirty(layer);
	}

	_serializePolygon(polygon) {
		let type = this._getLegacyPolygonModelType(polygon ? polygon._ylType : null, 'F');
		let latlngs = this._getPolygonLatLngs(polygon);
		let coords = [];
		for (let latlng of latlngs) {
			let point = this._latLngToImagePoint(latlng);
			let xRel = point.x / this._width;
			let yRel = point.y / this._height;
			coords.push(this._serializeRelativeCoordinates(xRel, yRel));
		}
		if (coords.length === 0) coords.push('0.0#0.0');
		return type + ';' + coords.join(';');
	}

	_serializeSmartCandidate(latlngs) {
		let coords = [];
		for ( let latlng of latlngs || [] ) {
			let point = this._latLngToImagePoint(latlng);
			coords.push(this._serializeRelativeCoordinates(point.x / this._width, point.y / this._height));
		}
		return 'F;' + coords.join(';');
	}

	_serializeWithSmartCandidate(layer, candidate) {
		// Registration is only offered against a clean target. Preserve the
		// authoritative legacy bytes exactly until the researcher explicitly
		// adopts the candidate; rendering coordinates may round-trip differently.
		let existing = typeof layer.polygons === 'string' ? layer.polygons : '';
		return existing ? existing + '|' + candidate : candidate;
	}

	_serializeLayerPolygons(layer) {
		let group = this._getLayerGroup(layer);
		if (!group) return '';
		let parts = [];
		for (let polygon of group.getLayers()) {
			let latlngs = this._getPolygonLatLngs(polygon);
			if (latlngs.length < 3) continue;
			let model = this._serializePolygon(polygon);
			let vertices = model.split(';', 2)[1];
			if (vertices && vertices !== '0.0#0.0') parts.push(model);
		}
		return parts.join('|');
	}

	_hasPolygonChanges(layer) {
		if (!layer) return false;
		if (this._pendingNewPolygonLayer === layer) return true;
		if (this._drawingPolygon && (this._drawingPolygon._ylLayer || this._drawingPolygon.model) === layer) return true;
		if (this._freehandDrawing && this._freehandDrawing.layer === layer) return true;
		// Leaflet display coordinates can round-trip to a different decimal string.
		// Only explicit editing paths may replace the original legacy polygon model.
		return this._layerPolygonDirty.get(layer) === true;
	}

	_syncPolygonChanges(layer) {
		if (!layer || !this._hasPolygonChanges(layer)) return;
		layer.polygons = this._serializeLayerPolygons(layer);
		this._clearLayerDirty(layer);
	}

	_resetLayerPolygons(layer) {
		let group = this._getLayerGroup(layer);
		if (!group) return;
		group.clearLayers();
		let parsed = this._parsePolygons(layer.polygons || '', this._width, this._height);
		for (let item of parsed) {
			if (!item.points || item.points.length < 2) continue;
			let polygon = this._createPolygonLayer(item.points, layer, item.type);
			group.addLayer(polygon);
		}
		if (this._selectedPolygon && this._selectedPolygon._ylLayer === layer) this._clearSelection();
		this._clearLayerDirty(layer);
		this.updateUI();
	}

	_cleanupPolygons() {
		for (let layer of this._layers) {
			let group = this._getLayerGroup(layer);
			if (!group) continue;
			for (let polygon of group.getLayers()) {
				let latlngs = this._getPolygonLatLngs(polygon);
				if (latlngs.length < 3) {
					group.removeLayer(polygon);
					if (this._selectedPolygon === polygon) this._clearSelection();
					continue;
				}
				if (polygon instanceof L.Polyline && !(polygon instanceof L.Polygon)) {
					let closed = this._createPolygonLayer(latlngs, layer, polygon._ylType);
					this._replaceLayerPolygon(group, polygon, closed);
				}
			}
		}
	}

	_replaceLayerPolygon(group, oldPolygon, newPolygon) {
		if (!group) return;
		group.removeLayer(oldPolygon);
		group.addLayer(newPolygon);
		if (this._selectedPolygon === oldPolygon) this._selectedPolygon = newPolygon;
		if (this._activePolygon === oldPolygon) this._activePolygon = newPolygon;
	}

	_addRectanglePolygon(layer, latlng) {
		if (!layer || !latlng) return;
		let point = this._latLngToImagePoint(latlng);
		let points = this._buildLegacyShapeImagePoints('R', point).map((imagePoint) => this._imagePointToLatLng(imagePoint));
		let polygon = this._createPolygonLayer(points, layer, 'R');
		this._addPolygonToLayerGroup(layer, polygon, true);
	}

	_addCirclePolygon(layer, latlng) {
		if (!layer || !latlng) return;
		let center = this._latLngToImagePoint(latlng);
		let points = this._buildLegacyShapeImagePoints('C', center).map((imagePoint) => this._imagePointToLatLng(imagePoint));
		let polygon = this._createPolygonLayer(points, layer, 'C');
		this._addPolygonToLayerGroup(layer, polygon, true);
	}

	_addArrowPolygon(layer, latlng) {
		if (!layer || !latlng) return;
		let center = this._latLngToImagePoint(latlng);
		let points = this._buildLegacyShapeImagePoints('A', center).map((imagePoint) => this._imagePointToLatLng(imagePoint));
		let polygon = this._createPolygonLayer(points, layer, 'A');
		this._addPolygonToLayerGroup(layer, polygon, true);
	}

	_addLibraryPolygon(layer, model, latlng, forceType = null) {
		if (!layer || !model || !latlng) return;
		let normalizedModel = this._normalizePolygonModel(model, forceType);
		let parsed = this._parsePolygons(normalizedModel, this._width, this._height);
		if (parsed.length === 0) return;
		let anchor = this._latLngToImagePoint(latlng);
		for (let item of parsed) {
			if (!item.points || item.points.length < 2) continue;
			let minX = Infinity;
			let minY = Infinity;
			for (let point of item.points) {
				let imgPoint = this._latLngToImagePoint(point);
				minX = Math.min(minX, imgPoint.x);
				minY = Math.min(minY, imgPoint.y);
			}
			let dx = anchor.x - minX;
			let dy = anchor.y - minY;
			let moved = item.points.map((p)=> {
				let imgPoint = this._latLngToImagePoint(p);
				return this._imagePointToLatLng({x: imgPoint.x + dx, y: imgPoint.y + dy});
			});
			let polygonType = this._getLegacyPolygonModelType(forceType || item.type, 'U');
			let polygon = this._createPolygonLayer(moved, layer, polygonType);
			this._addPolygonToLayerGroup(layer, polygon, true);
		}
	}

	_addFreeFormPolygon(layer, latlng) {
		if (!layer || !latlng) return;
		this._cleanupPolygons();
		let group = this._getLayerGroup(layer);
		if (!group) {
			group = L.featureGroup();
			group.model = layer;
			this._ui.dispLayers.set(layer, group);
			this._ui.viewer.addLayer(group);
		}
		if (this._ui.viewer.editTools && group) this._ui.viewer.editTools.featuresLayer = group;
		this._pendingNewPolygonLayer = layer;
		this._pendingNewPolygonType = 'F';
		let polygon = this._ui.viewer.editTools.startPolygon(latlng, {
			fillRule: 'evenodd',
			weight: 1,
			color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')',
			fillColor: 'rgb('+layer.red+','+layer.green+','+layer.blue+')',
			opacity: 1,
			fillOpacity: layer.opacity
		});
		this._selectedPolygon = polygon;
		this._activePolygon = polygon;
		this._drawingPolygon = polygon;
		this._notifyPendingChangesUpdated(layer);
	}

	_addFreehandPolygon(layer, latlng) {
		if (!layer || !latlng) return;
		this._cleanupPolygons();
		let polyline = L.polyline([latlng], {
			weight: 1,
			color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')',
			opacity: 1
		});
		polyline._ylType = 'F';
		this._registerPolygon(polyline, layer, 'F');
		this._addPolygonToLayerGroup(layer, polyline);
		this._freehandDrawing = {
			layer: layer,
			polyline: polyline,
			lastLatLng: latlng
		};
		if (this._ui.viewer.dragging) this._ui.viewer.dragging.disable();
		this._notifyPendingChangesUpdated(layer);
	}

	async _addSmartSelectPolygon(layer, latlng) {
		if (!layer || !latlng) return false;
		if (this.emitIntent('layer-polygon:assistance-enabled', {layer}) === true && this._hasPolygonChanges(layer)) {
			this._renderSmartReviewFailure(new Error('research_assistance_save_existing_changes_first'));
			return false;
		}
		this._cleanupPolygons();
		let suggestion = await this._resolveSmartSelectionLatLngs(latlng);
		let latlngs = suggestion && Array.isArray(suggestion.latlngs) ? suggestion.latlngs : null;
		if (!latlngs || latlngs.length < 3) return false;
		if ( this.emitIntent('layer-polygon:assistance-enabled', {layer}) === true ) {
			if ( this._smartReview ) await this._discardSmartSuggestion('user_rejected');
			let candidate = this._serializeSmartCandidate(latlngs);
			let imagePoint = this._latLngToImagePoint(latlng);
			this._setSmartReviewBusy(true);
			try {
				let registered = await Promise.resolve(this.emitIntent('layer-polygon:register-smart-suggestion', {
					layer,
					viewID: this.emitIntent('layer-polygon:view-id'),
					seedX: Math.max(0, Math.min(this._width - 1, Math.round(imagePoint.x))),
					seedY: Math.max(0, Math.min(this._height - 1, Math.round(imagePoint.y))),
					proposal: candidate,
					generatorProfile: suggestion.generatorProfile || 'yenda-color-region-v1'
				}));
				if (!registered || typeof registered.suggestionId !== 'string') throw new Error('research_assistance_registration_failed');
				this._smartReviewError = null;
				this._smartReview = {layer, latlngs: this._cloneLatLngs(latlngs), proposal: candidate, suggestionID: registered.suggestionId};
				// The hover preview is transient and is deliberately cleared when
				// placement ends. The registered review outline has its own layer so
				// it remains visible until the researcher decides what to do.
				this._clearSmartPreview();
				this._polygonEditorViewCommand = '';
				this._renderSmartReview();
				this.updateToolbarButtons();
				return 'review';
			} catch (error) {
				this._renderSmartReviewFailure(error);
				return false;
			} finally {
				this._setSmartReviewBusy(false);
			}
		}
		let polygon = this._createPolygonLayer(latlngs, layer, 'F');
		this._addPolygonToLayerGroup(layer, polygon, true);
		return true;
	}

	async _useSmartSuggestion() {
		let review = this._smartReview;
		if (!review || this._assistanceAdoption) return false;
		let finalValue = this._serializeWithSmartCandidate(review.layer, review.proposal);
		this._setSmartReviewBusy(true);
		try {
			let adoption = await Promise.resolve(this.emitIntent('layer-polygon:adopt-smart-suggestion', {
				layer: review.layer,
				suggestionID: review.suggestionID,
				finalValue
			}));
			if (!adoption || typeof adoption.adoptionToken !== 'string') throw new Error('research_assistance_adoption_failed');
			let polygon = this._createPolygonLayer(review.latlngs, review.layer, 'F');
			this._addPolygonToLayerGroup(review.layer, polygon, true);
			this._assistanceAdoption = {layer: review.layer, suggestionID: review.suggestionID, token: adoption.adoptionToken, finalValue};
			this._smartReview = null;
			this._smartReviewError = null;
			this._clearSmartPreview();
			this._renderSmartReview();
			return true;
		} catch (error) {
			this._renderSmartReviewFailure(error);
			return false;
		} finally {
			this._setSmartReviewBusy(false);
		}
	}

	async _discardSmartSuggestion(reason='user_rejected') {
		let active = this._smartReview || this._assistanceAdoption;
		if (!active) {
			this._smartReviewError = null;
			this._renderSmartReview();
			return true;
		}
		this._smartReview = null;
		this._smartReviewError = null;
		if ( active === this._assistanceAdoption ) this._assistanceAdoption = null;
		this._clearSmartPreview();
		this._renderSmartReview();
		try {
			await Promise.resolve(this.emitIntent('layer-polygon:reject-smart-suggestion', {suggestionID: active.suggestionID, reason}));
			return true;
		} catch (error) {
			// Rejection is convenience cleanup. The server expires any lost
			// intent and no research value was written by this request.
			return false;
		}
	}

	async prepareAssistanceAdoption(layer, finalValue) {
		let adoption = this._assistanceAdoption;
		if (!adoption || adoption.layer !== layer) return null;
		if (adoption.finalValue === finalValue) return adoption.token;
		let refreshed = await Promise.resolve(this.emitIntent('layer-polygon:adopt-smart-suggestion', {
			layer,
			suggestionID: adoption.suggestionID,
			finalValue,
			adoptionToken: adoption.token
		}));
		if (!refreshed || typeof refreshed.adoptionToken !== 'string') throw new Error('research_assistance_adoption_refresh_failed');
		adoption.token = refreshed.adoptionToken;
		adoption.finalValue = finalValue;
		return adoption.token;
	}

	markAssistanceApplied(layer) {
		if (this._assistanceAdoption && this._assistanceAdoption.layer === layer) this._assistanceAdoption = null;
	}

	discardAssistance(layer, reason='draft_reset') {
		let active = this._smartReview || this._assistanceAdoption;
		if (!active || (layer && active.layer !== layer)) return Promise.resolve(true);
		return this._discardSmartSuggestion(reason);
	}
	
	sortLayerUI() {
		if ( this._needsPreview || this._imageError ) return;
		for (let i=this._layers.length-1; i >=0; i--) {
			let layer = this._layers[i];
			let ui = this._ui.dispLayers.get(layer);
			if ( ui ) {
				ui.remove();
				this._ui.viewer.addLayer(ui);
			}
		}
	}
	
	_generateLayerUI() {
		this._ui.dispLayers = new WeakMap();
		for (let i=this._layers.length-1; i >=0; i--) {
			let layer = this._layers[i];
			let ui = L.featureGroup();
			ui.model = layer;
			let parsed = this._parsePolygons(layer.polygons || '', this._width, this._height);
			for (let item of parsed) {
				if (!item.points || item.points.length < 2) continue;
				let polygon = this._createPolygonLayer(item.points, layer, item.type);
				ui.addLayer(polygon);
			}
			this._ui.dispLayers.set(layer, ui);
		};
	}
	
	hasPendingAssistance(layer) {
		return !!(layer && (this._smartReview?.layer === layer || this._assistanceAdoption?.layer === layer));
	}

	// Reconcile rendered geometry without resetting local drawings or a review.
	// Existing wrappers remain stable; only changed clean geometry is rebuilt.
	synchronizeLayers(previousPolygons, preservedLayer=null) {
		for (const layer of previousPolygons.keys()) {
			if (this._layers.includes(layer)) continue;
			if (this._selectedPolygon?._ylLayer === layer || this._activePolygon?._ylLayer === layer) this._clearSelection();
			this._getLayerGroup(layer)?.remove();
			this._ui.dispLayers.delete(layer);
			void this.discardAssistance(layer, 'target_switched');
		}
		for (const layer of this._layers) {
			if (layer === preservedLayer) continue;
			let group = this._getLayerGroup(layer);
			if (!group) {
				group = L.featureGroup(); group.model = layer;
				this._ui.dispLayers.set(layer, group);
				this._ui.viewer.addLayer(group);
				this._resetLayerPolygons(layer);
			} else if (previousPolygons.get(layer) !== layer.polygons) this._resetLayerPolygons(layer);
		}
		this.sortLayerUI();
		this.updateUI();
	}

	setUserSelectedLayer(layer) {
		this._userSelectedLayer = layer;
		this._clearSmartPreview();
		if ( this._isolationMode && this._selectedPolygon && this._selectedPolygon._ylLayer !== layer )
			this._clearSelection();
		this.updateUI();
	}

	getScaleX() {
		return this._width;
	}

	getScaleY() {
		return this._height;
	}

	repaintShapes() {
		this.updateUI();
	}

	updateScale() {
		// Leaflet handles scaling internally.
	}

	getActiveLayer() {
		if ( this._activePolygon ) return this._activePolygon._ylLayer || this._activePolygon.model;
		return null;
	}

	getSelectedLayer() {
		if ( this._selectedPolygon ) return this._selectedPolygon._ylLayer || this._selectedPolygon.model;
		return null;
	}

	getSelectedPolygon() {
		return this._selectedPolygon;
	}

	getTranscriptionRegion(layer) {
		let region = {x:0, y:0, width:Math.max(0, Math.floor(this._width)), height:Math.max(0, Math.floor(this._height)), rotation:0};
		let selected = this._selectedPolygon;
		let selectedLayer = selected ? (selected._ylLayer || selected.model) : null;
		if (selected && selectedLayer && layer && Number(selectedLayer.id) === Number(layer.id)) {
			let bounds = this._getPolygonBoundsInImage(selected);
			if (bounds) {
				let padding = 8;
				let x = Math.max(0, Math.floor(bounds.minX) - padding);
				let y = Math.max(0, Math.floor(bounds.minY) - padding);
				let maxX = Math.min(this._width, Math.ceil(bounds.maxX) + padding);
				let maxY = Math.min(this._height, Math.ceil(bounds.maxY) + padding);
				if (maxX - x >= 8 && maxY - y >= 8) region = {x, y, width:maxX-x, height:maxY-y, rotation:0};
			}
			return {region, sourceType:'selection', imageWidth:this._width, imageHeight:this._height};
		}
		return {region, sourceType:'view', imageWidth:this._width, imageHeight:this._height};
	}

	setPlaceFirstAnchorMode(mode) {
		this._placeFirstAnchorMode = mode;
		this._applyCursorMode();
	}

	addFreeFormPolygon(layer, latlng = null) {
		if (!latlng) latlng = L.latLng(this._posY, this._posX);
		this._addFreeFormPolygon(layer, latlng);
	}

	addFreePolygon(layer, latlng = null) {
		if (!latlng) latlng = L.latLng(this._posY, this._posX);
		this._addFreehandPolygon(layer, latlng);
	}

	addRectanglePolygon(layer, latlng = null) {
		if (!latlng) latlng = L.latLng(this._posY, this._posX);
		this._addRectanglePolygon(layer, latlng);
	}

	addCirclePolygon(layer, latlng = null) {
		if (!latlng) latlng = L.latLng(this._posY, this._posX);
		this._addCirclePolygon(layer, latlng);
	}

	addArrowPolygon(layer, latlng = null) {
		if (!latlng) latlng = L.latLng(this._posY, this._posX);
		this._addArrowPolygon(layer, latlng);
	}

	addLibraryPolygon(layer, model, latlng = null) {
		if (!latlng) latlng = this._popupLatLng || L.latLng(this._posY, this._posX);
		this._addLibraryPolygon(layer, model, latlng, 'U');
	}

	regenerateNewPolygonMenu() {
		this._rebuildNewPolygonMenu();
	}

	updateMenuOptions() {
		this._updateContextMenuState();
	}

	getSwitchToPolygonLayerItem() {
		return this._ui.contextMenuItems ? this._ui.contextMenuItems.switchLayer : null;
	}

	getAddToLibraryItem() {
		return this._ui.contextMenuItems ? this._ui.contextMenuItems.addToLibrary : null;
	}

	getAddLayerItem() {
		return this._ui.contextMenuItems ? this._ui.contextMenuItems.newLayer : null;
	}

	selectPolygonAtLatLng(layer, latlng) {
		if (!layer || !latlng) return;
		let group = this._getLayerGroup(layer);
		if (!group) return;
		let target = null;
		for (let polygon of group.getLayers()) {
			if (polygon && polygon._map && typeof polygon._containsPoint === 'function') {
				let pt = polygon._map.latLngToLayerPoint(latlng);
				if (polygon._containsPoint(pt)) { target = polygon; break; }
			} else if (polygon.getBounds && polygon.getBounds().contains(latlng)) {
				target = polygon;
				break;
			}
		}
		if (target) this._selectPolygon(target);
	}

	cleanupPolygons() {
		this._cleanupPolygons();
		this.updateUI();
	}

	setIsolationMode(mode) {
		this._isolationMode = mode;
		if ( this._isolationMode && this._selectedPolygon && this._selectedPolygon._ylLayer !== this._userSelectedLayer )
			this._clearSelection();
		this.updateUI();
	}

	updateToolbarButtons() {
		if (!this._ui.buttons || !this._ui.buttons.freeform) return;
		let hasLayer = this._hasLayerContext() && this._canEdit(true);
		if (!hasLayer && this._polygonEditorViewCommand.startsWith('add_')) {
			if (this._ui.viewer && this._ui.viewer.editTools && this._ui.viewer.editTools.drawing())
				this._ui.viewer.editTools.stopDrawing();
			this._polygonEditorViewCommand = '';
			this.setPlaceFirstAnchorMode(false);
		}
		this._ui.buttons.freeform.ui.toggleClass('active', this._polygonEditorViewCommand.startsWith('add_freeform'));
		this._ui.buttons.freehand.ui.toggleClass('active', this._polygonEditorViewCommand === 'add_free');
		this._ui.buttons.smart.ui.toggleClass('active', this._polygonEditorViewCommand === 'add_smart');
		this._ui.buttons.rectangle.ui.toggleClass('active', this._polygonEditorViewCommand === 'add_rectangle');
		this._ui.buttons.circle.ui.toggleClass('active', this._polygonEditorViewCommand === 'add_circle');
		this._ui.buttons.arrow.ui.toggleClass('active', this._polygonEditorViewCommand === 'add_arrow');
		this._ui.buttons.isolation.ui.toggleClass('active', this._isolationMode);

		this._ui.buttons.freeform.setEnabled(hasLayer);
		this._ui.buttons.freehand.setEnabled(hasLayer);
		this._ui.buttons.smart.setEnabled(hasLayer);
		this._ui.buttons.rectangle.setEnabled(hasLayer);
		this._ui.buttons.circle.setEnabled(hasLayer);
		this._ui.buttons.arrow.setEnabled(hasLayer);
		this._ui.buttons.isolation.setEnabled(Array.isArray(this._layers) && this._layers.length > 0);

		if (this._polygonEditorViewCommand !== 'add_smart' || !hasLayer) this._clearSmartPreview();
	}

	hasPolygonChanges(layer) {
		return this._hasPolygonChanges(layer);
	}

	syncPolygonChanges(layer) {
		this._syncPolygonChanges(layer);
	}

	getPolygonModelForSave(layer) {
		if (!layer || !this._hasPolygonChanges(layer)) return layer ? layer.polygons : '';
		return this._serializeLayerPolygons(layer);
	}

	markPolygonChangesSaved(layer, polygonModel) {
		if (!layer) return;
		// Geometry can still be edited while the request is in flight. Keep those
		// display shapes pending, but advance Reset's baseline to the accepted bytes.
		let currentModel = this.getPolygonModelForSave(layer);
		layer.polygons = typeof polygonModel === 'string' ? polygonModel : '';
		if (currentModel === layer.polygons) this._clearLayerDirty(layer);
		else this._markLayerDirty(layer);
	}

	resetPolygonChanges(layer) {
		void this.discardAssistance(layer, 'draft_reset');
		let drawingLayer = this._drawingPolygon ? (this._drawingPolygon._ylLayer || this._drawingPolygon.model) : null;
		if ((!layer || drawingLayer === layer) && this._ui.viewer && this._ui.viewer.editTools && this._ui.viewer.editTools.drawing()) {
			this._ui.viewer.editTools.stopDrawing();
		}
		if (this._freehandDrawing && (!layer || this._freehandDrawing.layer === layer)) {
			let freehandLayer = this._freehandDrawing.layer;
			let group = this._getLayerGroup(freehandLayer);
			let polyline = this._freehandDrawing.polyline;
			if (group && polyline) group.removeLayer(polyline);
			if (this._selectedPolygon === polyline) this._clearSelection();
			this._freehandDrawing = null;
			if (this._ui.viewer && this._ui.viewer.dragging) this._ui.viewer.dragging.enable();
			this._notifyPendingChangesUpdated(freehandLayer);
		}
		this._resetLayerPolygons(layer);
	}

	_attachEventListeners() {
		let polygoneditor = this;

		if (this._ui.buttons.freeform) {
			this._ui.buttons.freeform.ui.on('click', function(e) { e.preventDefault(); polygoneditor._toggleToolbarAddAction('ADD_FREEFORM'); });
			this._ui.buttons.freehand.ui.on('click', function(e) { e.preventDefault(); polygoneditor._toggleToolbarAddAction('ADD_FREE'); });
			this._ui.buttons.smart.ui.on('click', function(e) { e.preventDefault(); polygoneditor._toggleToolbarAddAction('ADD_SMART'); });
			this._ui.buttons.rectangle.ui.on('click', function(e) { e.preventDefault(); polygoneditor._toggleToolbarAddAction('ADD_RECTANGLE'); });
			this._ui.buttons.circle.ui.on('click', function(e) { e.preventDefault(); polygoneditor._toggleToolbarAddAction('ADD_CIRCLE'); });
			this._ui.buttons.arrow.ui.on('click', function(e) { e.preventDefault(); polygoneditor._toggleToolbarAddAction('ADD_ARROW'); });
			this._ui.buttons.isolation.ui.on('click', function(e) { e.preventDefault(); polygoneditor.setIsolationMode(!polygoneditor._isolationMode); });
		}

		this._ui.viewer.on('click', function(e) { polygoneditor._handleMapClick(e); });
		this._ui.viewer.on('contextmenu', function(e) {
			// If the event originated from a layer (e.g. polygon), let the layer handler decide.
			if (e && e.sourceTarget && e.sourceTarget !== polygoneditor._ui.viewer) return;
			if (e && e.propagatedFrom && e.propagatedFrom !== polygoneditor._ui.viewer) return;
			if (e && e.originalEvent) {
				let target = e.originalEvent.target;
				if (target && $(target).closest('.leaflet-interactive').length) return;
			}
			polygoneditor._clearSelection();
			polygoneditor._showContextMenu(e);
		});
		this._ui.viewer.on('mousedown', function(e) { polygoneditor._handleFreehandStart(e); });
		this._ui.viewer.on('mousemove', function(e) { polygoneditor._handleViewerMouseMove(e); });
		this._ui.viewer.on('mouseout', function() { polygoneditor._handleViewerMouseOut(); });
		this._ui.viewer.on('mouseup', function(e) { polygoneditor._handleFreehandEnd(e); });

		this._ui.viewer.on('editable:created', function(e) { polygoneditor._handleEditableCreated(e); });
		this._ui.viewer.on('editable:drawing:commit', function(e) { polygoneditor._handleDrawingCommit(e); });
		this._ui.viewer.on('editable:drawing:cancel', function(e) { polygoneditor._handleDrawingCancel(e); });
		this._ui.viewer.on('editable:drawing:click', function(e) { polygoneditor._handleDrawingClick(e); });
		this._ui.viewer.on('editable:vertex:click', function(e) { polygoneditor._handleVertexClick(e); });
		this._ui.viewer.on('editable:vertex:new', function(e) { polygoneditor._handleVertexNew(e); });
		this._ui.viewer.on('editable:vertex:mouseover', function(e) { polygoneditor._handleVertexMouseOver(e); });
		this._ui.viewer.on('editable:vertex:mouseout', function(e) { polygoneditor._handleVertexMouseOut(e); });
		this._ui.viewer.on('editable:vertex:dragstart', function(e) { polygoneditor._handleVertexDragStart(e); });
		this._ui.viewer.on('editable:vertex:drag', function(e) { polygoneditor._handleVertexDrag(e); });
		this._ui.viewer.on('editable:vertex:dragend', function(e) { polygoneditor._handleVertexDragEnd(e); });

		this._ui.panel.on('mousedown', function() { polygoneditor._hasFocus = true; });
		$(document).on('mousedown' + this._eventNamespace, function(e) {
			if (!$(e.target).closest(polygoneditor._ui.panel).length) polygoneditor._hasFocus = false;
		});
		$(document).on('keydown' + this._eventNamespace, function(e) { polygoneditor._handleKeyDown(e); });
		$(document).on('click' + this._eventNamespace, function(e) {
			if (polygoneditor._ui.contextMenu && !$(e.target).closest('.yl-context-menu').length) polygoneditor._hideContextMenu();
		});
	}

	async _handleMapClick(e) {
		if (!e || !e.latlng) return;
		// Clamp click position to image bounds
		let clampedLatLng = this._clampLatLngToImageBounds(e.latlng);
		this._lastViewerLatLng = clampedLatLng;
		this._posX = clampedLatLng.lng;
		this._posY = clampedLatLng.lat;
		let currentCommand = this._polygonEditorViewCommand;
		if (!currentCommand) return;
		let targetLayer = this._userSelectedLayer;
		if (currentCommand.startsWith('add_')) {
			targetLayer = await this._ensureDrawingLayer();
			if (!targetLayer) return;
		}
		if (currentCommand === 'add_freeform') {
			if (!this._ui.viewer.editTools) return;
			if (!this._ui.viewer.editTools.drawing()) {
				this._addFreeFormPolygon(targetLayer, clampedLatLng);
				this.setPlaceFirstAnchorMode(false);
			}
			return;
		}
		if (currentCommand === 'add_rectangle') {
			this._addRectanglePolygon(targetLayer, clampedLatLng);
			this._clearPendingDrawingCommand(false);
			return;
		}
		if (currentCommand === 'add_circle') {
			this._addCirclePolygon(targetLayer, clampedLatLng);
			this._clearPendingDrawingCommand(false);
			return;
		}
		if (currentCommand === 'add_arrow') {
			this._addArrowPolygon(targetLayer, clampedLatLng);
			this._clearPendingDrawingCommand(false);
			return;
		}
		if (currentCommand === 'add_smart') {
			this.updateToolbarButtons();
			try {
				let success = await this._addSmartSelectPolygon(targetLayer, clampedLatLng);
				if (!success) {
					this.updateToolbarButtons();
					return;
				}
				if (success !== 'review') this._clearPendingDrawingCommand(false);
				return;
			} finally {
				this.updateToolbarButtons();
			}
		}
	}

	_handleViewerMouseMove(e) {
		if (!e || !e.latlng) return;
		let clampedLatLng = this._clampLatLngToImageBounds(e.latlng);
		this._lastViewerLatLng = clampedLatLng;
		this._posX = clampedLatLng.lng;
		this._posY = clampedLatLng.lat;
		if (this._polygonEditorViewCommand === 'add_smart') this._scheduleSmartPreview(clampedLatLng);
		this._handleFreehandMove(e, clampedLatLng);
	}

	_handleViewerMouseOut() {
		this._lastViewerLatLng = null;
		this._clearSmartPreview();
	}

	_handleEditableCreated(e) {
		if (!e || !e.layer) return;
		if (!this._pendingNewPolygonLayer) return;
		let layer = this._pendingNewPolygonLayer;
		let type = this._pendingNewPolygonType || 'F';
		this._registerPolygon(e.layer, layer, type);
		this._addPolygonToLayerGroup(layer, e.layer);
		this._pendingNewPolygonLayer = null;
		this._pendingNewPolygonType = null;
		this._notifyPendingChangesUpdated(layer);
	}

	_handleDrawingCommit(e) {
		if (!this._drawingPolygon) return;
		if (e && e.layer && e.layer !== this._drawingPolygon) return;
		let target = this._drawingPolygon;
		let layer = target ? (target._ylLayer || target.model) : null;
		let latlngs = this._getPolygonLatLngs(target);
		latlngs = latlngs.map((latlng) => this._clampLatLngToImageBounds(latlng));
		if (target.setLatLngs) {
			target.setLatLngs(latlngs);
			if (target.redraw) target.redraw();
			if (target.editor && target.editor.reset) target.editor.reset();
		}
		if (latlngs.length < 3) {
			this._drawingPolygon = null;
			this._clearPendingDrawingCommand(false);
			this._notifyPendingChangesUpdated(layer);
			return;
		}
		if (this._isOpenPolygonPath(target)) {
			let group = this._getLayerGroup(layer);
			this._drawingPolygon = null;
			if (group && layer) {
				let polygon = this._createPolygonLayer(latlngs, layer, target._ylType || 'F');
				this._replaceLayerPolygon(group, target, polygon);
				this._selectPolygon(polygon);
			}
			if (layer) this._markLayerDirty(layer);
			this._clearPendingDrawingCommand(false);
			this._notifyPendingChangesUpdated(layer);
			return;
		}
		this._drawingPolygon = null;
		if (layer) this._markLayerDirty(layer);
		this._clearPendingDrawingCommand(false);
		this._notifyPendingChangesUpdated(layer);
	}

	_handleDrawingCancel() {
		let pendingLayer = this._pendingNewPolygonLayer;
		let drawingLayer = this._drawingPolygon ? (this._drawingPolygon._ylLayer || this._drawingPolygon.model) : null;
		this._pendingNewPolygonLayer = null;
		this._pendingNewPolygonType = null;
		this._drawingPolygon = null;
		this._clearPendingDrawingCommand(false);
		this._notifyPendingChangesUpdated(pendingLayer || drawingLayer);
	}

	_handleDrawingClick(e) {
		if (!this._drawingPolygon) return;
		if (!e || !e.latlng) return;
		let clampedLatLng = this._clampLatLngToImageBounds(e.latlng);
		if (clampedLatLng.lat !== e.latlng.lat || clampedLatLng.lng !== e.latlng.lng) {
			e.latlng = clampedLatLng;
		}
	}

	_getLayerForVertex(vertex) {
		if (!vertex || !vertex.editor || !vertex.editor.feature) return null;
		let feature = vertex.editor.feature;
		return feature._ylLayer || feature.model || null;
	}

	_isEndpointVertex(vertex) {
		if (!vertex || typeof vertex.getIndex !== 'function' || typeof vertex.getLastIndex !== 'function') return false;
		let index = vertex.getIndex();
		return index === 0 || index === vertex.getLastIndex();
	}

	_getOpenPathContinuationDirection(vertex) {
		if (!vertex || typeof vertex.getIndex !== 'function') return 'forward';
		return vertex.getIndex() === 0 ? 'backward' : 'forward';
	}

	_continueOpenPathEditing(feature, direction = 'forward') {
		if (!this._isOpenPolygonPath(feature)) return false;
		if (!feature.editor && feature.enableEdit) feature.enableEdit();
		if (!feature.editor) return false;
		if (!(feature.editor.drawing && feature.editor.drawing())) {
			if (direction === 'backward' && typeof feature.editor.continueBackward === 'function')
				feature.editor.continueBackward();
			else if (typeof feature.editor.continueForward === 'function')
				feature.editor.continueForward();
			else if (typeof feature.editor.startDrawing === 'function')
				feature.editor.startDrawing();
		}
		this._drawingPolygon = feature;
		this._hoverPolygon = feature;
		this.setPlaceFirstAnchorMode(false);
		this._applyCursorMode();
		this._refreshSelectionHighlights();
		return true;
	}

	_setVertexHover(vertex, hovered) {
		if (!vertex || !vertex._icon) return;
		if (hovered) vertex._icon.classList.add('yl-vertex-hover');
		else vertex._icon.classList.remove('yl-vertex-hover');
	}

	_handleVertexClick(e) {
		if (!e || !e.vertex) return;
		let feature = e.vertex.editor ? e.vertex.editor.feature : null;
		if (!this._isOpenPolygonPath(feature) || !this._isPolygonPointEditable(feature)) return;
		if (!this._isEndpointVertex(e.vertex)) return;
		if (feature.editor && feature.editor.drawing && feature.editor.drawing()) {
			if (typeof e.cancel === 'function') e.cancel();
			else e._cancelled = true;
			if (typeof feature.editor.commitDrawing === 'function') feature.editor.commitDrawing(e);
			return;
		}
		if (typeof e.cancel === 'function') e.cancel();
		else e._cancelled = true;
		let direction = this._getOpenPathContinuationDirection(e.vertex);
		if (!this._continueOpenPathEditing(feature, direction)) return;
		this._selectPolygon(feature);
	}

	_handleVertexNew(e) {
		if (!e || !e.vertex) return;
		if (e.vertex.getLatLng) {
			let currentLatLng = e.vertex.getLatLng();
			if (currentLatLng) {
				let clampedLatLng = this._clampLatLngToImageBounds(currentLatLng);
				if (clampedLatLng.lat !== currentLatLng.lat || clampedLatLng.lng !== currentLatLng.lng) {
					e.vertex.setLatLng(clampedLatLng);
				}
			}
		}
		let layer = this._getLayerForVertex(e.vertex);
		if (layer) this._markLayerDirty(layer);
		let feature = e.vertex.editor ? e.vertex.editor.feature : null;
		if (e.vertex._icon) {
			if (feature === this._selectedPolygon)
				e.vertex._icon.classList.add('yl-vertex-selected');
			else if (feature === this._activePolygon)
				e.vertex._icon.classList.add('yl-vertex-active');
		}
	}

	_handleVertexMouseOver(e) {
		if (!e || !e.vertex) return;
		this._setVertexHover(e.vertex, true);
		let feature = e.vertex.editor ? e.vertex.editor.feature : null;
		if (feature && this._isPolygonPointEditable(feature)) {
			let index = e.vertex.getIndex ? e.vertex.getIndex() : -1;
			if (this._isOpenPolygonPath(feature) && this._isEndpointVertex(e.vertex)) {
				let direction = this._getOpenPathContinuationDirection(e.vertex);
				let isDrawing = feature.editor && feature.editor.drawing && feature.editor.drawing();
				let drawingDirection = feature.editor ? feature.editor._drawing : null;
				if (!isDrawing || (direction === 'backward' ? drawingDirection === L.Editable.BACKWARD : drawingDirection === L.Editable.FORWARD))
					this._cursorOverride = 'close';
				else
					this._cursorOverride = 'remove';
			} else if (this._isOpenPolygonPath(feature) && index >= 0) {
				this._cursorOverride = 'add';
			} else {
				this._cursorOverride = 'remove';
			}
			this._applyCursorMode();
		}
		if (feature) this._activePolygon = feature;
	}

	_handleVertexMouseOut(e) {
		if (!e || !e.vertex) return;
		this._setVertexHover(e.vertex, false);
		if (this._cursorOverride) {
			this._cursorOverride = null;
			this._applyCursorMode();
		}
		let feature = e.vertex.editor ? e.vertex.editor.feature : null;
		if (feature && this._activePolygon === feature && this._selectedPolygon !== feature)
			this._activePolygon = null;
	}

	_handleVertexDragStart(e) {
		if (!e || !e.vertex) return;
		// Store the original position in case we need to revert
		if (e.vertex && e.vertex.getLatLng) {
			e.vertex._ylOriginalLatLng = e.vertex.getLatLng();
		}
	}

	_handleVertexDrag(e) {
		if (!e || !e.vertex) return;
		let vertex = e.vertex;
		let currentLatLng = vertex.getLatLng ? vertex.getLatLng() : null;
		if (!currentLatLng) return;
		
		// Clamp the vertex position to image bounds
		let clampedLatLng = this._clampLatLngToImageBounds(currentLatLng);
		
		// Update vertex position if it was outside bounds
		if (clampedLatLng.lat !== currentLatLng.lat || clampedLatLng.lng !== currentLatLng.lng) {
			vertex.setLatLng(clampedLatLng);
		}
		let feature = vertex.editor ? vertex.editor.feature : null;
		if (feature && this._selectedPolygon === feature) this._updateSelectionOverlay();
	}

	_handleVertexDragEnd(e) {
		if (!e || !e.vertex) return;
		// Clean up the original position reference
		if (e.vertex) delete e.vertex._ylOriginalLatLng;
	}

	async _handleFreehandStart(e) {
		if (this._polygonEditorViewCommand !== 'add_free') return;
		if (!e || !e.latlng) return;
		if (e.originalEvent && e.originalEvent.button !== 0) return;
		let targetLayer = await this._ensureDrawingLayer();
		if (!targetLayer) return;
		this._addFreehandPolygon(targetLayer, e.latlng);
		this._clearPendingDrawingCommand(false);
	}

	_handleFreehandMove(e, clampedLatLng = null) {
		if (!this._freehandDrawing || !e || !e.latlng) return;
		let last = this._freehandDrawing.lastLatLng;
		let nextLatLng = clampedLatLng || this._clampLatLngToImageBounds(e.latlng);
		if (this._ui.viewer.distance(last, nextLatLng) < 2) return;
		// Clamp the freehand point to image bounds
		this._freehandDrawing.polyline.addLatLng(nextLatLng);
		this._freehandDrawing.lastLatLng = nextLatLng;
	}

	_handleFreehandEnd() {
		if (!this._freehandDrawing) return;
		let polyline = this._freehandDrawing.polyline;
		let layer = this._freehandDrawing.layer;
		this._freehandDrawing = null;
		if (this._ui.viewer.dragging) this._ui.viewer.dragging.enable();
		if (polyline && layer) {
			let group = this._getLayerGroup(layer);
			let latlngs = this._getPolygonLatLngs(polyline);
			latlngs = this._simplifyFreehandLatLngs(latlngs);
			let changed = false;
			if (!group) {
				this._clearSelection();
			} else if (latlngs.length < 3) {
				group.removeLayer(polyline);
				if (this._selectedPolygon === polyline) this._clearSelection();
			} else {
				let polygon = this._createPolygonLayer(latlngs, layer, polyline._ylType || 'F');
				this._replaceLayerPolygon(group, polyline, polygon);
				this._selectPolygon(polygon);
				changed = true;
			}
			if (changed) this._markLayerDirty(layer);
		}
		this._notifyPendingChangesUpdated(layer);
	}

	_handleKeyDown(e) {
		if (!this._ui.panel || !this._ui.panel.is(':visible')) return;
		if (e.key === 'Escape' && this._smartReview && !this._isTextInputFocused(e)) {
			void this._discardSmartSuggestion('user_rejected');
			e.preventDefault();
			return;
		}
		if (!this._hasFocus) return;
		if (!this._selectedPolygon) return;
		if (this._isTextInputFocused(e)) return;
		let offsets = {
			ArrowLeft: [-1, 0],
			ArrowRight: [1, 0],
			ArrowUp: [0, -1],
			ArrowDown: [0, 1]
		};
		if (offsets[e.key] && this._canEdit(true)) {
			let step = e.shiftKey ? 10 : 1;
			let offset = offsets[e.key];
			if (this._movePolygonBy(this._selectedPolygon, offset[0] * step, offset[1] * step)) {
				let layer = this._selectedPolygon._ylLayer || this._selectedPolygon.model;
				this._markLayerDirty(layer);
				this._updateSelectionOverlay();
				e.preventDefault();
			}
			return;
		}
		if (e.key === 'Backspace' || e.key === 'Delete') {
			this._deleteSelectedPolygon();
			e.preventDefault();
		}
	}

	_isTextInputFocused(e) {
		let target = e ? (e.target || document.activeElement) : document.activeElement;
		if (!target) return false;
		let tag = target.tagName ? target.tagName.toLowerCase() : '';
		if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
		if (target.isContentEditable) return true;
		return false;
	}

	_initContextMenu() {
		let polygoneditor = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				if (action) polygoneditor._handleMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};

		this._ui.contextMenuItems.layerInfo = this._ui.contextMenu.addItem('', null, {disabled: true});
		this._ui.contextMenuItems.switchLayer = this._ui.contextMenu.addItem('', null);
		this._ui.contextMenuItems.sepLayer = this._ui.contextMenu.addSeparator();
		let submenu = this._ui.contextMenu.addSubmenu('', {html: '<span class="yl-context-icon yl-context-icon-colorbar"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.newPolygon = submenu.wrapper;
		this._ui.contextMenuItems.newPolygonToggle = submenu.toggle;
		this._ui.contextMenuItems.newPolygonLabel = submenu.toggle.find('.yl-context-label');
		this._ui.contextMenuItems.newPolygonIcon = submenu.toggle.find('.yl-context-icon');
		this._ui.contextMenuItems.newPolygonMenu = submenu.menu;
		this._ui.contextMenuItems.toFreeDesign = this._ui.contextMenu.addItem('', null);
		this._ui.contextMenuItems.openPath = this._ui.contextMenu.addCheckItem('', null);
		this._ui.contextMenuItems.sepNewPolygon = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.copy = this._ui.contextMenu.addItem('', null, {html: '<span class="yl-context-icon yl-context-icon-copy"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.copyLabel = this._ui.contextMenuItems.copy.find('.yl-context-label');
		this._ui.contextMenuItems.paste = this._ui.contextMenu.addItem('', null, {html: '<span class="yl-context-icon yl-context-icon-paste"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.pasteLabel = this._ui.contextMenuItems.paste.find('.yl-context-label');
		this._ui.contextMenuItems.sepClipboard = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.addToLibrary = this._ui.contextMenu.addItem('', null);
		this._ui.contextMenuItems.sepLibrary = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.discardLayer = this._ui.contextMenu.addItem('', null, {html: '<span class="yl-context-icon yl-context-icon-colorbar"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.discardLayerLabel = this._ui.contextMenuItems.discardLayer.find('.yl-context-label');
		this._ui.contextMenuItems.discardLayerIcon = this._ui.contextMenuItems.discardLayer.find('.yl-context-icon');
		this._ui.contextMenuItems.discardAll = this._ui.contextMenu.addItem('', null);
		this._ui.contextMenuItems.sepDiscard = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.deletePolygon = this._ui.contextMenu.addItem('', null);
		this._ui.contextMenuItems.noLayers = this._ui.contextMenu.addItem('', null, {disabled: true});
		this._ui.contextMenuItems.newLayer = this._ui.contextMenu.addItem('', null);

		this._ui.contextMenu.register();
	}

	_rebuildNewPolygonMenu() {
		let menu = this._ui.contextMenuItems.newPolygonMenu;
		menu.empty();
		let hasLayerContext = this._hasLayerContext();
		let addItem = (label, action) => {
			let item = $('<button type="button" class="dropdown-item"></button>');
			item.text(label);
			item.data('action', action);
			item.toggleClass('disabled', !hasLayerContext);
			item.prop('disabled', !hasLayerContext);
			menu.append(item);
		};
		let addLibraryItem = (label, action, model) => {
			let item = $('<button type="button" class="dropdown-item yl-context-library-item"></button>');
			item.attr('title', t('polygons.libraryItem', {label}));
			item.attr('aria-label', t('polygons.libraryItem', {label}));
			item.append(this._createPolygonPreviewElement(model));
			let text = $('<span class="yl-context-library-index"></span>');
			text.text(label);
			item.append(text);
			item.data('action', action);
			item.toggleClass('disabled', !hasLayerContext);
			item.prop('disabled', !hasLayerContext);
			menu.append(item);
		};
		addItem(t('polygons.freeShape'), 'ADD_FREEFORM');
		addItem(t('polygons.rectangle'), 'ADD_RECTANGLE');
		addItem(t('polygons.circle'), 'ADD_CIRCLE');
		addItem(t('polygons.arrow'), 'ADD_ARROW');
		addItem(t('polygons.freehandShort'), 'ADD_FREE');
		menu.append($('<div class="dropdown-divider"></div>'));
		if (this._projectPolygons && this._projectPolygons.length > 0) {
			for (let i = 0; i < this._projectPolygons.length; i++) {
				addLibraryItem(''+(i + 1), 'ADD_LIB_'+i, this._projectPolygons[i]);
			}
		} else {
			let item = $('<button type="button" class="dropdown-item disabled"></button>');
			item.text(t('polygons.libraryEmpty'));
			menu.append(item);
		}
	}

	_setMenuItemEnabled(item, enabled) {
		if (!item) return;
		item.toggleClass('disabled', !enabled);
		item.prop('disabled', !enabled);
	}

	_setMenuColorIcon(icon, layer) {
		if (!icon || icon.length === 0) return;
		if (layer) icon.css('background-color', 'rgb(' + layer.red + ',' + layer.green + ',' + layer.blue + ')');
		else icon.css('background-color', 'transparent');
	}

	_updateContextMenuState() {
		let hasLayers = this._layers.length > 0;
		let activePolygon = this._selectedPolygon || this._activePolygon;
		let activeLayer = this.getActiveLayer();
		let userLayer = this._userSelectedLayer;
		let hasUserLayer = !!userLayer;
		let hasLayerContext = this._hasLayerContext();
		let canSaveToLibrary = this._canEdit(true);

		this._ui.contextMenuItems.layerInfo.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.switchLayer.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.newPolygon.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.toFreeDesign.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.openPath.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.copy.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.paste.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.addToLibrary.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.discardLayer.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.discardAll.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.deletePolygon.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.sepLayer.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.sepNewPolygon.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.sepClipboard.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.sepLibrary.toggleClass('d-none', !hasLayers);
		this._ui.contextMenuItems.sepDiscard.toggleClass('d-none', !hasLayers);

		this._ui.contextMenuItems.noLayers.toggleClass('d-none', hasLayers);
		this._ui.contextMenuItems.newLayer.toggleClass('d-none', hasLayers);

		this._ui.contextMenuItems.layerInfo.text(t('polygons.selectedLayer', {title: '-'}));
		if (userLayer) {
			let record = MetadataHelper.getDefaultMetadataRecord(userLayer, this._defaultLanguage);
			let title = MetadataHelper.findValue('HIBase', 'title', record);
			if (!title || title.length === 0) title = userLayer.uuid ? userLayer.uuid : ('L' + userLayer.id);
			this._ui.contextMenuItems.layerInfo.text(t('polygons.selectedLayer', {title}));
		}

		this._ui.contextMenuItems.switchLayer.text(t('polygons.selectLayer'));
		this._setMenuItemEnabled(this._ui.contextMenuItems.switchLayer, false);
		if (activeLayer) {
			let record = MetadataHelper.getDefaultMetadataRecord(activeLayer, this._defaultLanguage);
			let title = MetadataHelper.findValue('HIBase', 'title', record);
			if (!title || title.length === 0) title = activeLayer.uuid ? activeLayer.uuid : ('L' + activeLayer.id);
			this._ui.contextMenuItems.switchLayer.text(t('polygons.selectNamedLayer', {title}));
			if (userLayer && activeLayer.id !== userLayer.id) this._setMenuItemEnabled(this._ui.contextMenuItems.switchLayer, true);
		}

		let type = activePolygon ? (activePolygon._ylType || 'F') : null;
		let isFree = (type === 'F');
		let isOpen = activePolygon && (activePolygon instanceof L.Polyline && !(activePolygon instanceof L.Polygon));
		let hasActive = !!activePolygon;

		this._ui.contextMenuItems.newPolygonLabel.text(t('polygons.new'));
		this._ui.contextMenuItems.newPolygon.toggleClass('disabled', !hasLayerContext);
		this._ui.contextMenuItems.newPolygonToggle.toggleClass('disabled', !hasLayerContext);
		this._setMenuColorIcon(this._ui.contextMenuItems.newPolygonIcon, userLayer);
		this._ui.contextMenuItems.toFreeDesign.text(t('polygons.toFreeform'));
		this._ui.contextMenuItems.openPath.find('.yl-context-label').text(t('polygons.extendPath'));
		this._ui.contextMenuItems.copyLabel.text(t('polygons.copy'));
		this._ui.contextMenuItems.pasteLabel.text(t('polygons.paste'));
		this._ui.contextMenuItems.addToLibrary.text(t('polygons.addToLibrary'));
		this._ui.contextMenuItems.discardLayerLabel.text(t('polygons.resetLayer'));
		this._ui.contextMenuItems.discardAll.text(t('polygons.resetAll'));
		this._ui.contextMenuItems.deletePolygon.text(t('polygons.delete'));
		this._ui.contextMenuItems.noLayers.text(t('polygons.noLayers'));
		this._ui.contextMenuItems.newLayer.text(t('layers.newEllipsis'));
		this._setMenuColorIcon(this._ui.contextMenuItems.discardLayerIcon, userLayer);

		this._ui.contextMenuItems.switchLayer.data('action', 'SWITCH_TO_ACTIVE_LAYER');
		this._ui.contextMenuItems.toFreeDesign.data('action', 'TO_FREE_DESIGN');
		this._ui.contextMenuItems.openPath.data('action', 'OPEN_PATH');
		this._ui.contextMenuItems.copy.data('action', 'COPY_CLIPBOARD');
		this._ui.contextMenuItems.paste.data('action', 'PASTE_CLIPBOARD');
		this._ui.contextMenuItems.addToLibrary.data('action', 'TO_LIBRARY');
		this._ui.contextMenuItems.discardLayer.data('action', 'DISCARD_LAYER_POLYGON_CHANGES');
		this._ui.contextMenuItems.discardAll.data('action', 'DISCARD_ALL_POLYGON_CHANGES');
		this._ui.contextMenuItems.deletePolygon.data('action', 'DELETE_POLYGON');
		this._ui.contextMenuItems.newLayer.data('action', 'add');

		this._setMenuItemEnabled(this._ui.contextMenuItems.copy, hasActive);
		this._setMenuItemEnabled(this._ui.contextMenuItems.deletePolygon, hasActive);
		this._setMenuItemEnabled(this._ui.contextMenuItems.paste, hasLayers && !!LayerPolygonEditorView._polygonClipboard);
		this._setMenuItemEnabled(this._ui.contextMenuItems.toFreeDesign, hasActive);
		this._setMenuItemEnabled(this._ui.contextMenuItems.discardLayer, hasUserLayer);
		this._setMenuItemEnabled(this._ui.contextMenuItems.discardAll, hasLayers);
		this._setMenuItemEnabled(this._ui.contextMenuItems.newLayer, true);

		this._setMenuItemEnabled(this._ui.contextMenuItems.addToLibrary, hasActive && isFree && canSaveToLibrary);
		this._ui.contextMenuItems.openPath.toggleClass('disabled', (!isFree || !hasActive));
		this._ui.contextMenuItems.openPath.toggleClass('checked', isOpen);
		this._ui.contextMenuItems.openPath.find('.yl-context-check').toggleClass('visible', isOpen);
		this._ui.contextMenuItems.toFreeDesign.toggleClass('d-none', !hasActive || isFree);
		this._ui.contextMenuItems.openPath.toggleClass('d-none', !hasActive || !isFree);
	}

	_showContextMenu(e) {
		if (!this._ui.contextMenu) return;
		this._rebuildNewPolygonMenu();
		this._updateContextMenuState();
		this._popupLatLng = e ? e.latlng : null;
		if (this._popupLatLng) {
			this._posX = this._popupLatLng.lng;
			this._posY = this._popupLatLng.lat;
		}
		let containerPoint = e && e.containerPoint ? e.containerPoint : null;
		let clientX = 0;
		let clientY = 0;
		if (e && e.originalEvent) {
			clientX = e.originalEvent.clientX;
			clientY = e.originalEvent.clientY;
		} else if (containerPoint) {
			let rect = this._ui.viewer.getContainer().getBoundingClientRect();
			clientX = rect.left + containerPoint.x;
			clientY = rect.top + containerPoint.y;
		}
		if ( typeof this._ui.contextMenu.showAt === 'function' ) this._ui.contextMenu.showAt(clientX, clientY);
		else {
			let menuElement = this._ui.contextMenu.ui ? this._ui.contextMenu.ui : this._ui.contextMenu;
			menuElement.css({left: clientX, top: clientY, display: 'block'});
		}
	}

	_hideContextMenu() {
		if ( this._ui.contextMenu && typeof this._ui.contextMenu.hide === 'function' ) this._ui.contextMenu.hide();
		else {
			let menuElement = this._ui.contextMenu ? (this._ui.contextMenu.ui ? this._ui.contextMenu.ui : this._ui.contextMenu) : null;
			if ( menuElement ) menuElement.hide();
		}
	}

	_handleMenuAction(action) {
		if (!action) return;
		if (action === 'SWITCH_TO_ACTIVE_LAYER') {
			let layer = this.getActiveLayer();
			if (layer) void Promise.resolve(this.emitIntent('layer-polygon:switch-to-layer', {layer: layer}));
			this._hideContextMenu();
			return;
		}
		if (action === 'DELETE_POLYGON') {
			this._deleteSelectedPolygon();
			this._hideContextMenu();
			return;
		}
		if (action === 'TO_FREE_DESIGN') {
			this._convertSelectedToFreeDesign();
			this._hideContextMenu();
			return;
		}
		if (action === 'OPEN_PATH') {
			this._toggleOpenPath();
			this._hideContextMenu();
			return;
		}
		if (action === 'COPY_CLIPBOARD') {
			if (this._selectedPolygon) LayerPolygonEditorView._polygonClipboard = this._serializePolygon(this._selectedPolygon);
			this._hideContextMenu();
			return;
		}
		if (action === 'PASTE_CLIPBOARD') {
			let model = LayerPolygonEditorView._polygonClipboard;
			if (model) {
				let targetLayer = this._userSelectedLayer;
				if (this._selectedPolygon) targetLayer = this.getActiveLayer() || targetLayer;
				if (targetLayer && this._popupLatLng) this._addLibraryPolygon(targetLayer, model, this._popupLatLng);
			}
			this._hideContextMenu();
			return;
		}
		if (action === 'TO_LIBRARY') {
			if (this._selectedPolygon) {
				let polygonModel = this._normalizePolygonModel(this._serializePolygon(this._selectedPolygon), 'U');
				void Promise.resolve(this.emitIntent('layer-polygon:persist-project-polygon', {
					polygonModel: polygonModel,
					layer: this.getActiveLayer() || this._userSelectedLayer,
					polygon: this._selectedPolygon
				}));
			}
			this._hideContextMenu();
			return;
		}
		if (action === 'DISCARD_LAYER_POLYGON_CHANGES') {
			if (this._userSelectedLayer) this._resetLayerPolygons(this._userSelectedLayer);
			this._hideContextMenu();
			return;
		}
		if (action === 'DISCARD_ALL_POLYGON_CHANGES') {
			for (let layer of this._layers) this._resetLayerPolygons(layer);
			this._hideContextMenu();
			return;
		}
		if (action === 'add') {
			void Promise.resolve(this.emitIntent('layer-polygon:layer-action', {action: action}));
			this._hideContextMenu();
			return;
		}
		if (action.startsWith('ADD_')) {
			if (!this._hasLayerContext()) {
				this._hideContextMenu();
				return;
			}
			if (this._getCommandForAddAction(action)) this._activateAddAction(action);
			else if (action.startsWith('ADD_LIB_')) {
				let index = parseInt(action.substring(8), 10);
				let targetLayer = this._userSelectedLayer || this.getActiveLayer();
				if (!Number.isNaN(index) && targetLayer && this._projectPolygons[index] && this._popupLatLng) {
					this._addLibraryPolygon(targetLayer, this._projectPolygons[index], this._popupLatLng, 'U');
				}
			}
			this._hideContextMenu();
			return;
		}
	}

	_deleteSelectedPolygon() {
		if (!this._selectedPolygon) return;
		let layer = this._selectedPolygon._ylLayer || this._selectedPolygon.model;
		let group = this._getLayerGroup(layer);
		if (group) group.removeLayer(this._selectedPolygon);
		this._clearSelection();
		if (layer) this._markLayerDirty(layer);
	}

	_convertSelectedToFreeDesign() {
		if (!this._selectedPolygon) return;
		let layer = this._selectedPolygon._ylLayer || this._selectedPolygon.model;
		let group = this._getLayerGroup(layer);
		if (!group) return;
		let latlngs = this._getPolygonLatLngs(this._selectedPolygon);
		if (this._selectedPolygon instanceof L.Polyline && !(this._selectedPolygon instanceof L.Polygon)) {
			let polygon = this._createPolygonLayer(latlngs, layer, 'F');
			this._replaceLayerPolygon(group, this._selectedPolygon, polygon);
			this._selectPolygon(polygon);
			this.updateUI();
		} else {
			this._selectedPolygon._ylType = 'F';
			if (this._isPolygonPointEditable(this._selectedPolygon)) {
				if (!this._selectedPolygon.editor && this._selectedPolygon.enableEdit) this._selectedPolygon.enableEdit();
			}
		}
		if (layer) this._markLayerDirty(layer);
		this.updateUI();
	}

	_toggleOpenPath() {
		if (!this._selectedPolygon) return;
		let layer = this._selectedPolygon._ylLayer || this._selectedPolygon.model;
		let group = this._getLayerGroup(layer);
		if (!group) return;
		let isOpen = this._isOpenPolygonPath(this._selectedPolygon);
		let latlngs = this._getPolygonLatLngs(this._selectedPolygon);
		if (!isOpen) {
			let polyline = L.polyline(latlngs, {
				weight: 1,
				color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')',
				opacity: 1
			});
			this._registerPolygon(polyline, layer, this._selectedPolygon._ylType || 'F');
			this._replaceLayerPolygon(group, this._selectedPolygon, polyline);
			this._continueOpenPathEditing(polyline, 'forward');
			this._selectPolygon(polyline);
		} else {
			let polygon = this._createPolygonLayer(latlngs, layer, this._selectedPolygon._ylType || 'F');
			this._replaceLayerPolygon(group, this._selectedPolygon, polygon);
			this._selectPolygon(polygon);
		}
	}
	
	fitUserSelectedLayer() {
		if ( !this._userSelectedLayer ) return;
		let ui = this._ui.dispLayers.get(this._userSelectedLayer);
		if (ui && ui._map) this._ui.viewer.fitBounds(ui.getBounds(),{padding:[20,20]});
	}
	
	setPreviewImage(image) {
		if ( !this._needsPreview ) return;
		if ( this._ui.image ) this._ui.image.remove();
		this._clearSmartPreview();
		this._clearSmartSelectCache();
		this._ui.panel.removeClass('loading');
		if ( image ) {
			this._ui.image = L.imageOverlay(image, this._ui.bounds).addTo(this._ui.viewer);
			// trigger full resolution loader
			void Promise.resolve(this.emitIntent('layer-polygon:load-hires-image'));
		} else {
			this._ui.panel.addClass('loaded');
			this._ui.panel.addClass('error');
			this._imageError = true;
		}
		this._needsPreview = false;
		this.sortLayerUI();
		this.updateUI();
	}
	
	setHiResImage(image) {
		if ( this._imageError ) return;
		this._ui.panel.removeClass('loading');
		this._clearSmartPreview();
		if ( image ) this._ui.image = L.imageOverlay(image, this._ui.bounds).addTo(this._ui.viewer);
		else {
			this._ui.panel.addClass('error');
			this._imageError = true;
		}
		this._clearSmartSelectCache();
		this._ui.panel.addClass('loaded');
		this._needsPreview = false;

		this.updateUI();
	}
		
	
	initComponents() {
		this._preferredWidth = 200;
		this._preferredHeight = 500;
		// panel
		this._ui.panelTemplate = '<div class="yllayereditor-polygoneditorwrapper"><div class="yllayereditor-polygoneditortools"></div><div class="yllayereditor-polygoneditorview loading"></div><section class="yl-smart-review" hidden role="region" aria-live="polite"><div class="yl-smart-review-heading"><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i><strong></strong></div><p class="yl-smart-review-copy"></p><div class="yl-smart-review-actions"><button type="button" class="btn btn-sm btn-primary yl-smart-review-use"></button><button type="button" class="btn btn-sm btn-outline-secondary yl-smart-review-reject"></button></div></section></div>';
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.tools = this._ui.panel.find('.yllayereditor-polygoneditortools');
		this._ui.smartReview = this._ui.panel.find('.yl-smart-review');
		this._ui.smartReviewTitle = this._ui.smartReview.find('.yl-smart-review-heading strong');
		this._ui.smartReviewCopy = this._ui.smartReview.find('.yl-smart-review-copy');
		this._ui.smartReviewUse = this._ui.smartReview.find('.yl-smart-review-use');
		this._ui.smartReviewReject = this._ui.smartReview.find('.yl-smart-review-reject');
		this._ui.smartReviewUse.on('click', () => void this._useSmartSuggestion());
		this._ui.smartReviewReject.on('click', () => void this._discardSmartSuggestion('user_rejected'));

		// tool buttons
		this._ui.buttons.freeform = new UIButton('polygoneditor-freeform');
		this._ui.buttons.freehand = new UIButton('polygoneditor-freehand');
		this._ui.buttons.smart = new UIButton('polygoneditor-smart');
		this._ui.buttons.rectangle = new UIButton('polygoneditor-rectangle');
		this._ui.buttons.circle = new UIButton('polygoneditor-circle');
		this._ui.buttons.arrow = new UIButton('polygoneditor-arrow');
		this._ui.buttons.isolation = new UIButton('polygoneditor-isolation');
		this._ui.tools.append(this._ui.buttons.freeform.ui);
		this._ui.tools.append(this._ui.buttons.freehand.ui);
		this._ui.tools.append(this._ui.buttons.smart.ui);
		this._ui.tools.append(this._ui.buttons.rectangle.ui);
		this._ui.tools.append(this._ui.buttons.circle.ui);
		this._ui.tools.append(this._ui.buttons.arrow.ui);
		this._ui.tools.append('<div class="ylpolygon-tools-separator"></div>');
		this._ui.tools.append(this._ui.buttons.isolation.ui);
		this._ui.tools.append('<div class="ylpolygon-tools-separator"></div>');
		this._ui.zoom = {};
		this._ui.zoom.container = $('<div class="ylpolygon-zoom-control"></div>');
		this._ui.zoom.plusLabel = $('<div class="ylpolygon-zoom-label ylpz-plus">+</div>');
		this._ui.zoom.minusLabel = $('<div class="ylpolygon-zoom-label ylpz-minus">-</div>');
		this._ui.zoom.slider = $('<input type="range" min="1" max="100" step="1" value="50" orient="vertical" class="ylpolygon-zoom-slider" />');
		this._ui.zoom.container.append(this._ui.zoom.plusLabel);
		this._ui.zoom.container.append(this._ui.zoom.slider);
		this._ui.zoom.container.append(this._ui.zoom.minusLabel);
		this._ui.tools.append(this._ui.zoom.container);
		
		// initialize viewer and controls
		this._ui.bounds = [[0,0],[this._height, this._width]];
		this._ui.viewer = L.map(this._ui.panel.find('.yllayereditor-polygoneditorview')[0], {
			minZoom: this._minimumScale,
			editable: true,
			maxZoom: 1.0,
			zoomSnap: 0.000001,
			zoomDelta: 0.25,
			// Yenda handles polygon arrow-key movement below. Leaflet's global
			// keyboard handler must not capture text-entry keys in metadata fields.
			keyboard: false,
			zoomControl: false,
			scrollWheelZoom: false,
			zoomAnimation: false,
			attributionControl: false,
			crs: L.CRS.Simple,
			center: [this._height, 0.0],
			zoom: 0.0,
		});
		this._ui.viewer.createPane('yl-selection-pane');
		if (this._ui.viewer.getPane('yl-selection-pane'))
			this._ui.viewer.getPane('yl-selection-pane').style.zIndex = 650;
		this._ui.viewer.createPane('yl-smart-preview-pane');
		if (this._ui.viewer.getPane('yl-smart-preview-pane'))
			this._ui.viewer.getPane('yl-smart-preview-pane').style.zIndex = 640;
		this._ui.viewer.createPane('yl-smart-review-pane');
		if (this._ui.viewer.getPane('yl-smart-review-pane'))
			this._ui.viewer.getPane('yl-smart-review-pane').style.zIndex = 675;
		this._ui.selectionLayer = L.layerGroup().addTo(this._ui.viewer);
		this._ui.smartPreviewLayer = L.layerGroup().addTo(this._ui.viewer);
		this._ui.smartReviewLayer = L.layerGroup().addTo(this._ui.viewer);
	this._ui.content.append($( this._ui.viewer.getContainer()).find('.leaflet-control-container') );
//		leaflet-control-container
		this._ui.viewer.setMaxBounds(this._ui.bounds);
		this._minimumScale = Math.min(400.0/this._width, 400.0/this._height);
		this._ui.viewer.setMinZoom(this._ui.viewer.getScaleZoom(this._minimumScale, 0.0));
		this._setZoomSliderValue(this._getZoomSliderValueForScale(1.0), false);
		this._ui.viewer.setZoom(this._ui.viewer.getScaleZoom(1.0, 0.0), {animate: false});

		// attach listeners
		let polygoneditor = this;
		if ( typeof(ResizeObserver) === 'function' ) {
			this._resizeObserver = new ResizeObserver(() => { polygoneditor.updateViewerUI(); });
			this._resizeObserver.observe(this._ui.viewer.getContainer());
		}
		this._ui.viewer.on('zoomend', function() { polygoneditor.updateZoomUI(); });
		this._ui.zoom.slider.on('input', function(e) { polygoneditor.stateChanged(e); });
		this._ui.zoom.slider.on('change', function(e) { polygoneditor.stateChanged(e); });
		if ( this._ui.viewer.getContainer() ) {
			this._ui.viewer.getContainer().addEventListener('wheel', function(e) { polygoneditor.mouseWheelMoved(e); }, {passive: false});
		}

		// loading control
		this._ui.loadingIndicator = L.control.custom({
			position: 'topleft',
			content : '<a title="Lade Daten..." class="text-primary"><i class="fas fa-spin fa-spinner"></i></a>',
			classes : 'leaflet-bar leaflet-control loadingindicator',
			style   : { margin: '10px', padding: '0px 0 0 0', cursor: 'grab' },
		}).addTo(this._ui.viewer);
		
		// toolbar
		this._ui.toolbarTemplate = '<div class="yllayereditor-polygoneditorview-info yltoolbar-info">&nbsp;<span class="zoom-label text-dark"></span>&nbsp;<span class="zoom-info text-dark"></span><span class="ylpolygon-move-hint text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.zoomLabel = this._ui.toolbarInfo.find('.zoom-label');
		this._ui.zoomInfo = this._ui.toolbarInfo.find('.zoom-info');
		this._ui.moveHint = this._ui.toolbarInfo.find('.ylpolygon-move-hint');
		this._ui.toolbar.append(this._ui.toolbarInfo);

		this._initContextMenu();

	}
	
	updateLanguage() {
		if (!this._ui.buttons || !this._ui.buttons.freeform) return;
		this.title = t('polygons.title');
		this._ui.buttons.freeform.ui.attr('title', t('polygons.freeform'));
		this._ui.buttons.freehand.ui.attr('title', t('polygons.freehand'));
		this._ui.buttons.smart.ui.attr('title', t('polygons.smart'));
		this._ui.buttons.rectangle.ui.attr('title', t('polygons.rectangle'));
		this._ui.buttons.circle.ui.attr('title', t('polygons.circle'));
		this._ui.buttons.arrow.ui.attr('title', t('polygons.arrow'));
		this._ui.buttons.isolation.ui.attr('title', t('polygons.isolation'));
		if (this._ui.zoomLabel) this._ui.zoomLabel.text(t('polygons.zoom'));
		if (this._ui.moveHint) this._ui.moveHint.text(t('polygons.moveHint')).attr('title', t('polygons.moveHint'));
		if (this._ui.viewer && this._ui.viewer.getContainer()) $(this._ui.viewer.getContainer()).find('.loadingindicator a').attr('title', t('polygons.loading'));
		if (this._ui.contextMenuItems) {
			this._rebuildNewPolygonMenu();
			this._updateContextMenuState();
		}
		this._renderSmartReview();
	}

	_setSmartReviewBusy(busy) {
		if (!this._ui.smartReview) return;
		this._ui.smartReview.attr('aria-busy', busy ? 'true' : 'false');
		this._ui.smartReviewUse.prop('disabled', !!busy);
		this._ui.smartReviewReject.prop('disabled', !!busy);
	}

	_renderSmartReview() {
		if (!this._ui.smartReview) return;
		if (this._smartReview) this._renderSmartReviewOverlay();
		else this._removeSmartReviewOverlay();
		let visible = !!this._smartReview || !!this._smartReviewError;
		this._ui.smartReview.prop('hidden', !visible);
		this._ui.smartReview.toggleClass('is-error', !!this._smartReviewError);
		this._ui.smartReviewTitle.text(this._smartReviewError ? t('polygons.assistance.failedTitle') : t('polygons.assistance.reviewTitle'));
		let errorKey = this._smartReviewError && this._smartReviewError.message === 'research_assistance_save_existing_changes_first'
			? 'polygons.assistance.saveExistingFirst'
			: 'polygons.assistance.failed';
		this._ui.smartReviewCopy.text(this._smartReviewError ? t(errorKey) : t('polygons.assistance.reviewCopy'));
		this._ui.smartReviewUse.text(t('polygons.assistance.use')).toggle(!!this._smartReview);
		this._ui.smartReviewReject.text(this._smartReviewError && !this._smartReview ? t('common.close') : t('polygons.assistance.reject'));
		this._ui.smartReview.attr('aria-label', this._ui.smartReviewTitle.text());
	}

	_renderSmartReviewFailure(error) {
		this._smartReviewError = error || true;
		this._renderSmartReview();
	}

	dispose() {
		void this._discardSmartSuggestion('component_closed');
		this._clearSmartPreview();
		this._removeSmartReviewOverlay();
		$(document).off(this._eventNamespace);
		if (this._resizeObserver) this._resizeObserver.disconnect();
		this._resizeObserver = null;
		if (this._smartSelectionTool) this._smartSelectionTool.dispose();
		if (this._ui.viewer) this._ui.viewer.remove();
	}
	
	updateUI() {
		this.updateZoomUI();
		// update layers
		for (let layer of this._layers) {
			let ui = this._ui.dispLayers.get(layer);
			if (ui) for (let item of ui.getLayers()) 
				if (item._map) {
					if (item.editor && !item.editor.drawing()) item.disableEdit();
					if (item.dragging) {
						item.dragging.disable();
						item.dragging._draggable = null;
					}
				}
		}
		let canEdit = this._canEdit(true);
		let ui = this._ui.dispLayers.get(this._userSelectedLayer);
		if (ui && canEdit) for (let item of ui.getLayers()) 
			if (item._map) {
				if (this._isPolygonPointEditable(item)) {
					if (!item.editor && item.enableEdit) item.enableEdit();
				} else if (item.editor && item.disableEdit) {
					item.disableEdit();
				}
				if (item.dragging) item.dragging.enable();
			}
		this._applyIsolationStyles();
		if (this._ui.moveHint) this._ui.moveHint.toggle(!!ui && canEdit);
		this.updateToolbarButtons();
		this._refreshSelectionHighlights();
		this._applyCursorMode();
		this._updateSelectionOverlay();
	}
	
	updateZoomUI() {
		let scale = Math.pow(2, this._ui.viewer.getZoom());
		this._scale = scale;
		if (this._ui.zoomInfo) this._ui.zoomInfo.text(Math.round(scale * 100) + ' %');
		else if (this._ui.zoomLabel) this._ui.zoomLabel.text(t('polygons.zoomValue', {value: Math.round(scale * 100)}));
		this._syncZoomSliderFromScale(scale);
	}

	_getZoomUnit() {
		let unit = (2.0 - this._minimumScale) / 100.0;
		if (!Number.isFinite(unit) || unit === 0) return 0;
		return unit;
	}

	_getZoomSliderValueForScale(scale) {
		let unit = this._getZoomUnit();
		if (unit === 0) return 100;
		let value = Math.round((scale - this._minimumScale) / unit);
		return Math.min(100, Math.max(1, value));
	}

	_syncZoomSliderFromScale(scale) {
		if (!this._ui.zoom || !this._ui.zoom.slider) return;
		if (this._syncingZoomSlider) return;
		let value = this._getZoomSliderValueForScale(scale);
		this._syncingZoomSlider = true;
		this._ui.zoom.slider.val(value);
		this._syncingZoomSlider = false;
	}

	_setZoomSliderValue(value, apply = true) {
		if (!this._ui.zoom || !this._ui.zoom.slider) return;
		let next = Math.min(100, Math.max(1, value));
		this._syncingZoomSlider = true;
		this._ui.zoom.slider.val(next);
		this._syncingZoomSlider = false;
		if (apply) this._applyZoomSliderValue(next);
	}

	_applyZoomSliderValue(value) {
		let unit = this._getZoomUnit();
		if (unit === 0) return;
		let newScale = unit * value + this._minimumScale;
		if (newScale === this._scale) return;
		let zoom = this._ui.viewer.getScaleZoom(newScale, 0.0);
		let center = this._ui.viewer.getCenter();
		this._scale = newScale;
		this._ui.viewer.setZoom(zoom, {animate: false});
		this._ui.viewer.panTo(center, {animate: false});
	}

	/**
	 * handle zoom slider change events (Java: stateChanged)
	 */
	stateChanged(e) {
		if (!this._ui.zoom || !this._ui.zoom.slider) return;
		if (this._syncingZoomSlider) return;
		let value = parseInt(this._ui.zoom.slider.val(), 10);
		if (Number.isNaN(value)) return;
		this._applyZoomSliderValue(value);
	}

	/**
	 * mouse wheel event: adjust zoom slider (Java: mouseWheelMoved)
	 */
	mouseWheelMoved(e) {
		if (!this._ui.zoom || !this._ui.zoom.slider) return;
		let event = e && e.preventDefault ? e : (e && e.originalEvent ? e.originalEvent : null);
		if (event && event.preventDefault) event.preventDefault();
		if (event && event.stopPropagation) event.stopPropagation();
		let delta = 0;
		if (event && typeof event.deltaY === 'number') delta = event.deltaY;
		else if (event && typeof event.wheelDelta === 'number') delta = -event.wheelDelta;
		if (delta === 0) return;
		let step = delta > 0 ? 1 : -1;
		let current = parseInt(this._ui.zoom.slider.val(), 10);
		if (Number.isNaN(current)) current = 1;
		this._setZoomSliderValue(current + step, true);
	}
	
	updateViewerUI() {
		if ( this._ui.panel.is(":visible") ) this._ui.viewer.stop().invalidateSize(false);
		// .fitBounds(this._ui.bounds,{animate:false, duration: 0.0}).panTo([0,0],{animate:false, duration: 0.0});
	}

}
