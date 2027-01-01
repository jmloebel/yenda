import YLQuickInfoUI from './YLQuickInfoUI.js';
import YLEventData from '../events/YLEventData.js';
import {createLegacyTransferPayload, writeLegacyTransfer} from '../util/LegacyTransfer.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLContentList {
	constructor(component=null, options={}) {
		this._ui = {
			template: '<ol class="ylcontentslist"></ol>'
		}
		this._model = [];
		this._modelUI = [];
		this._component = component;
		this._options = Object.assign({autoLoadPreviews: true}, options || {});
		this._displayStyle = 'icon';
				
		this._ui.element = $(this._ui.template);
		this._ui.element.addClass('display-icon');
//		this._ui.element.sortable();
	}
	
	get contents() {
		return this._model;
	}
	set contents(contents) {
		if ( contents == null ) contents = [];
		this._model = contents;
		this._createUIElements();
	} 
	
	get ui() {
		return this._ui.element;
	}

	get itemUIs() {
		return this._modelUI.slice();
	}

	updateContent(content) {
		const index = this._model.findIndex(item => item.baseID === content.baseID);
		if ( index < 0 || !this._modelUI[index] ) return false;
		this._model[index] = content;
		this._modelUI[index].setContent(content);
		return true;
	}

	updateLanguage() {
		for ( let itemUI of this._modelUI ) itemUI.updateUI();
	}

	get displayStyle() {
		return this._displayStyle;
	}
	set displayStyle(style) {
		this._displayStyle = (style === 'list') ? 'list' : 'icon';
		this._ui.element.toggleClass('display-list', this._displayStyle === 'list');
		this._ui.element.toggleClass('display-icon', this._displayStyle !== 'list');
	}
	
	get selection() {
		let items = [];
		for (let uielement of this._modelUI) if ( uielement.selected ) items.push(this.contents[uielement.ui.index()]);
		return items;
	}

	clearSelection() {
		for (let uielement of this._modelUI) uielement.selected = false;
	}

	selectIndex(index, preserveSelection=false) {
		if ( !Number.isInteger(index) || index < 0 || index >= this._modelUI.length ) return false;
		if ( !preserveSelection ) this.clearSelection();
		this._modelUI[index].selected = true;
		return true;
	}

	ensureSelectionForElement(element) {
		let item = $(element).closest('li');
		if ( item.length === 0 ) return false;
		let index = item.index();
		if ( !Number.isInteger(index) || index < 0 || index >= this._modelUI.length ) return false;
		if ( this._modelUI[index].selected ) return true;
		return this.selectIndex(index);
	}
	
	_createUIElements() {
		this._modelUI = [];
		this._ui.element.empty();
		for (let content of this._model) {
			let infoUI = new YLQuickInfoUI(content, true);
			this._modelUI.push(infoUI);
			this._ui.element.append(infoUI.ui);
			if ( this._options.autoLoadPreviews !== false && infoUI.needsPreview ) YLEditor.gui.loadPreview(infoUI);
			
			// attach selection listener
			infoUI.ui.on('mousedown', new YLEventData(infoUI,this), this.selectionListener);
			// attach content listener
			infoUI.ui.on('dblclick', new YLEventData(infoUI,this), this.contentListener);
			// drag support
			infoUI.ui.attr('draggable', true);
			infoUI.ui.on('dragstart', new YLEventData(infoUI,this), this.dragStartListener);
		}
	}
	
	selectionListener(event) {
		if ( event.originalEvent && event.originalEvent.button === 2 ) return;
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof YLQuickInfoUI) || !(evdata.caller instanceof YLContentList) ) return;
		let list = evdata.caller;
		let infoUI = evdata.data;
		let ctrlselect = event.originalEvent.metaKey || event.originalEvent.ctrlKey;
		let shiftselect = event.originalEvent.shiftKey;

		// single selection
		if ( !shiftselect && !ctrlselect ) for (let uielement of list._modelUI) uielement.selected = false;
		
		// shift selection
		if ( shiftselect ) {
			let minIndex = infoUI.ui.index(), maxIndex = minIndex;
			for (let uielement of list._modelUI) if ( uielement.selected ) {
				minIndex = Math.min(minIndex, uielement.ui.index());
				maxIndex = Math.max(maxIndex, uielement.ui.index());
			};
			for (let index = minIndex; index <= maxIndex; index++) list._modelUI[index].selected = true;
		}

		if ( ctrlselect ) infoUI.selected = !infoUI.selected; else infoUI.selected = true;
	}
	
	contentListener(event) {
		event.preventDefault();
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof YLQuickInfoUI) || !(evdata.caller instanceof YLContentList) ) return;
		let list = evdata.caller;
		let infoUI = evdata.data;
		let content = list.contents[infoUI.ui.index()];
		if ( !content ) return;
		if ( !infoUI.selected ) list.selectIndex(infoUI.ui.index());
		let handled = undefined;
		if ( list._component && typeof list._component.handleViewIntent === 'function' ) handled = list._component.handleViewIntent('content-list-open', {content: content, list: list, infoUI: infoUI}, list);
		void Promise.resolve(handled).then(function(result) {
			if ( result !== true ) YLEditor.gui.openContentEditor(content, list._component);
		});
	}

	dragStartListener(event) {
		let evdata = event.data;
		if ( !(evdata instanceof YLEventData) ) return;
		if ( !(evdata.data instanceof YLQuickInfoUI) || !(evdata.caller instanceof YLContentList) ) return;
		let list = evdata.caller;
		let infoUI = evdata.data;
		let dt = event.originalEvent ? event.originalEvent.dataTransfer : null;
		if ( !dt ) return;
		if ( !infoUI.selected ) {
			for ( let uielement of list._modelUI ) uielement.selected = false;
			infoUI.selected = true;
		}
		let items = [];
		if ( infoUI.selected ) {
			for ( let uielement of list._modelUI ) {
				if ( uielement.selected ) items.push(list.contents[uielement.ui.index()]);
			}
		}
		if ( items.length === 0 ) items = [list.contents[infoUI.ui.index()]];
		let context = {};
		if ( list._component && typeof list._component.handleViewIntent === 'function' ) {
			let dragContext = list._component.handleViewIntent('content-list-drag-context', {items: items, list: list});
			if ( dragContext && typeof dragContext === 'object' ) context = dragContext;
		}
		let effectAllowed = context.effectAllowed ? context.effectAllowed : (context.sourceGroupID ? 'all' : 'link');
		delete context.effectAllowed;
		let payload = createLegacyTransferPayload('YLContentList', items.map(function(content) {
				return {
					baseID: content.baseID || content.id,
					type: content.type || content.base,
					relatedID: content.relatedID,
					uuid: content.uuid,
					title: content.title
				};
			}), context);
		if ( !writeLegacyTransfer(dt, payload, {effectAllowed}) ) event.preventDefault();
	}
	
	
}
