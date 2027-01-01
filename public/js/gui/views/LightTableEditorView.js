import GUIView from './GUIView.js';
import YLContextMenu from '../YLContextMenu.js';
import UIButton from '../UIButton.js';
import YLObject from '../../model/YLObject.js';
import YLQuickInfo from '../../model/YLQuickInfo.js';
import YLLayer from '../../model/YLLayer.js';
import YLView from '../../model/YLView.js';
import {readLegacyTransfer} from '../../util/LegacyTransfer.js';
import {
	cloneLightTableState,
	clampFrameImage,
	createEmptyLightTableState,
	createFrameFromLayer,
	createFrameFromView,
	ensureFrameCoverage,
	fitFrameToImage,
	fitFrameToThumbnail,
	getFrameAnnotationHTML,
	getLightTableTitle,
	normalizeLinkReference,
	parseLightTableXML,
	scaleFrameImage,
	serializeLightTableXML,
	updateFrameAnnotationMap,
	updateLightTableTitleMap
} from '../../lighttable/YLLightTableXML.js';
import {t} from '../../util/Localization.js';

const HEADER_HEIGHT = 16;
const ANNOTATION_FRAME_ID = 'yl-lighttable-annotation';
const IMAGE_FIELD_NAMES = ['imageX', 'imageY', 'imageWidth', 'imageHeight'];

function getFrameOuterLeft(x) {
	return Math.round(Number(x));
}

function getFrameModelLeft(outerLeft) {
	return Math.max(0, Math.round(Number(outerLeft)));
}

function getFrameOuterTop(y) {
	return Math.round(Number(y));
}

function getFrameModelTop(outerTop) {
	return Math.max(0, Math.round(Number(outerTop)));
}

function getFrameVisibleBottom(y, height) {
	return Math.round(Number(y) + Number(height) + HEADER_HEIGHT);
}

export default class LightTableEditorView extends GUIView {
	constructor(lightTable = null, defaultLanguage = 'de', projectLanguages = []) {
		super(t('lighttable.canvas'), '#90ADD8');
		this._lightTable = lightTable;
		this._defaultLanguage = defaultLanguage || 'de';
		this._projectLanguages = Array.isArray(projectLanguages) ? projectLanguages.slice() : [];
		this._dirty = false;
		this._state = createEmptyLightTableState(this._defaultLanguage, lightTable ? lightTable.title : '');
		this._baseline = cloneLightTableState(this._state, this._defaultLanguage, lightTable ? lightTable.title : '');
		this._selectedFrameID = null;
		this._frameElements = new Map();
		this._assetPromises = new Map();
		this._resolvedAssets = new Map();
		this._disposed = false;
		this._dragState = null;
		this._annotationSelectionRange = null;
		this._propertiesView = null;
		this._preferredWidth = 860;
		this._preferredHeight = 760;
		this._preferredGutter = '7fr';
		this.initComponents();
		this.updateLanguage();
		this.setDisplayPanel(this._ui.panel);
		this.setLightTable(lightTable);
	}

	bindPropertiesView(propertiesView) {
		this._propertiesView = propertiesView || null;
		if ( !this._propertiesView ) return;
		this._propertiesView.setDefaultLanguage(this._defaultLanguage);
		this._propertiesView.setProjectLanguages(this._projectLanguages);
		this._propertiesView.setLightTable(this._lightTable);
		this._propertiesView.setTitleLanguage(this._defaultLanguage, {silent: true});
		this._syncTitleInput();
		this._updateInspector();
		this._refreshDebugXML();
		this.updateUI();
		void this._propertiesView.refreshTagCount();
	}

	setDefaultLanguage(languageID) {
		this._defaultLanguage = languageID || 'de';
		if ( this._propertiesView ) this._propertiesView.setDefaultLanguage(this._defaultLanguage);
		this.updateLanguage();
		this._syncTitleInput();
		this._syncAnnotationEditor(true);
		this._updateInspector();
		this._refreshDebugXML();
	}

	setProjectLanguages(projectLanguages = []) {
		this._projectLanguages = Array.isArray(projectLanguages) ? projectLanguages.slice() : [];
		if ( this._propertiesView ) this._propertiesView.setProjectLanguages(this._projectLanguages);
		this._syncAnnotationEditor(true);
		this._updateInspector();
		this._refreshDebugXML();
	}

	setLightTable(lightTable) {
		if ( this._disposed ) return;
		// A reloaded table must not inherit failed assets or late responses from
		// the previous table. Request identity also guards against reused refs.
		this._assetPromises.clear();
		this._resolvedAssets.clear();
		this._lightTable = lightTable;
		if ( this._propertiesView ) this._propertiesView.setLightTable(lightTable);
		let fallbackTitle = lightTable ? lightTable.title : '';
		this._state = parseLightTableXML(lightTable ? lightTable.xml : '', {
			defaultLanguage: this._defaultLanguage,
			fallbackTitle: fallbackTitle
		});
		if ( Object.keys(this._state.titleMap).length === 0 && fallbackTitle.length > 0 ) this._state.titleMap = updateLightTableTitleMap({}, this._defaultLanguage, fallbackTitle);
		this._baseline = cloneLightTableState(this._state, this._defaultLanguage, fallbackTitle);
		this._selectedFrameID = (this._state.frames.length > 0) ? this._state.frames[this._state.frames.length - 1].id : (this._state.frameAnnotation.visible ? ANNOTATION_FRAME_ID : null);
		this._annotationSelectionRange = null;
		this._setDirty(false, false);
		this._syncTitleInput();
		this._render();
		if ( this._propertiesView ) void this._propertiesView.refreshTagCount();
	}

	hasChanges() {
		return this._dirty;
	}

	dispose() {
		this._disposed = true;
		this._assetPromises.clear();
		this._resolvedAssets.clear();
	}

	resetChanges() {
		this._state = cloneLightTableState(this._baseline, this._defaultLanguage, this._lightTable ? this._lightTable.title : '');
		this._selectedFrameID = (this._state.frames.length > 0) ? this._state.frames[this._state.frames.length - 1].id : (this._state.frameAnnotation.visible ? ANNOTATION_FRAME_ID : null);
		this._annotationSelectionRange = null;
		this._syncTitleInput();
		this._render();
		this._setDirty(false);
	}

	captureSaveState() {
		return cloneLightTableState(this._state, this._defaultLanguage, this.getPrimaryTitle());
	}

	markSaved(lightTable = this._lightTable, submittedState = this._state) {
		this._lightTable = lightTable;
		this._baseline = cloneLightTableState(submittedState, this._defaultLanguage, lightTable ? lightTable.title : '');
		this._setDirty();
	}

	getPrimaryTitle() {
		return getLightTableTitle(this._state.titleMap, this._defaultLanguage, this._lightTable ? this._lightTable.title : '');
	}

	getTitleForLanguage(languageID = this._defaultLanguage) {
		let normalizedLanguage = String(languageID || '').trim();
		if ( normalizedLanguage.length === 0 ) normalizedLanguage = this._defaultLanguage;
		if ( Object.prototype.hasOwnProperty.call(this._state.titleMap || {}, normalizedLanguage) ) return String(this._state.titleMap[normalizedLanguage] || '');
		if ( normalizedLanguage === this._defaultLanguage ) return String(this._lightTable ? this._lightTable.title : '');
		return '';
	}

	getSerializedXML({rootID = null, timestamp = null} = {}) {
		let effectiveRootID = (rootID == null) ? (this._lightTable ? this._lightTable.uuid : '') : rootID;
		let effectiveTimestamp = (timestamp == null) ? (this._lightTable ? this._lightTable.timestamp : '') : timestamp;
		return serializeLightTableXML(this._state, {
			languages: this._getProjectLanguages(),
			defaultLanguage: this._defaultLanguage,
			fallbackTitle: this.getPrimaryTitle(),
			rootID: effectiveRootID,
			timestamp: effectiveTimestamp
		});
	}

	refreshTagCount() {
		return this._propertiesView ? this._propertiesView.refreshTagCount() : Promise.resolve(0);
	}

	applyPrimaryTitle(value, languageID = this._defaultLanguage) {
		let normalizedLanguage = String(languageID || '').trim() || this._defaultLanguage;
		this._state.titleMap = updateLightTableTitleMap(this._state.titleMap, normalizedLanguage, value);
		this._setDirty();
	}

	setTitleLanguage(languageID) {
		if ( this._propertiesView ) this._propertiesView.setTitleLanguage(languageID, {silent: true});
		this._syncTitleInput();
	}

	applyInspectorFieldChange(field, rawValue) {
		if ( !this._canEdit(false) || typeof field !== 'string' || field.length === 0 ) return;
		let value = Math.round(Number.parseFloat(rawValue));
		if ( !Number.isFinite(value) ) {
			this._updateInspector();
			return;
		}
		if ( this._isAnnotationSelection() ) {
			let annotation = this._getFrameAnnotation();
			if ( !annotation || IMAGE_FIELD_NAMES.includes(field) ) return;
			annotation[field] = value;
			this._applyAnnotationVisual();
			this._updateStageSize();
			this._updateInspector();
			this._setDirty();
			return;
		}
		let frame = this._getSelectedFrame();
		if ( !frame ) return;
		let asset = this._resolvedAssets.get(frame.reference) || null;
		if ( field === 'imageWidth' && asset && asset.width ) {
			let scale = value / asset.width;
			frame.imageWidth = Math.max(32, Math.round(asset.width * scale));
			frame.imageHeight = Math.max(32, Math.round(asset.height * scale));
		} else if ( field === 'imageHeight' && asset && asset.height ) {
			let scale = value / asset.height;
			frame.imageWidth = Math.max(32, Math.round(asset.width * scale));
			frame.imageHeight = Math.max(32, Math.round(asset.height * scale));
		} else {
			frame[field] = value;
		}
		if ( field === 'width' || field === 'height' || field === 'imageWidth' || field === 'imageHeight' ) {
			if ( asset && asset.view ) Object.assign(frame, ensureFrameCoverage(frame, asset));
			else Object.assign(frame, clampFrameImage(frame, asset));
		} else Object.assign(frame, clampFrameImage(frame, asset));
		this._applyFrameVisual(frame, this._getFrameIndex(frame.id));
		this._updateStageSize();
		this._updateInspector();
		this._setDirty();
	}

	toggleAnnotation() {
		this._toggleAnnotation();
	}

	insertAnnotationLink() {
		this._insertAnnotationLink();
	}

	openSelectedFrame() {
		return this._openSelectedFrame();
	}

	duplicateSelectedFrame() {
		this._duplicateSelectedFrame();
	}

	removeSelectedEntity() {
		this._removeSelectedEntity();
	}

	fitSelectedFrame() {
		this._fitSelectedFrame();
	}

	fitSelectedFrameToThumb() {
		this._fitSelectedFrameToThumb();
	}

	scaleSelectedFrame(factor) {
		this._scaleSelectedFrame(factor);
	}

	showXMLPreview() {
		this._showXMLPreview();
	}

	copyXMLToClipboard() {
		return this._copyXMLToClipboard();
	}

	updateLanguage() {
		this.title = t('lighttable.canvas');
		this._ui.hintTitle.text(t('lighttable.dropTitle'));
		this._ui.hintBody.text(t('lighttable.dropBody'));
		this._ui.dropHint.text(t('lighttable.dropHint'));
		if ( this._ui.optionsButton ) this._ui.optionsButton.ui.attr('title', t('common.options'));
		if ( this._ui.contextMenuItems ) {
			this._ui.contextMenuItems.open.text(t('lighttable.openView'));
			this._ui.contextMenuItems.duplicate.text(t('lighttable.duplicate'));
			this._ui.contextMenuItems.remove.text(this._isAnnotationSelection() ? t('lighttable.removeAnnotation') : t('lighttable.remove'));
			this._ui.contextMenuItems.fit.text(t('lighttable.fit'));
			this._ui.contextMenuItems.thumb.text(t('lighttable.fitThumb'));
			this._ui.contextMenuItems.zoomIn.text(t('lighttable.zoomIn'));
			this._ui.contextMenuItems.zoomOut.text(t('lighttable.zoomOut'));
			this._ui.contextMenuItems.annotation.text(this._hasVisibleAnnotation() ? t('lighttable.removeAnnotation') : t('lighttable.addAnnotation'));
			this._ui.contextMenuItems.insertLink.text(t('lighttable.insertLink'));
			this._ui.contextMenuItems.showXML.text(t('lighttable.showXML'));
			this._ui.contextMenuItems.copyXML.text(t('lighttable.copyXML'));
		}
		for ( let [frame, binding] of this._frameElements || [] ) {
			if ( frame === ANNOTATION_FRAME_ID ) this._applyAnnotationVisual();
			else {
				let model = this._getFrame(frame);
				if ( model ) this._applyFrameVisual(model, this._getFrameIndex(frame));
			}
		}
		this._updateInspector();
	}

	initComponents() {
		this._ui.element.addClass('yl-lighttable-canvas-view');
		this._ui.toolbar.addClass('ylbrowser-groupcontents-toolbar yl-lighttable-canvas-toolbar');
		this._ui.panel = $('<div class="yl-lighttable-canvas"></div>');
		this._ui.panel.append(
			'<div class="yl-lighttable-stage-panel">'
			+ '<div class="yl-lighttable-viewport-wrapper">'
			+ '<div class="yl-lighttable-drop-hint"></div>'
			+ '<div class="yl-lighttable-viewport"><div class="yl-lighttable-stage"></div></div>'
			+ '</div>'
			+ '</div>'
		);
		this._ui.hintTitle = this._ui.panel.find('.yl-lighttable-header-title');
		this._ui.hintBody = this._ui.panel.find('.yl-lighttable-header-body');
		this._ui.viewportWrapper = this._ui.panel.find('.yl-lighttable-viewport-wrapper');
		this._ui.viewport = this._ui.panel.find('.yl-lighttable-viewport');
		this._ui.stage = this._ui.panel.find('.yl-lighttable-stage');
		this._ui.dropHint = this._ui.panel.find('.yl-lighttable-drop-hint');
		this._ui.optionsButton = new UIButton('options');
		this._ui.toolbar.append(this._ui.optionsButton.ui);

		this._initContextMenu();
		this._ui.optionsButton.ui.on('click.yllighttable', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this._showContextMenu(null);
		});

		this._ui.viewport.on('mousedown.yllighttable', (event) => {
			if ( $(event.target).closest('.yl-lighttable-frame').length > 0 ) return;
			this._selectedFrameID = null;
			this._annotationSelectionRange = null;
			this._updateSelectionStyles();
			this._updateInspector();
			this.updateUI();
		});
		this._ui.viewport.on('contextmenu.yllighttable', (event) => {
			if ( $(event.target).closest('.yl-lighttable-frame').length > 0 ) return;
			event.preventDefault();
			this._selectedFrameID = null;
			this._updateSelectionStyles();
			this._updateInspector();
			this._showContextMenu(event);
		});
		this._ui.viewport.on('dragover.yllighttable', (event) => { this._handleDragOver(event); });
		this._ui.viewport.on('dragleave.yllighttable', (event) => { this._handleDragLeave(event); });
		this._ui.viewport.on('drop.yllighttable', (event) => { void this._handleDrop(event); });
		$(document).on('mousedown.yllighttablemenu', (event) => {
			if ( this._ui.contextMenu && !$(event.target).closest('.yl-context-menu').length ) this._hideContextMenu();
		});
	}

	_initContextMenu() {
		this._ui.contextMenu = new YLContextMenu({
			onAction: (action) => { void this._handleContextMenuAction(action); }
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.info = this._ui.contextMenu.addItem('', null, {disabled: true});
		this._ui.contextMenuItems.sepInfo = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.open = this._ui.contextMenu.addItem('', 'OPEN_FRAME');
		this._ui.contextMenuItems.duplicate = this._ui.contextMenu.addItem('', 'DUPLICATE_FRAME');
		this._ui.contextMenuItems.remove = this._ui.contextMenu.addItem('', 'REMOVE_SELECTED');
		this._ui.contextMenuItems.fit = this._ui.contextMenu.addItem('', 'FIT_FRAME');
		this._ui.contextMenuItems.thumb = this._ui.contextMenu.addItem('', 'FIT_THUMB');
		this._ui.contextMenuItems.zoomIn = this._ui.contextMenu.addItem('', 'ZOOM_IN');
		this._ui.contextMenuItems.zoomOut = this._ui.contextMenu.addItem('', 'ZOOM_OUT');
		this._ui.contextMenuItems.sepFrame = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.annotation = this._ui.contextMenu.addItem('', 'TOGGLE_ANNOTATION');
		this._ui.contextMenuItems.insertLink = this._ui.contextMenu.addItem('', 'INSERT_ANNOTATION_LINK');
		this._ui.contextMenuItems.sepXml = this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.showXML = this._ui.contextMenu.addItem('', 'SHOW_XML');
		this._ui.contextMenuItems.copyXML = this._ui.contextMenu.addItem('', 'COPY_XML');
		this._ui.contextMenu.register();
	}

	_render() {
		this._ui.stage.empty();
		this._frameElements.clear();
		for ( let [index, frame] of this._state.frames.entries() ) this._renderFrame(frame, index);
		if ( this._hasVisibleAnnotation() ) this._renderAnnotationFrame();
		this._updateStageSize();
		this._updateSelectionStyles();
		this._updateInspector();
		this._refreshDebugXML();
		this.updateUI();
	}

	_renderFrame(frame, index) {
		let ui = $('<div class="yl-lighttable-frame"><div class="yl-lighttable-frame-header"><div class="yl-lighttable-frame-title"></div><div class="yl-lighttable-frame-ref"></div></div><div class="yl-lighttable-frame-body"><div class="yl-lighttable-frame-media"></div><div class="yl-lighttable-frame-placeholder"></div></div></div>');
		let binding = {
			element: ui,
			header: ui.find('.yl-lighttable-frame-header'),
			title: ui.find('.yl-lighttable-frame-title'),
			ref: ui.find('.yl-lighttable-frame-ref'),
			body: ui.find('.yl-lighttable-frame-body'),
			media: ui.find('.yl-lighttable-frame-media'),
			placeholder: ui.find('.yl-lighttable-frame-placeholder')
		};
		this._frameElements.set(frame.id, binding);
		this._ui.stage.append(ui);
		this._wireFrameInteractions(frame.id);
		void this._ensureFrameAsset(frame);
		this._applyFrameVisual(frame, index);
	}

	_renderAnnotationFrame() {
		let ui = $('<div class="yl-lighttable-frame yl-lighttable-annotation-frame"><div class="yl-lighttable-frame-header"><div class="yl-lighttable-frame-title"></div><div class="yl-lighttable-frame-ref"></div></div><div class="yl-lighttable-frame-body"><div class="yl-lighttable-annotation-editor" spellcheck="false"></div></div></div>');
		let binding = {
			element: ui,
			header: ui.find('.yl-lighttable-frame-header'),
			title: ui.find('.yl-lighttable-frame-title'),
			ref: ui.find('.yl-lighttable-frame-ref'),
			body: ui.find('.yl-lighttable-frame-body'),
			editor: ui.find('.yl-lighttable-annotation-editor')
		};
		binding.editor.attr('contenteditable', this._canEdit(true) ? 'true' : 'false');
		this._frameElements.set(ANNOTATION_FRAME_ID, binding);
		this._ui.stage.append(ui);
		this._wireAnnotationFrameInteractions();
		this._applyAnnotationVisual();
		this._syncAnnotationEditor(true);
	}

	_wireFrameInteractions(frameID) {
		let binding = this._frameElements.get(frameID);
		if ( !binding ) return;
		binding.element.on('mousedown.yllighttable', (event) => {
			if ( $(event.target).closest('.ui-resizable-handle').length > 0 ) return;
			this._selectFrame(frameID, true);
		});
		binding.element.on('contextmenu.yllighttable', (event) => {
			event.preventDefault();
			this._selectFrame(frameID, true);
			this._showContextMenu(event, frameID);
		});
		binding.header.on('mousedown.yllighttable', (event) => { this._startFrameDrag(frameID, event); });
		binding.header.on('dblclick.yllighttable', () => { void this._openFrame(frameID); });
		binding.body.on('dblclick.yllighttable', () => { void this._openFrame(frameID); });
		binding.element.resizable({
			handles: 'se',
			containment: 'parent',
			minWidth: 32,
			minHeight: HEADER_HEIGHT + 32,
			start: () => {
				if ( !this._canEdit(false) ) return false;
				this._selectFrame(frameID, true);
			},
			resize: (event, ui) => {
				binding.body.css('height', Math.max(32, ui.size.height - HEADER_HEIGHT) + 'px');
			},
			stop: (event, ui) => {
				if ( !this._canEdit(true) ) return;
				let frame = this._getFrame(frameID);
				if ( !frame ) return;
				frame.width = Math.round(ui.size.width);
				frame.height = Math.max(32, Math.round(ui.size.height - HEADER_HEIGHT));
				let asset = this._resolvedAssets.get(frame.reference) || null;
				if ( asset && asset.view ) Object.assign(frame, ensureFrameCoverage(frame, asset));
				this._applyFrameVisual(frame, this._getFrameIndex(frameID));
				this._updateStageSize();
				this._updateInspector();
				this._setDirty();
			}
		});
		binding.body.on('mousedown.yllighttable', (event) => {
			if ( event.which !== 1 || !this._canEdit(false) ) return;
			let frame = this._getFrame(frameID);
			let asset = frame ? this._resolvedAssets.get(frame.reference) : null;
			if ( !frame || !asset || !asset.view ) return;
			if ( frame.imageWidth <= frame.width && frame.imageHeight <= frame.height ) return;
			event.preventDefault();
			event.stopPropagation();
			this._selectFrame(frameID, true);
			let start = {
				pageX: event.pageX,
				pageY: event.pageY,
				imageX: frame.imageX,
				imageY: frame.imageY
			};
			this._dragState = {frameID: frameID, start: start};
			$(document).on('mousemove.yllighttablepan', (moveEvent) => {
				let liveFrame = this._getFrame(frameID);
				if ( !liveFrame ) return;
				liveFrame.imageX = start.imageX + Math.round(moveEvent.pageX - start.pageX);
				liveFrame.imageY = start.imageY + Math.round(moveEvent.pageY - start.pageY);
				Object.assign(liveFrame, clampFrameImage(liveFrame, asset));
				this._applyFrameVisual(liveFrame, this._getFrameIndex(frameID));
			});
			$(document).one('mouseup.yllighttablepan', () => {
				$(document).off('mousemove.yllighttablepan');
				this._dragState = null;
				this._updateInspector();
				this._setDirty();
			});
		});
	}

	_wireAnnotationFrameInteractions() {
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		if ( !binding ) return;
		binding.element.on('mousedown.yllighttable', (event) => {
			if ( $(event.target).closest('.ui-resizable-handle').length > 0 ) return;
			this._selectFrame(ANNOTATION_FRAME_ID);
		});
		binding.element.on('contextmenu.yllighttable', (event) => {
			event.preventDefault();
			this._selectFrame(ANNOTATION_FRAME_ID);
			this._showContextMenu(event, ANNOTATION_FRAME_ID);
		});
		binding.header.on('mousedown.yllighttable', (event) => { this._startAnnotationDrag(event); });
		binding.element.resizable({
			handles: 'se',
			containment: 'parent',
			minWidth: 160,
			minHeight: HEADER_HEIGHT + 90,
			start: () => {
				if ( !this._canEdit(false) ) return false;
				this._selectFrame(ANNOTATION_FRAME_ID);
			},
			resize: (event, ui) => {
				binding.body.css('height', Math.max(90, ui.size.height - HEADER_HEIGHT) + 'px');
			},
			stop: (event, ui) => {
				if ( !this._canEdit(true) ) return;
				let annotation = this._getFrameAnnotation();
				if ( !annotation ) return;
				annotation.width = Math.round(ui.size.width);
				annotation.height = Math.max(90, Math.round(ui.size.height - HEADER_HEIGHT));
				this._applyAnnotationVisual();
				this._updateStageSize();
				this._updateInspector();
				this._setDirty();
			}
		});
		binding.editor.on('focus.yllighttable mouseup.yllighttable keyup.yllighttable', () => {
			this._selectFrame(ANNOTATION_FRAME_ID);
			this._captureAnnotationSelection();
		});
		binding.editor.on('input.yllighttable blur.yllighttable', () => { this._syncAnnotationFromEditor(); });
		binding.editor.on('paste.yllighttable', (event) => {
			event.preventDefault();
			let clipboard = event.originalEvent ? event.originalEvent.clipboardData : null;
			let text = clipboard ? clipboard.getData('text/plain') : '';
			if ( document.execCommand ) document.execCommand('insertText', false, text);
			else if ( text && window.getSelection && window.getSelection().rangeCount > 0 ) {
				let range = window.getSelection().getRangeAt(0);
				range.deleteContents();
				range.insertNode(document.createTextNode(text));
			}
			this._captureAnnotationSelection();
			this._syncAnnotationFromEditor();
		});
		binding.editor.on('click.yllighttable', 'a', (event) => {
			event.preventDefault();
			event.stopPropagation();
			this._selectFrame(ANNOTATION_FRAME_ID);
			if ( event.metaKey || event.ctrlKey || !this._canEdit(true) ) void this._openAnnotationLinkFromTarget(event.currentTarget);
		});
	}

	_startFrameDrag(frameID, event) {
		if ( event.which !== 1 || !this._canEdit(false) ) return;
		if ( $(event.target).closest('.ui-resizable-handle').length > 0 ) return;
		event.preventDefault();
		event.stopPropagation();
		this._selectFrame(frameID, true);
		let frame = this._getFrame(frameID);
		if ( !frame ) return;
		let start = {
			pageX: event.pageX,
			pageY: event.pageY,
			x: frame.x,
			y: frame.y
		};
		$(document).off('.yllighttableframedrag');
		$(document).on('mousemove.yllighttableframedrag', (moveEvent) => {
			let currentFrame = this._getFrame(frameID);
			if ( !currentFrame ) return;
			currentFrame.x = getFrameModelLeft(start.x + Math.round(moveEvent.pageX - start.pageX));
			currentFrame.y = getFrameModelTop(start.y + Math.round(moveEvent.pageY - start.pageY));
			this._applyFrameVisual(currentFrame, this._getFrameIndex(frameID));
			this._updateStageSize();
		});
		$(document).one('mouseup.yllighttableframedrag', () => {
			$(document).off('.yllighttableframedrag');
			let currentFrame = this._getFrame(frameID);
			if ( !currentFrame ) return;
			this._applyFrameVisual(currentFrame, this._getFrameIndex(frameID));
			this._updateStageSize();
			this._updateInspector();
			if ( currentFrame.x !== start.x || currentFrame.y !== start.y ) this._setDirty();
		});
	}

	_startAnnotationDrag(event) {
		if ( event.which !== 1 || !this._canEdit(false) ) return;
		if ( $(event.target).closest('.ui-resizable-handle').length > 0 ) return;
		event.preventDefault();
		event.stopPropagation();
		this._selectFrame(ANNOTATION_FRAME_ID);
		let annotation = this._getFrameAnnotation();
		if ( !annotation ) return;
		let start = {
			pageX: event.pageX,
			pageY: event.pageY,
			x: annotation.x,
			y: annotation.y
		};
		$(document).off('.yllighttableframedrag');
		$(document).on('mousemove.yllighttableframedrag', (moveEvent) => {
			let currentAnnotation = this._getFrameAnnotation();
			if ( !currentAnnotation ) return;
			currentAnnotation.x = getFrameModelLeft(start.x + Math.round(moveEvent.pageX - start.pageX));
			currentAnnotation.y = getFrameModelTop(start.y + Math.round(moveEvent.pageY - start.pageY));
			this._applyAnnotationVisual();
			this._updateStageSize();
		});
		$(document).one('mouseup.yllighttableframedrag', () => {
			$(document).off('.yllighttableframedrag');
			let currentAnnotation = this._getFrameAnnotation();
			if ( !currentAnnotation ) return;
			this._applyAnnotationVisual();
			this._updateStageSize();
			this._updateInspector();
			if ( currentAnnotation.x !== start.x || currentAnnotation.y !== start.y ) this._setDirty();
		});
	}

	_applyFrameVisual(frame, index) {
		let binding = this._frameElements.get(frame.id);
		if ( !binding ) return;
		let asset = this._resolvedAssets.get(frame.reference) || null;
		binding.element.css({
			left: getFrameOuterLeft(frame.x) + 'px',
			top: getFrameOuterTop(frame.y) + 'px',
			width: frame.width + 'px',
			height: (frame.height + HEADER_HEIGHT) + 'px',
			zIndex: index + 1
		});
		binding.body.css('height', frame.height + 'px');
		binding.media.css({
			backgroundSize: frame.imageWidth + 'px ' + frame.imageHeight + 'px',
			backgroundPosition: frame.imageX + 'px ' + frame.imageY + 'px'
		});
		if ( asset && asset.imageUrl ) {
			binding.media.css('backgroundImage', 'url("' + asset.imageUrl + '")');
			binding.placeholder.text('');
			binding.placeholder.hide();
			binding.title.text(asset.title || frame.label || frame.reference || t('lighttable.view'));
			binding.ref.text(asset.kind === 'layer' ? t('lighttable.layerFocus') : t('lighttable.view'));
		} else {
			binding.media.css('backgroundImage', 'none');
			binding.placeholder.text(asset === null && this._assetPromises.has(frame.reference) ? t('lighttable.loadingView') : t('lighttable.viewUnavailable'));
			binding.placeholder.show();
			binding.title.text(frame.label || frame.reference || t('lighttable.unknown'));
			binding.ref.text(frame.reference || t('lighttable.noReference'));
		}
	}

	_applyAnnotationVisual() {
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		let annotation = this._getFrameAnnotation();
		if ( !binding || !annotation || !annotation.visible ) return;
		binding.element.css({
			left: getFrameOuterLeft(annotation.x) + 'px',
			top: getFrameOuterTop(annotation.y) + 'px',
			width: annotation.width + 'px',
			height: (annotation.height + HEADER_HEIGHT) + 'px',
			zIndex: this._state.frames.length + 8
		});
		binding.body.css('height', annotation.height + 'px');
		binding.title.text(t('lighttable.annotation', {language: this._defaultLanguage}));
		binding.ref.text(t('lighttable.annotationLinkHint'));
		binding.editor.attr('contenteditable', this._canEdit(true) ? 'true' : 'false');
	}

	_updateStageSize() {
		let width = Math.max(5000, this._ui.viewport.innerWidth() || 5000);
		let height = Math.max(5000, this._ui.viewport.innerHeight() || 5000);
		for ( let frame of this._state.frames ) {
			width = Math.max(width, frame.x + frame.width + 220);
			height = Math.max(height, getFrameVisibleBottom(frame.y, frame.height) + 220);
		}
		let annotation = this._getFrameAnnotation();
		if ( annotation && annotation.visible ) {
			width = Math.max(width, annotation.x + annotation.width + 220);
			height = Math.max(height, getFrameVisibleBottom(annotation.y, annotation.height) + 220);
		}
		this._ui.stage.css({width: width + 'px', height: height + 'px'});
	}

	_updateSelectionStyles() {
		for ( let [frameID, binding] of this._frameElements.entries() ) binding.element.toggleClass('selected', frameID === this._selectedFrameID);
	}

	_updateInspector() {
		let isAnnotation = this._isAnnotationSelection();
		let frame = this._getSelectedFrame();
		let annotation = this._getFrameAnnotation();
		if ( !frame && !(isAnnotation && annotation && annotation.visible) ) {
			if ( this._propertiesView ) this._propertiesView.setSelectionState(null);
			return;
		}
		if ( isAnnotation ) {
			if ( this._propertiesView ) this._propertiesView.setSelectionState({
				isAnnotation: true,
				showImageFields: false,
				name: t('metadata.annotation'),
				ref: '',
				note: t('lighttable.annotationInspectorNote'),
				fields: {
					x: annotation.x,
					y: annotation.y,
					width: annotation.width,
					height: annotation.height,
					imageX: '',
					imageY: '',
					imageWidth: '',
					imageHeight: ''
				}
			});
			return;
		}
		let asset = this._resolvedAssets.get(frame.reference) || null;
		if ( this._propertiesView ) this._propertiesView.setSelectionState({
			isAnnotation: false,
			showImageFields: true,
			name: asset && asset.title ? asset.title : (frame.label || t('lighttable.frame')),
			ref: '',
			note: asset && asset.kind === 'layer' ? t('lighttable.layerInspectorNote') : '',
			fields: {
				x: frame.x,
				y: frame.y,
				width: frame.width,
				height: frame.height,
				imageX: frame.imageX,
				imageY: frame.imageY,
				imageWidth: frame.imageWidth,
				imageHeight: frame.imageHeight
			}
		});
	}

	_syncTitleInput() {
		if ( !this._propertiesView ) return;
		let languageID = this._propertiesView.getTitleLanguage();
		this._propertiesView.setTitleValue(this.getTitleForLanguage(languageID), languageID);
	}

	_syncAnnotationEditor(force = false) {
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		let annotation = this._getFrameAnnotation();
		if ( !binding || !annotation || !annotation.visible ) return;
		let nextHTML = getFrameAnnotationHTML(annotation.annotationMap, this._defaultLanguage, '', '');
		if ( force || binding.editor.html() !== nextHTML ) binding.editor.html(nextHTML);
		binding.editor.attr('contenteditable', this._canEdit(true) ? 'true' : 'false');
		binding.editor.attr('title', 'Cmd/Ctrl-Klick oeffnet ein Linkziel');
	}

	_captureAnnotationSelection() {
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		if ( !binding || binding.editor.length === 0 ) {
			this._annotationSelectionRange = null;
			return null;
		}
		let editor = binding.editor.get(0);
		let selection = window.getSelection ? window.getSelection() : null;
		if ( !selection || selection.rangeCount === 0 ) {
			this._annotationSelectionRange = null;
			return null;
		}
		let range = selection.getRangeAt(0);
		if ( !editor.contains(range.commonAncestorContainer) ) {
			this._annotationSelectionRange = null;
			return null;
		}
		this._annotationSelectionRange = range.cloneRange();
		return this._annotationSelectionRange;
	}

	_restoreAnnotationSelection() {
		if ( !this._annotationSelectionRange || !window.getSelection ) return null;
		let selection = window.getSelection();
		selection.removeAllRanges();
		selection.addRange(this._annotationSelectionRange);
		return this._annotationSelectionRange;
	}

	_syncAnnotationFromEditor() {
		if ( !this._canEdit(true) ) return;
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		let annotation = this._getFrameAnnotation();
		if ( !binding || !annotation || !annotation.visible ) return;
		let html = String(binding.editor.html() || '').trim();
		if ( html === '<br>' || html === '<div><br></div>' || html === '<p><br></p>' ) html = '';
		annotation.annotationMap = updateFrameAnnotationMap(annotation.annotationMap, this._defaultLanguage, html);
		this._captureAnnotationSelection();
		this._setDirty();
	}

	_setDirty(force = null, notify = true) {
		let nextDirty = (force == null) ? (JSON.stringify(this._state) !== JSON.stringify(this._baseline)) : !!force;
		this._dirty = nextDirty;
		if ( this._propertiesView ) this._propertiesView.setDirtyState(nextDirty);
		this._refreshDebugXML();
		this.updateUI();
		if ( notify ) this.emitIntent('lighttable-editor:changed', {dirty: nextDirty, title: this.getPrimaryTitle()});
	}

	updateUI() {
		let canEdit = this._canEdit(true);
		let isAnnotation = this._isAnnotationSelection();
		let frame = this._getSelectedFrame();
		let asset = frame ? (this._resolvedAssets.get(frame.reference) || null) : null;
		let hasAnnotation = this._hasVisibleAnnotation();
		if ( this._ui.optionsButton ) this._ui.optionsButton.setEnabled(this._lightTable != null);
		if ( this._ui.viewportWrapper ) this._ui.viewportWrapper.toggleClass('yl-lighttable-readonly', !canEdit);
		for ( let binding of this._frameElements.values() ) {
			if ( binding.editor ) binding.editor.attr('contenteditable', canEdit ? 'true' : 'false');
			if ( binding.element ) {
				binding.element.find('.ui-resizable-handle')
					.toggle(canEdit)
					.attr('aria-hidden', canEdit ? 'false' : 'true');
			}
		}
		if ( this._propertiesView ) this._propertiesView.setControlState({
			canEdit: canEdit,
			dirty: this._dirty,
			hasAnnotation: hasAnnotation,
			isAnnotation: isAnnotation,
			hasSelection: !!(frame || isAnnotation),
			canOpen: !!(frame && asset && asset.quickInfo instanceof YLQuickInfo),
			canAdjustFrame: !!(canEdit && frame && asset && asset.view),
			canScaleFrame: !!(canEdit && frame && asset && asset.view)
		});
	}

	_canEdit(silent = true) {
		return this.emitIntent('lighttable-editor:can-edit', {silent}) === true;
	}

	_getProjectLanguages() {
		return this._projectLanguages;
	}

	_getProjectLanguageIDs() {
		let ids = this._getProjectLanguages().map((language) => String(language && (language.languageId || language.id || language) || '').trim()).filter((languageID) => languageID.length > 0);
		if ( ids.length === 0 ) ids.push(this._defaultLanguage);
		return Array.from(new Set(ids));
	}

	_getFrame(frameID) {
		return this._state.frames.find((frame) => frame && frame.id === frameID) || null;
	}

	_getFrameIndex(frameID) {
		return this._state.frames.findIndex((frame) => frame && frame.id === frameID);
	}

	_getFrameAnnotation() {
		return this._state && this._state.frameAnnotation ? this._state.frameAnnotation : null;
	}

	_hasVisibleAnnotation() {
		let annotation = this._getFrameAnnotation();
		return !!(annotation && annotation.visible);
	}

	_isAnnotationSelection(frameID = this._selectedFrameID) {
		return frameID === ANNOTATION_FRAME_ID;
	}

	_getSelectedFrame() {
		if ( this._isAnnotationSelection() ) return null;
		return this._selectedFrameID ? this._getFrame(this._selectedFrameID) : null;
	}

	_selectFrame(frameID, bringToFront = false) {
		if ( bringToFront && !this._isAnnotationSelection(frameID) ) this._bringFrameToFront(frameID);
		this._selectedFrameID = frameID;
		this._updateSelectionStyles();
		this._updateInspector();
		this.updateUI();
	}

	_bringFrameToFront(frameID) {
		if ( !this._canEdit(true) ) return;
		let index = this._getFrameIndex(frameID);
		if ( index < 0 || index === this._state.frames.length - 1 ) return;
		let frame = this._state.frames.splice(index, 1)[0];
		this._state.frames.push(frame);
		for ( let [frameIndex, currentFrame] of this._state.frames.entries() ) this._applyFrameVisual(currentFrame, frameIndex);
		this._setDirty();
	}

	_ensureAnnotationDefaults() {
		let annotation = this._getFrameAnnotation();
		if ( !annotation ) return;
		for ( let languageID of this._getProjectLanguageIDs() ) {
			let current = String(annotation.annotationMap[languageID] || '').trim();
			if ( current.length === 0 ) annotation.annotationMap = updateFrameAnnotationMap(annotation.annotationMap, languageID, '...');
		}
	}

	_toggleAnnotation() {
		if ( !this._canEdit(false) ) return;
		let annotation = this._getFrameAnnotation();
		if ( !annotation ) return;
		annotation.visible = !annotation.visible;
		if ( annotation.visible ) {
			this._ensureAnnotationDefaults();
			this._selectedFrameID = ANNOTATION_FRAME_ID;
		} else if ( this._isAnnotationSelection() ) {
			this._selectedFrameID = (this._state.frames.length > 0) ? this._state.frames[this._state.frames.length - 1].id : null;
			this._annotationSelectionRange = null;
		}
		this._render();
		this._setDirty();
		if ( annotation.visible ) this._focusAnnotationEditor();
	}

	_focusAnnotationEditor() {
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		if ( binding && binding.editor && binding.editor.length > 0 ) binding.editor.trigger('focus');
	}

	_removeSelectedEntity() {
		if ( this._isAnnotationSelection() ) {
			this._toggleAnnotation();
			return;
		}
		this._removeSelectedFrame();
	}

	async _copyXMLToClipboard() {
		let xml = this.getSerializedXML();
		try {
			if ( typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function' ) {
				await navigator.clipboard.writeText(xml);
				return true;
			}
		} catch (error) {
			// Fallback below.
		}
		this._showXMLPreview();
		let textarea = this._propertiesView ? this._propertiesView.getDebugTextarea() : null;
		if ( textarea ) {
			textarea.focus();
			textarea.select();
			try {
				return document.execCommand('copy');
			} catch (error) {
				this.emitIntent('lighttable-editor:show-info', {title: t('lighttable.copyXML'), message: t('lighttable.copyFailed')});
			}
		}
		return false;
	}

	_showXMLPreview() {
		this._refreshDebugXML();
		if ( this._propertiesView ) this._propertiesView.showDebugXML();
	}

	_refreshDebugXML() {
		if ( this._propertiesView ) this._propertiesView.setDebugXML(this.getSerializedXML());
	}

	async _ensureFrameAsset(frame) {
		if ( this._disposed || !frame || !frame.reference ) return null;
		if ( this._resolvedAssets.has(frame.reference) ) return this._resolvedAssets.get(frame.reference);
		if ( this._assetPromises.has(frame.reference) ) return this._assetPromises.get(frame.reference);
		const reference = frame.reference;
		const promise = Promise.resolve().then(() => {
			if ( this._disposed || this._assetPromises.get(reference) !== promise ) return null;
			return this._resolveReferenceAsset(reference);
		}).catch(() => null).then((asset) => {
			if ( this._disposed || this._assetPromises.get(reference) !== promise ) return null;
			this._assetPromises.delete(reference);
			this._resolvedAssets.set(reference, asset);
			// Loading is shared by reference, but every occurrence has its own
			// frame and DOM binding (including duplicates added while loading).
			for ( const [index, currentFrame] of this._state.frames.entries() ) {
				if ( currentFrame.reference === reference ) this._applyFrameVisual(currentFrame, index);
			}
			this._updateInspector();
			this.updateUI();
			return asset;
		});
		this._assetPromises.set(reference, promise);
		return promise;
	}

	async _resolveReferenceAsset(reference) {
		let base = await this._loadBaseByReference(reference);
		let quickInfo = await this._loadQuickInfoByReference(reference, base);
		let resolved = await this._resolveContentContext(base, quickInfo);
		if ( !resolved || !resolved.view ) return null;
		let imageUrl = await Promise.resolve(this.emitIntent('lighttable-editor:get-image', {
			baseID: resolved.view.id,
			size: 'HI_PREVIEW'
		})).catch(() => null);
		return {
			quickInfo: quickInfo instanceof YLQuickInfo ? quickInfo : (resolved.quickInfo instanceof YLQuickInfo ? resolved.quickInfo : null),
			view: resolved.view,
			layer: resolved.layer,
			kind: resolved.kind,
			title: resolved.title,
			imageUrl: imageUrl,
			width: resolved.view.width,
			height: resolved.view.height
		};
	}

	_getReferenceCandidates(reference) {
		let raw = String(reference || '').trim();
		let normalized = normalizeLinkReference(raw);
		let candidates = [];
		if ( raw.length > 0 ) candidates.push(raw);
		if ( normalized.length > 0 ) candidates.push(normalized);
		if ( raw.startsWith('#') ) candidates.push(raw.substring(1));
		let stripped = normalized.length > 0 ? normalized : raw;
		if ( /^[A-Za-z]\d+$/.test(stripped) ) candidates.push(stripped.substring(1));
		return Array.from(new Set(candidates.filter((candidate) => candidate && candidate.length > 0)));
	}

	async _loadBaseByReference(reference) {
		for ( let candidate of this._getReferenceCandidates(reference) ) {
			let base = await Promise.resolve(this.emitIntent('lighttable-editor:get-base', {reference: candidate})).catch(() => null);
			if ( base ) return base;
		}
		return null;
	}

	async _loadQuickInfoByReference(reference, base = null) {
		if ( base && Number.isFinite(base.id) ) {
			let quickInfo = await Promise.resolve(this.emitIntent('lighttable-editor:get-quick-info', {reference: base.id})).catch(() => null);
			if ( quickInfo ) return quickInfo;
		}
		for ( let candidate of this._getReferenceCandidates(reference) ) {
			let quickInfo = await Promise.resolve(this.emitIntent('lighttable-editor:get-quick-info', {reference: candidate})).catch(() => null);
			if ( quickInfo ) return quickInfo;
		}
		return null;
	}

	async _resolveContentContext(base, quickInfo = null) {
		if ( base instanceof YLObject ) {
			let view = base.defaultView || (Array.isArray(base.views) ? base.views.find((entry) => entry instanceof YLView) : null);
			if ( !view ) return null;
			let viewInfo = await Promise.resolve(this.emitIntent('lighttable-editor:get-quick-info', {reference: view.id})).catch(() => null);
			return {
				kind: 'view',
				view: view,
				layer: null,
				quickInfo: viewInfo,
				title: (quickInfo && quickInfo.title) ? quickInfo.title : ((viewInfo && viewInfo.title) ? viewInfo.title : (view.uuid || ('V' + view.id)))
			};
		}
		if ( base instanceof YLView ) {
			return {
				kind: 'view',
				view: base,
				layer: null,
				quickInfo: quickInfo,
				title: (quickInfo && quickInfo.title) ? quickInfo.title : (base.uuid || ('V' + base.id))
			};
		}
		if ( base instanceof YLLayer ) {
			let layerInfo = quickInfo || await Promise.resolve(this.emitIntent('lighttable-editor:get-quick-info', {reference: base.id})).catch(() => null);
			let view = layerInfo && Number.isFinite(layerInfo.relatedID)
				? await Promise.resolve(this.emitIntent('lighttable-editor:get-base', {reference: layerInfo.relatedID})).catch(() => null)
				: null;
			if ( !(view instanceof YLView) ) return null;
			return {
				kind: 'layer',
				view: view,
				layer: base,
				quickInfo: layerInfo,
				title: (layerInfo && layerInfo.title) ? layerInfo.title : (base.uuid || ('L' + base.id))
			};
		}
		return null;
	}

	_parseTransferItems(event) {
		let payload = readLegacyTransfer(event);
		if ( !payload ) return [];
		return payload.items.filter((item) => ['HIObject', 'HIView', 'HILayer'].includes(item.type));
	}

	_hasSupportedTransferItem(event) {
		return this._parseTransferItems(event).some((item) => {
			let type = String(item && item.type || '').trim();
			return ['HIObject', 'HIView', 'HILayer'].includes(type);
		});
	}

	_handleDragOver(event) {
		if ( !this._canEdit(true) || !this._hasSupportedTransferItem(event) ) return;
		event.preventDefault();
		if ( event.originalEvent && event.originalEvent.dataTransfer ) event.originalEvent.dataTransfer.dropEffect = 'copy';
		this._ui.viewportWrapper.addClass('drop-active');
	}

	_handleDragLeave(event) {
		if ( !event || !event.currentTarget ) return;
		let related = event.originalEvent ? event.originalEvent.relatedTarget : null;
		if ( related && $.contains(event.currentTarget, related) ) return;
		this._ui.viewportWrapper.removeClass('drop-active');
	}

	async _handleDrop(event) {
		if ( !this._canEdit(false) ) return;
		event.preventDefault();
		this._ui.viewportWrapper.removeClass('drop-active');
		let items = this._parseTransferItems(event);
		if ( items.length === 0 ) return;
		let addedFrame = null;
		for ( let item of items ) {
			let created = await this._createFrameFromTransferItem(item);
			if ( created ) addedFrame = created;
		}
		if ( addedFrame ) {
			this._selectFrame(addedFrame.id, true);
			this._render();
			this._setDirty();
		}
	}

	async _createFrameFromTransferItem(item) {
		let base = null;
		if ( item && item.baseID != null ) base = await Promise.resolve(this.emitIntent('lighttable-editor:get-base', {reference: item.baseID})).catch(() => null);
		let quickInfo = null;
		if ( item && item.baseID != null ) quickInfo = await Promise.resolve(this.emitIntent('lighttable-editor:get-quick-info', {reference: item.baseID})).catch(() => null);
		let resolved = await this._resolveContentContext(base, quickInfo);
		if ( !resolved || !resolved.view ) return null;

		let reference = resolved.view.uuid || String(resolved.view.id);
		let frame = (resolved.kind === 'layer')
			? createFrameFromLayer(resolved.layer, resolved.view, reference, this._state.frames.length, resolved.title)
			: createFrameFromView(resolved.view, reference, this._state.frames.length, 160, resolved.title);
		this._state.frames.push(frame);
		return frame;
	}

	_duplicateSelectedFrame() {
		let frame = this._getSelectedFrame();
		if ( !frame || !this._canEdit(false) ) return;
		let duplicate = createFrameFromView({width: frame.imageWidth, height: frame.imageHeight, uuid: frame.reference}, frame.reference, this._state.frames.length, Math.max(frame.width, frame.height), frame.label);
		duplicate.x = frame.x + 24;
		duplicate.y = frame.y + 24;
		duplicate.width = frame.width;
		duplicate.height = frame.height;
		duplicate.imageX = frame.imageX;
		duplicate.imageY = frame.imageY;
		duplicate.imageWidth = frame.imageWidth;
		duplicate.imageHeight = frame.imageHeight;
		duplicate.label = frame.label;
		this._state.frames.push(duplicate);
		this._selectedFrameID = duplicate.id;
		this._render();
		this._setDirty();
	}

	_removeSelectedFrame() {
		let frame = this._getSelectedFrame();
		if ( !frame || !this._canEdit(false) ) return;
		this._state.frames = this._state.frames.filter((entry) => entry && entry.id !== frame.id);
		this._selectedFrameID = (this._state.frames.length > 0) ? this._state.frames[this._state.frames.length - 1].id : (this._hasVisibleAnnotation() ? ANNOTATION_FRAME_ID : null);
		this._render();
		this._setDirty();
	}

	_fitSelectedFrame() {
		let frame = this._getSelectedFrame();
		let asset = frame ? (this._resolvedAssets.get(frame.reference) || null) : null;
		if ( !frame || !asset || !asset.view || !this._canEdit(false) ) return;
		Object.assign(frame, fitFrameToImage(frame, asset));
		this._applyFrameVisual(frame, this._getFrameIndex(frame.id));
		this._updateStageSize();
		this._updateInspector();
		this._setDirty();
	}

	_fitSelectedFrameToThumb() {
		let frame = this._getSelectedFrame();
		let asset = frame ? (this._resolvedAssets.get(frame.reference) || null) : null;
		if ( !frame || !asset || !asset.view || !this._canEdit(false) ) return;
		Object.assign(frame, fitFrameToThumbnail(frame, asset));
		this._applyFrameVisual(frame, this._getFrameIndex(frame.id));
		this._updateStageSize();
		this._updateInspector();
		this._setDirty();
	}

	_scaleSelectedFrame(factor) {
		let frame = this._getSelectedFrame();
		let asset = frame ? (this._resolvedAssets.get(frame.reference) || null) : null;
		if ( !frame || !asset || !asset.view || !this._canEdit(false) ) return;
		Object.assign(frame, scaleFrameImage(frame, asset, factor));
		this._applyFrameVisual(frame, this._getFrameIndex(frame.id));
		this._updateInspector();
		this._setDirty();
	}

	_insertAnnotationLink() {
		if ( !this._canEdit(false) || !this._hasVisibleAnnotation() ) return;
		let binding = this._frameElements.get(ANNOTATION_FRAME_ID);
		if ( !binding || binding.editor.length === 0 ) return;
		let range = this._restoreAnnotationSelection() || this._captureAnnotationSelection();
		if ( !range || range.collapsed ) {
			this.emitIntent('lighttable-editor:show-info', {title: t('lighttable.insertLinkTitle'), message: t('lighttable.selectLinkText')});
			return;
		}
		let editor = binding.editor.get(0);
		if ( !editor.contains(range.commonAncestorContainer) ) {
			this.emitIntent('lighttable-editor:show-info', {title: t('lighttable.insertLinkTitle'), message: t('lighttable.selectionOutsideAnnotation')});
			return;
		}
		let reference = window.prompt(t('lighttable.linkTargetPrompt'), '');
		let normalizedReference = normalizeLinkReference(reference);
		if ( normalizedReference.length === 0 ) return;
		let link = document.createElement('a');
		link.setAttribute('href', '#' + normalizedReference);
		link.setAttribute('class', 'yl-lighttable-annotation-link');
		link.setAttribute('data-ref', normalizedReference);
		let contents = range.extractContents();
		if ( !contents || contents.childNodes.length === 0 ) {
			link.textContent = range.toString();
		} else link.appendChild(contents);
		range.insertNode(link);
		range.setStartAfter(link);
		range.collapse(true);
		let selection = window.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		this._captureAnnotationSelection();
		this._syncAnnotationFromEditor();
	}

	async _openAnnotationLinkFromTarget(target) {
		let reference = $(target).attr('data-ref') || $(target).attr('href');
		await this._openReferenceLink(reference);
	}

	async _openReferenceLink(reference) {
		let quickInfo = await this._loadQuickInfoByReference(reference).catch(() => null);
		if ( quickInfo instanceof YLQuickInfo ) {
			return this.emitIntent('lighttable-editor:open-content', {quickInfo}) === true;
		}
		this.emitIntent('lighttable-editor:show-info', {title: t('lighttable.linkNotFoundTitle'), message: t('lighttable.linkNotFound')});
		return false;
	}

	_showContextMenu(event = null, frameID = this._selectedFrameID) {
		if ( !this._ui.contextMenu ) return;
		this._updateContextMenuState(frameID);
		let clientX = 0;
		let clientY = 0;
		if ( event && Number.isFinite(event.x) && Number.isFinite(event.y) ) {
			clientX = event.x;
			clientY = event.y;
		} else if ( event ) {
			clientX = event && event.originalEvent ? event.originalEvent.clientX : (event.clientX || 0);
			clientY = event && event.originalEvent ? event.originalEvent.clientY : (event.clientY || 0);
		} else if ( this._ui.optionsButton && this._ui.optionsButton.ui && this._ui.optionsButton.ui.length > 0 ) {
			let offset = this._ui.optionsButton.ui.offset();
			clientX = offset ? offset.left + 28 : 0;
			clientY = offset ? offset.top + 22 : 0;
		}
		this._ui.contextMenu.showAt(clientX, clientY);
	}

	_hideContextMenu() {
		if ( this._ui.contextMenu ) this._ui.contextMenu.hide();
	}

	_updateContextMenuState(frameID = this._selectedFrameID) {
		let isAnnotation = this._isAnnotationSelection(frameID);
		let frame = isAnnotation ? null : this._getFrame(frameID);
		let asset = frame ? (this._resolvedAssets.get(frame.reference) || null) : null;
		let canEdit = this._canEdit(true);
		let hasFrame = !!frame;
		let hasAnnotation = this._hasVisibleAnnotation();
		let infoTitle = t('lighttable.canvas');
		if ( hasFrame ) infoTitle = asset && asset.title ? asset.title : (frame.label || frame.reference || t('lighttable.frame'));
		else if ( isAnnotation ) infoTitle = t('lighttable.annotationFrame');
		this._ui.contextMenuItems.info.text(infoTitle);
		this._ui.contextMenuItems.remove.text(isAnnotation ? t('lighttable.removeAnnotation') : t('lighttable.remove'));
		this._ui.contextMenuItems.annotation.text(hasAnnotation ? t('lighttable.removeAnnotation') : t('lighttable.addAnnotation'));
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.open, hasFrame);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.duplicate, hasFrame);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.remove, hasFrame || isAnnotation);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.fit, hasFrame);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.thumb, hasFrame);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.zoomIn, hasFrame);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.zoomOut, hasFrame);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.insertLink, isAnnotation);
		this._ui.contextMenuItems.sepFrame.toggleClass('d-none', !(hasFrame || isAnnotation));
		this._ui.contextMenuItems.sepXml.toggleClass('d-none', false);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.open, hasFrame && asset && asset.quickInfo instanceof YLQuickInfo);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.duplicate, hasFrame && canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.remove, (hasFrame || isAnnotation) && canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.fit, hasFrame && canEdit && asset && asset.view);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.thumb, hasFrame && canEdit && asset && asset.view);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.zoomIn, hasFrame && canEdit && asset && asset.view);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.zoomOut, hasFrame && canEdit && asset && asset.view);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.annotation, canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.insertLink, isAnnotation && canEdit);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.showXML, true);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.copyXML, true);
	}

	async _handleContextMenuAction(action) {
		if ( !action ) return;
		if ( action === 'OPEN_FRAME' ) await this._openSelectedFrame();
		if ( action === 'DUPLICATE_FRAME' ) this._duplicateSelectedFrame();
		if ( action === 'REMOVE_SELECTED' ) this._removeSelectedEntity();
		if ( action === 'FIT_FRAME' ) this._fitSelectedFrame();
		if ( action === 'FIT_THUMB' ) this._fitSelectedFrameToThumb();
		if ( action === 'ZOOM_IN' ) this._scaleSelectedFrame(1.15);
		if ( action === 'ZOOM_OUT' ) this._scaleSelectedFrame(1 / 1.15);
		if ( action === 'TOGGLE_ANNOTATION' ) this._toggleAnnotation();
		if ( action === 'INSERT_ANNOTATION_LINK' ) this._insertAnnotationLink();
		if ( action === 'SHOW_XML' ) this._showXMLPreview();
		if ( action === 'COPY_XML' ) await this._copyXMLToClipboard();
		this._hideContextMenu();
	}

	async _openSelectedFrame() {
		let frame = this._getSelectedFrame();
		if ( !frame ) return false;
		return this._openFrame(frame.id);
	}

	async _openFrame(frameID) {
		let frame = this._getFrame(frameID);
		if ( !frame ) return false;
		let asset = this._resolvedAssets.get(frame.reference) || await this._ensureFrameAsset(frame);
		if ( !asset || !(asset.quickInfo instanceof YLQuickInfo) ) return false;
		return this.emitIntent('lighttable-editor:open-content', {quickInfo: asset.quickInfo}) === true;
	}
}
