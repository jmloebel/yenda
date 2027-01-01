import YLView from '../model/YLView.js';
import MetadataHelper from '../util/MetadataHelper.js';
import YLContextMenu from './YLContextMenu.js';

export function closeDelayedLayerTooltip(layer, leaflet) {
	if ( !layer || !layer._tooltip ) return layer;

	let tooltip = layer._tooltip;
	layer.closeTooltip();
	if ( tooltip.options.interactive && tooltip._container ) {
		leaflet.DomUtil.removeClass(tooltip._container, 'leaflet-clickable');
		layer.removeInteractiveTarget(tooltip._container);
	}
	return layer;
}

/**
 * @author Jens-Martin Loebel
 */
export default class LayerViewerControl {



	constructor(defLang = null) {
		this._defLang = defLang;
		this._intentHandler = null;
		this._needsPreview = false;
		this._displayLayers = false;
		this._layers = [];
		this._view = null;
		this._activeLayer = null;
		this._selectedLayer = null;
		this._image = null;
		this._curScale = 1.0;
		this._contextMenuOpen = false;

		this._ui = {};
		this.initComponents();
	}

	setIntentHandler(handler) {
		this._intentHandler = handler;
	}

	setDefaultLanguage(defLang) {
		this._defLang = defLang;
	}

	_emitIntent(intent, payload = {}) {
		if ( typeof this._intentHandler !== 'function' ) return undefined;
		return this._intentHandler(intent, payload);
	}

	_canEdit(silent = true) {
		return this._emitIntent('layer-viewer:can-edit', {silent, view: this._view, layer: this._selectedLayer || this._activeLayer}) === true;
	}

	setPreviewImage(view, image) {
		if ( !this._view || !view || !(view instanceof YLView) || !image || !this._needsPreview ) return;
		if ( view.id != this._view.id ) return;
		if ( this._ui.image ) this._ui.image.remove();
		this._ui.image = L.imageOverlay(image, this._ui.bounds).addTo(this._ui.viewer);
		this._needsPreview = false;
		this._displayLayers = true;
		this.updateUI();
	}

	setView(view, force = false) {
		if ( !(view instanceof YLView) ) return;
		let sameView = this._view && this._view.id == view.id;
		if ( sameView && !force ) return;
		let preservePreview = sameView && force && !!this._ui.image && this._view.width == view.width && this._view.height == view.height;

		// Validate view dimensions
		if (!view.width || !view.height || view.width <= 0 || view.height <= 0) {
			console.warn('View has invalid dimensions: width=' + view.width + ', height=' + view.height);
			return;
		}

		this._view = view;
		this._layers = [];
		this._activeLayer = null;
		this._selectedLayer = null;
		this._ui.layerGroup.clearLayers();
		if ( !preservePreview && this._ui.image ) {
			this._ui.viewer.removeLayer(this._ui.image);
			this._ui.image = null;
		}
		this._needsPreview = !preservePreview;
		this._displayLayers = preservePreview;

		// preview size
		let factor = 400 / Math.max(view.width, view.height);
		let scaleX = view.width * factor;
		let scaleY = view.height * factor;
		this._ui.bounds = [ [scaleY,0], [0,scaleX] ];
		this._ui.viewer.setMaxBounds(this._ui.bounds);

		let layerviewer = this;
		for (let layer of this._view.layers) {
			// Skip layers with empty polygon data
			if (!layer.polygons || layer.polygons.trim().length === 0) {
				console.warn('Layer ' + (layer.uuid || layer.id) + ' has empty polygon data, skipping');
				continue;
			}

			let polygon = L.polygon(this._convertPoints(layer.polygons, scaleX, scaleY), {weight: 1,color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')', fillColor: 'rgb('+layer.red+','+layer.green+','+layer.blue+')', opacity: 1, fillOpacity: layer.opacity});
			polygon.model = layer;
			this._layers.push(polygon);
			polygon.on('mouseover', function () {
				if ( layerviewer._contextMenuOpen ) return;
				layerviewer._activeLayer = this.model;
				if ( !this.model.linkInfo ) $(this.getElement()).css('cursor', 'grab');
				this.setStyle({'opacity': 1, 'fillOpacity': 1, 'color':'#000' });
			});
			polygon.on('mouseout', function () {
				if ( layerviewer._contextMenuOpen ) return;
				if ( layerviewer._activeLayer == this.model ) layerviewer._activeLayer = null;
				this.setStyle({'opacity': 1, 'fillOpacity': this.model.opacity, color: 'rgb('+layer.red+','+layer.green+','+layer.blue+')' });
			});
			let title = MetadataHelper.findValue('HIBase', 'title', layer.metadata, this._defLang);
			if ( !title || title.length == 0 ) title = layer.uuid;
			polygon.bindTooltipDelayed('<i class="fas fa-shapes fa-fw"></i> <b>'+title+'</b>');

			polygon.on('dblclick', function() {
				if ( this.model.linkInfo ) layerviewer._emitIntent('layer-viewer:open-link-target', {linkInfo: this.model.linkInfo, view: layerviewer._view, layer: this.model});
			});
			polygon.on('contextmenu', function(e) {
				if ( e && e.originalEvent ) e.originalEvent._ylContextMenuHandled = true;
				layerviewer._activeLayer = this.model;
				layerviewer._selectedLayer = this.model;
				layerviewer._showContextMenu(e);
			});
		}

		this._sortLayers(); // sort layers
		for ( let layer of this._layers.reverse() ) this._ui.layerGroup.addLayer(layer);
		if ( this.needsPreview() ) this._displayLayers = false;

		this.updateUI();
	}

	needsPreview() {
		return this._needsPreview;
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


	_sortLayers() {
		if ( !this._view ) return;

		let sortOrder = this._view.sortOrder.split(',').map(Number);
		if ( sortOrder.length == 1 && sortOrder[0] === 0 ) sortOrder = [];
		this._layers.sort(function ( a, b ) {
			if ( sortOrder.indexOf(a.model.id) < sortOrder.indexOf(b.model.id) ) return -1;
			if ( sortOrder.indexOf(a.model.id) > sortOrder.indexOf(b.model.id) ) return 1;
			return 0;
		});
	}

	getActiveLayer() {
		if ( this._displayLayers ) return this._activeLayer;
		else return null;
	}

	getSelectedLayer() {
		if ( this._displayLayers ) return this._selectedLayer;
		else return null;
	}

	get ui() {
		return this._ui.element;
	}

	updateUI() {
		if ( this._needsPreview ) $(this._ui.viewer.getContainer()).hide();
		else $(this._ui.viewer.getContainer()).fadeTo('fast', 1);

		if ( this._ui.element.find('.yllayer-viewer').is(":visible") )
			this._ui.viewer.invalidateSize({animate:false, duration: 0.0}).fitBounds(this._ui.bounds,{animate:false, duration: 0.0}).panTo([0,0],{animate:false, duration: 0.0});
	}

	_getLayerTitle(layer) {
		if ( !layer ) return '';
		let title = MetadataHelper.findValue('HIBase', 'title', layer.metadata, this._defLang);
		if ( !title || title.length == 0 ) title = layer.uuid ? layer.uuid : ('L'+layer.id);
		return title;
	}

	_initContextMenu() {
		let layerviewer = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				if (action) layerviewer._handleMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.title = this._ui.contextMenu.addItem('', null, {disabled: true});
		this._ui.contextMenuItems.sepTitle = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.visitLink = this._ui.contextMenu.addItem('Linkziel öffnen', 'OPEN_LINK_TARGET');
		this._ui.contextMenuItems.editLayer = this._ui.contextMenu.addItem('Ebene editieren', 'EDIT_LAYER');
		this._ui.contextMenuItems.sepLink = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.removeLink = this._ui.contextMenu.addItem('Link entfernen', 'REMOVE_LINK');
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		let layer = this._selectedLayer || this._activeLayer;
		let hasLayer = !!layer;
		let hasLink = hasLayer && layer.linkInfo;
		let canEdit = this._canEdit(true);

		let title = 'Kein Polygon an dieser Stelle';
		if (hasLayer) {
			let layerTitle = this._getLayerTitle(layer);
			if (hasLink) title = 'Ebene "'+layerTitle+'"';
			else title = 'Ebene "'+layerTitle+'" ist nicht verlinkt.';
		}
		this._ui.contextMenuItems.title.text(title);

		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.visitLink, hasLink);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.editLayer, hasLayer);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.removeLink, hasLink);
		this._ui.contextMenuItems.sepLink.toggleClass('d-none', !hasLink);

		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.visitLink, hasLink);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.editLayer, hasLayer && canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeLink, hasLink && canEdit);
	}

	_showContextMenu(e) {
		if ( !this._ui.contextMenu || !this._displayLayers ) return;
		this._updateContextMenuState();
		let clientX = 0;
		let clientY = 0;
		if ( e && e.originalEvent ) {
			clientX = e.originalEvent.clientX;
			clientY = e.originalEvent.clientY;
		} else if ( e && e.containerPoint ) {
			let rect = this._ui.viewer.getContainer().getBoundingClientRect();
			clientX = rect.left + e.containerPoint.x;
			clientY = rect.top + e.containerPoint.y;
		}
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(clientX, clientY);
	}

	_hideContextMenu() {
		if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
		this._contextMenuOpen = false;
	}

	_handleMenuAction(action) {
		if ( !action ) return;
		let layer = this._selectedLayer || this._activeLayer;
		if ( action === 'OPEN_LINK_TARGET' ) {
			if ( layer && layer.linkInfo ) this._emitIntent('layer-viewer:open-link-target', {linkInfo: layer.linkInfo, view: this._view, layer: layer});
			this._hideContextMenu();
			return;
		}
		if ( action === 'EDIT_LAYER' ) {
			if ( layer && this._view ) this._emitIntent('layer-viewer:edit-layer', {view: this._view, layer: layer});
			this._hideContextMenu();
			return;
		}
		if ( action === 'REMOVE_LINK' ) {
			if ( !layer || !layer.linkInfo ) { this._hideContextMenu(); return; }
			if ( !this._canEdit(true) ) { this._hideContextMenu(); return; }
			this._emitIntent('layer-viewer:remove-link-target', {view: this._view, layer: layer});
			this._hideContextMenu();
			return;
		}
	}

	initComponents() {
		this._ui.template = '<div class="yllayer-viewer-container"><div class="yllayer-viewer"></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.bounds = [ [400,0], [0,400] ];// L.latLngBounds(L.latLng(0, 0),L.latLng(400, 400));

		let layerviewer = this;
		// set up layer view map
		this._ui.viewer = L.map(this._ui.element.find('.yllayer-viewer')[0], {
			minZoom: -5.0,
			maxZoom: 5.0,
			zoomSnap: 0.000001,
			// Leaflet listens on document while a map is focused and otherwise
			// consumes -, _, + and arrow keys meant for adjacent editor fields.
			keyboard: false,
			zoomControl: false,
			scrollWheelZoom: false,
			zoomAnimation: false,
			attributionControl: false,
			crs: L.CRS.Simple,
			center: [0.0, 0.0],
			zoom: 0.0,
			dragging: false,
			doubleClickZoom: false,
		});
		if ( typeof(ResizeObserver) === 'function' ) {
			let observer = new ResizeObserver(entries => { layerviewer.updateUI(); });
			observer.observe(this._ui.viewer.getContainer());
		}
		this._ui.layerGroup = L.layerGroup();
		this._ui.layerGroup.addTo(this._ui.viewer);

		this._initContextMenu();
		this._ui.viewer.on('contextmenu', function(e) {
			if ( e && e.originalEvent && e.originalEvent._ylContextMenuHandled ) return;
			layerviewer._activeLayer = null;
			layerviewer._selectedLayer = null;
			layerviewer._showContextMenu(e);
		});
		$(document).on('click.layerviewer', function(e) {
			if ( layerviewer._ui.contextMenu && !$(e.target).closest('.yl-context-menu').length ) layerviewer._hideContextMenu();
		});

		L.Layer.include({

		     showDelay: 1000,
		     hideDelay: 100,

		     bindTooltipDelayed: function (content, options) {

		         if (content instanceof L.Tooltip) {
		             L.setOptions(content, options);
		             this._tooltip = content;
		             content._source = this;
		         } else {
		             if (!this._tooltip || options) {
		                 this._tooltip = new L.Tooltip(options, this);
		             }
		             this._tooltip.setContent(content);

		         }

		         this._initTooltipInteractionsDelayed();

		         if (this._tooltip.options.permanent && this._map && this._map.hasLayer(this)) {
		             this.openTooltipWithDelay();
		         }

		         return this;
		     },

		     _openTooltipDelayed: function (e) {
		         var layer = e.layer || e.target;

		         if (!this._tooltip || !this._map) {
		             return;
		         }
		         this.openTooltipWithDelay(layer, this._tooltip.options.sticky ? e.latlng : undefined);
		     },

		     openTooltipDelayed: function (layer, latlng) {
		         if (!(layer instanceof L.Layer)) {
		             latlng = layer;
		             layer = this;
		         }
		         if (layer instanceof L.FeatureGroup) {
		             for (var id in this._layers) {
		                 layer = this._layers[id];
		                 break;
		             }
		         }
		         if (!latlng) {
		             latlng = layer.getCenter ? layer.getCenter() : layer.getLatLng();
		         }
		         if (this._tooltip && this._map) {
		             this._tooltip._source = layer;
		             this._tooltip.update();
		             this._map.openTooltip(this._tooltip, latlng);
		             if (this._tooltip.options.interactive && this._tooltip._container) {
		                 L.DomUtil.addClass(this._tooltip._container, 'leaflet-clickable');
		                 this.addInteractiveTarget(this._tooltip._container);
		             }
		         }

//		         layer.fireEvent('mousemove', lastMouseEvent);

		         return this;
		     },
		     openTooltipWithDelay: function (t, i) {
		         this._delay(this.openTooltipDelayed, this, this.showDelay, t, i);
		     },
		     closeTooltipDelayed: function () {
		         // Use Leaflet's public layer lifecycle. Tooltip._close() was an
		         // internal API and no longer exists in current Leaflet, leaving
		         // every delayed hover tooltip attached to the map.
		         return closeDelayedLayerTooltip(this, L);
		     },
		     closeTooltipWithDelay: function () {
		         clearTimeout(this._timeout);
		         this._delay(this.closeTooltipDelayed, this, this.hideDelay);
		     },
		     _delay: function (func, scope, delay, t, i) {
		         var me = this;
		         if (this._timeout) {
		             clearTimeout(this._timeout)
		         }
		         this._timeout = setTimeout(function () {
		             func.call(scope, t, i);
		             delete me._timeout
		         }, delay)
		     },
		     _initTooltipInteractionsDelayed: function (remove$$1) {
		         if (!remove$$1 && this._tooltipHandlersAdded) { return; }
		         var onOff = remove$$1 ? 'off' : 'on',
		            events = {
		                remove: this.closeTooltipWithDelay,
		                move: this._moveTooltip
		            };
		         if (!this._tooltip.options.permanent) {
		             events.mouseover = this._openTooltipDelayed;
		             events.mouseout = this.closeTooltipWithDelay;
		             events.click = this.closeTooltipWithDelay;
		             if (this._tooltip.options.sticky) {
		                 events.mousemove = this._moveTooltip;
		             }
		             if (L.touch) {
		                 events.click = this._openTooltipDelayed;
		             }
		         } else {
		             events.add = this._openTooltipDelayed;
		         }
		         this[onOff](events);
		         this._tooltipHandlersAdded = !remove$$1;
		     }
		 });

	}
}
