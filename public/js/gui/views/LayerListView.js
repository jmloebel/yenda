import GUIView from './GUIView.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import YLLayer from '../../model/YLLayer.js';
import UIButton from '../UIButton.js';
import YLContextMenu from '../YLContextMenu.js';
import {t} from '../../util/Localization.js';
import {createLegacyTransferPayload, writeLegacyTransfer} from '../../util/LegacyTransfer.js';

/**
 * @author Jens-Martin Loebel
 */
export default class LayerListView extends GUIView {

	constructor (layers, defLang) {
		super('Ebenen', '#91B9FA');

		this._layers = layers;
		this._defLang = defLang;
		this._layer = null;
		this._lastSelectedIndex = -1;
		this._contextMenuOpen = false;
		this._contextLayer = null;

		this.initComponents();
		this.updateLanguage();

		this.setDisplayPanel(this._ui.panel);

		this.updateLayerList();

		this.updateUI();
	}

	setDefaultLanguage(defaultLang) {
		this._defLang = defaultLang;
		this.updateLayerList();
	}

	_emitLayerListIntent(intent, payload={}) {
		return this.emitIntent(intent, Object.assign({
			layer: this._layer,
			layers: this._layers,
			defLang: this._defLang
		}, payload));
	}

	_canEdit(silent=true) {
		return this._emitLayerListIntent('layer-list:can-edit', {silent}) === true;
	}

	_getLayerTitle(layer) {
		let record = MetadataHelper.getDefaultMetadataRecord(layer, this._defLang);
		let title = MetadataHelper.findValue('HIBase', 'title', record);
		if ( !title || title.length == 0 ) title = (layer.uuid ? layer.uuid : ('L'+layer.id));
		return title;
	}

	_requestLayerAction(action) {
		this._emitLayerListIntent('layer-list:action', {action});
	}

	_requestLayerSelection(layer, fitSelected=false) {
		if ( !(layer instanceof YLLayer) ) return;
		this._emitLayerListIntent('layer-list:select-layer', {layer, fitSelected});
	}

	getSortOrder() {
		let sortOrder = '';
		for (let layer of this._layers) sortOrder += ','+layer.id;

		return sortOrder.substring(1);
	}

	getCurrentLayer() {
		return this._layer;
	}

	setSelectedLayer(layer) {
		if ( !(layer instanceof YLLayer) ) return;
		if ( this._ui.list ) this._ui.list.children('li').removeClass('active');
		this._layer = layer;
		let index = this._layers.indexOf(layer);
		if ( index >= 0 ) this._lastSelectedIndex = index;
		if ( this.getLayerUI(this._layer) ) this.getLayerUI(this._layer).addClass('active');

		this.updateUI();
	}

	getLayerUI(layer) {
		if ( !(layer instanceof YLLayer) ) return null;
		return this._ui.listitems.get(layer);
	}

	updateLayerList() {
		// Preserve the current layer by identity, then by its last known index.
		let oldIndex = this._layer ? this._layers.indexOf(this._layer) : -1;
		if ( oldIndex < 0 ) oldIndex = this._lastSelectedIndex;
		if ( this._layers ) {
			this._ui.list.empty();
			this._ui.listitems = new WeakMap();
			for (let layer of this._layers) {
				let title = this._getLayerTitle(layer);

				this._ui.listitems.set(layer, $(this._ui.listitemTemplate));
				this._ui.listitems.get(layer).find('.list-item-title').text(title);
				let color = 'rgb('+layer.red+','+layer.green+','+layer.blue+')';
				this._ui.listitems.get(layer).find('.list-item-color').css('background', color);
				this._ui.listitems.get(layer).attr('draggable', true);
				this._ui.listitems.get(layer).data('layer', layer);
				this._ui.listitems.get(layer).on('dragstart', function(e) {
					let dt = e.originalEvent ? e.originalEvent.dataTransfer : null;
					if (!dt) return;
					let dragLayer = $(this).data('layer');
					if (!dragLayer) return;
					let payload = createLegacyTransferPayload('LayerListView', [{
							baseID: dragLayer.id,
							type: 'HILayer',
							uuid: dragLayer.uuid,
							title: title
						}], {projectID: dragLayer.projectID});
					if ( !writeLegacyTransfer(dt, payload, {effectAllowed: 'all'}) ) e.preventDefault();
				});
				this._ui.list.append(this._ui.listitems.get(layer));
			};
		}
		if ( this._layers && this._layers.length > 0 ) {
			if ( oldIndex >= 0 && oldIndex < this._layers.length ) this.setSelectedLayer(this._layers[oldIndex]);
			else this.setSelectedLayer(this._layers[0]);
		} else {
			this._layer = null;
			this._lastSelectedIndex = -1;
		}
		let canEdit = this._canEdit(true);
		this._ui.addButton.setEnabled(canEdit);
		this._ui.removeButton.setEnabled(canEdit && this._layers.length > 0);
		this._updateContextMenuState();
	}



	initComponents() {
		this._preferredWidth = 200;
		this._preferredHeight = 500;
		// panel
		this._ui.panelTemplate = '<div class="yllayereditor-layerlistview"><ul class="yllayereditor-layerlist list-group list-group-flush"> </ul></div>';
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.list = this._ui.panel.find('ul.yllayereditor-layerlist');

		// toolbar buttons
		this._ui.addButton = new UIButton('add');
		this._ui.removeButton = new UIButton('remove');
		this._ui.toolbar.append(this._ui.addButton.ui);
		this._ui.toolbar.append(this._ui.removeButton.ui);

		// item templates
		this._ui.listitemTemplate = '<li class="list-group-item list-group-item-action"><span class="list-item-color badge badge-pill">&nbsp;&nbsp;&nbsp;</span>&nbsp;<span class="list-item-title"></span></li>';

		this._initContextMenu();
		this._ui.addButton.ui.on('click', (e) => {
			if (e && e.preventDefault) e.preventDefault();
			if (e && e.stopPropagation) e.stopPropagation();
			this._requestLayerAction('add');
		});
		this._ui.removeButton.ui.on('click', (e) => {
			if (e && e.preventDefault) e.preventDefault();
			if (e && e.stopPropagation) e.stopPropagation();
			this._requestLayerAction('remove');
		});
		this._ui.list.on('contextmenu', (e) => {
			if (e && e.preventDefault) e.preventDefault();
			if (e && e.stopPropagation) e.stopPropagation();
			let item = $(e.target).closest('li');
			let layer = item.length ? item.data('layer') : null;
			this.showPopupMenu(e.clientX, e.clientY, layer || this._layer);
		});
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

	updateLanguage() {
		this.title = t('layers.title');
		this._ui.addButton.ui.attr('title', t('layers.new'));
		this._ui.removeButton.ui.attr('title', t('layers.delete'));
		if (this._ui.contextMenuItems) {
			if (this._ui.contextMenuItems.createLayerLabel) this._ui.contextMenuItems.createLayerLabel.text(t('layers.new'));
			this._ui.contextMenuItems.removeLayer.text(t('layers.delete'));
			this._ui.contextMenuItems.setProjectStart.text(t('common.setProjectStart'));
		}
	}

	updateUI() {
		let canEdit = this._canEdit(true);
		this._ui.addButton.setEnabled(canEdit);
		this._ui.removeButton.setEnabled(canEdit && this._layers.length > 0);
		this._updateContextMenuState();

		for (let layer of this._layers) {
			let title = this._getLayerTitle(layer);
			this._ui.listitems.get(layer).find('.list-item-title').text(title);
			let color = 'rgb('+layer.red+','+layer.green+','+layer.blue+')';
			this._ui.listitems.get(layer).find('.list-item-color').css('background', color);
			this._ui.listitems.get(layer).attr('draggable', canEdit);
		};
		// scroll to selected element
		if ( this._layer && this.getLayerUI(this._layer) ) {
			let ui = this.getLayerUI(this._layer);
			let view = this;
			setTimeout(function() {view.scrollIntoView(ui);}, 0);
		}
	}

	getPopupMenu() {
		return this._ui.contextMenu;
	}

	showPopupMenu(x, y, layer=this._layer) {
		if (!this._ui.contextMenu) return;
		this._contextLayer = layer instanceof YLLayer ? layer : null;
		this._updateContextMenuState();
		this._contextMenuOpen = true;
		this._ui.contextMenu.showAt(x, y + 10);
	}

	_initContextMenu() {
		let view = this;
		this._ui.contextMenu = new YLContextMenu({
			onAction: function(action) {
				view._handleMenuAction(action);
			}
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.createLayer = this._ui.contextMenu.addItem('', 'add', {html: '<span class="yl-context-icon yl-context-icon-create"></span><span class="yl-context-label"></span>'});
		this._ui.contextMenuItems.removeLayer = this._ui.contextMenu.addItem('', 'remove');
		this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.setProjectStart = this._ui.contextMenu.addItem('', 'setProjectStart');
		this._ui.contextMenuItems.createLayerLabel = this._ui.contextMenuItems.createLayer.find('.yl-context-label');
		this._ui.contextMenu.register();
	}

	_updateContextMenuState() {
		if (!this._ui.contextMenuItems) return;
		let contextLayer = this._contextLayer instanceof YLLayer ? this._contextLayer : this._layer;
		let hasLayer = contextLayer instanceof YLLayer;
		let canEdit = this._canEdit(true);
		let canSetStart = this.emitIntent('project-start:can-set', {silent: true}) === true;
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.createLayer, canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeLayer, canEdit && hasLayer);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.setProjectStart, canSetStart && hasLayer);
	}

	_handleMenuAction(action) {
		let targetLayer = this._contextLayer instanceof YLLayer ? this._contextLayer : this._layer;
		if (action === 'add') this._requestLayerAction(action);
		if (action === 'remove') this._emitLayerListIntent('layer-list:action', {action: action, layer: targetLayer});
		if (action === 'setProjectStart') this.emitIntent('project-start:set', {target: targetLayer});
		this._contextMenuOpen = false;
		this._contextLayer = null;
		if (this._ui.contextMenu) this._ui.contextMenu.hide();
	}

}
