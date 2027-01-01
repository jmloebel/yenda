import MetadataHelper from '../util/MetadataHelper.js';
import {t, tp} from '../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLQuickInfoUI {
	constructor(content, inlist=false) {
		this._content = content;
		this._previewRevision = 0;
		this._ui = {
			template: '<div class="ylquickinfo"><div class="infobar"><div class="infoicon"></div><div class="infotext"></div></div><div class="preview"></div><div class="title"></div><div class="ylquickinfo-match" hidden></div></div>'
		}
		this._ui.listTemplate = '<li>'+this._ui.template+'</li>';
		this._ui.element = (inlist) ? $(this._ui.listTemplate) : $(this._ui.template);
		this._ui.icon = this._ui.element.find('.infoicon');
		this._ui.info = this._ui.element.find('.infotext');
		this._ui.preview = this._ui.element.find('.preview');
		this._ui.title = this._ui.element.find('.title');
		this._ui.match = this._ui.element.find('.ylquickinfo-match');
		this._needsPreview = false;
		if ( (this._content.type == 'HIObject' && this._content.count > 0) || this._content.type == 'HIView' || this._content.type == 'HILayer' )
			if ( this._content.preview == null ) this._needsPreview = true;
		
		this.updateUI();
	}
	
	get selected() {
		return this._ui.element.hasClass('selected');
	}

	setContent(content) {
		this._content = content;
		this._previewRevision++;
		this._needsPreview = ((content.type === 'HIObject' && content.count > 0)
			|| content.type === 'HIView' || content.type === 'HILayer') && content.preview == null;
		// Reuse the row and its handlers/selection; only its displayed data changes.
		this._ui.preview.empty().css('background-image', '');
		this.updateUI();
	}
	set selected(selected) {
		this._ui.element.removeClass('selected');
		if ( selected ) this._ui.element.addClass('selected');
	}
	
	get needsPreview() {
		return this._needsPreview;
	}

	get previewRevision() {
		return this._previewRevision;
	}
	
	get previewID() {
		if ( this._content.type == 'HIObject' ) return this._content.relatedID;
		return this._content.baseID;
	}

	get ui() {
		return this._ui.element;
	}
	
	countInfo(count, single, multiple) {
		if ( count == 1 ) return single; else return count+' '+multiple;
	}
	
	setPreview(blob) {
		if ( !this._needsPreview ) return;
		this._ui.preview.removeClass().addClass('preview');
		if ( blob ) this._ui.preview.css('background-image',"url('"+blob+"')");
		else this._ui.preview.addClass('error');
		this._needsPreview = false;
	}
	
	updateUI() {
		const itemTypes = {'HIObject':'object', 'HIGroup': 'group', 'HIInscription': 'inscription', 'HILayer': 'layer', 'HIText': 'text', 'HIURL': 'url', 'HILightTable': 'lighttable', 'HIView': 'view' };
		const itemNames = {'HIObject':'types.object', 'HIGroup': 'types.group', 'HIInscription': 'types.inscription', 'HILayer': 'types.layer', 'HIText': 'types.text', 'HIURL': 'types.url', 'HILightTable': 'types.lightTable', 'HIView': 'types.view' };

		// set icon
		this._ui.icon.removeClass().addClass('infoicon').addClass((itemTypes[this._content.type]) ? itemTypes[this._content.type] : '');
		// set title
		this._ui.title.text((this._content.title.length > 0) ? this._content.title : '-');
		if ( this._content.type == 'HIURL' && this._content.title.length == 0 ) this._ui.title.text(this._content.preview);
		// set info
		let info = (itemNames[this._content.type]) ? t(itemNames[this._content.type]) : '';
		if ( this._content.type == 'HIObject' ) info += ' ('+tp('counts.views', this._content.count)+')';
		if ( this._content.type == 'HIView' ) info += ' ('+tp('counts.layers', this._content.count)+')';
		if ( this._content.type == 'HIGroup' ) info += ' ('+tp('counts.elements', this._content.count)+')';
		this._ui.info.text(info);
		// set preview
		this._ui.preview.removeClass().addClass('preview');
		if ( this._needsPreview ) this._ui.preview.addClass('loading');
		else if ( this._content.type == 'HIObject' && this._content.count == 0 ) this._ui.preview.addClass('noview');
		else if ( this._content.type == 'HIURL' ) this._ui.preview.addClass('url');
		else if ( this._content.type == 'HILightTable' ) this._ui.preview.addClass('lighttable');
		else if ( this._content.type == 'HIGroup' ) this._ui.preview.addClass('group');
		
		if ( this._content.preview != null && this._content.type != 'HIURL' )
			this._ui.preview.html(MetadataHelper.richTextToHTML(this._content.preview, false, true));
		this._renderSearchMatch();
	}

	_renderSearchMatch() {
		let match = this._content && this._content.match;
		let snippet = match && match.snippet;
		this._ui.match.empty().attr('hidden', true).removeAttr('title');
		if ( !snippet || typeof snippet !== 'object' ) return;
		let before = typeof snippet.before === 'string' ? snippet.before : '';
		let text = typeof snippet.text === 'string' ? snippet.text : '';
		let after = typeof snippet.after === 'string' ? snippet.after : '';
		if ( before.length === 0 && text.length === 0 && after.length === 0 ) return;
		this._ui.match.append(document.createTextNode(before));
		if ( text.length > 0 ) this._ui.match.append($('<mark></mark>').text(text));
		this._ui.match.append(document.createTextNode(after));
		if ( typeof snippet.field === 'string' && snippet.field.length > 0 ) this._ui.match.attr('title', snippet.field);
		this._ui.match.removeAttr('hidden');
	}
}
