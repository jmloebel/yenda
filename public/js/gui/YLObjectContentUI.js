import YLInscription from '../model/YLInscription.js';
import YLView from '../model/YLView.js';
import MetadataHelper from '../util/MetadataHelper.js';
import {t, tp} from '../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLObjectContentUI {
	constructor(content, inlist=false, defLang=null) {
		this._content = content;
		this._defLang = defLang;
		this._ui = {
			template: '<div class="ylquickinfo"><div class="infobar"><div class="infoicon"><i class="star fas fa-fw"></i></div><div class="infotext"></div></div><div class="preview"></div><div class="title"></div></div>'
		}
		this._ui.listTemplate = '<li>'+this._ui.template+'</li>';
		this._ui.element = (inlist) ? $(this._ui.listTemplate) : $(this._ui.template);
		this._ui.icon = this._ui.element.find('.infoicon');
		this._ui.info = this._ui.element.find('.infotext');
		this._ui.preview = this._ui.element.find('.preview');
		this._ui.title = this._ui.element.find('.title');
		this._needsPreview = false;
		if ( this._content.base == 'YLView' ) this._needsPreview = true;
		
		this.updateUI();
	}
	
	get selected() {
		return this._ui.element.hasClass('selected');
	}
	set selected(selected) {
		this._ui.element.removeClass('selected');
		if ( selected ) this._ui.element.addClass('selected');
	}

	get starred() {
		return this._ui.element.find('.ylquickinfo').hasClass('starred');
	}
	set starred(starred) {
		this._ui.element.find('.ylquickinfo').removeClass('starred');
		if ( starred ) this._ui.element.find('.ylquickinfo').addClass('starred');
	}
	
	get needsPreview() {
		return this._needsPreview;
	}
	
	get previewID() {
		return this._content.id;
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

	_getDefaultLanguage() {
		if ( this._defLang ) return this._defLang;
		if ( this._content && this._content.metadata && this._content.metadata.length > 0 ) return this._content.metadata[0].language;
		return null;
	}

	_getInscriptionPreviewHTML(maxLength = 128) {
		let preview = MetadataHelper.findValue('HIBase', 'content', this._content.metadata, this._getDefaultLanguage());
		let html = MetadataHelper.richTextToHTML(preview, false, true) || '';
		if ( html.length > maxLength ) {
			html = html.substring(0, maxLength);
			let openTagIndex = html.lastIndexOf('<');
			let closeTagIndex = html.lastIndexOf('>');
			if ( openTagIndex > closeTagIndex ) html = html.substring(0, Math.max(0, openTagIndex - 1));
			html += '...';
		}
		return html;
	}
	
	updateUI() {
		const itemTypes = {'YLInscription': 'inscription', 'YLView': 'view' };
		const itemNames = {'YLInscription': 'types.inscription', 'YLView': 'types.view' };

		// set icon
		this._ui.icon.removeClass().addClass('infoicon').addClass((itemTypes[this._content.base]) ? itemTypes[this._content.base] : '');
		// set title
		let title = MetadataHelper.findValue('HIBase', 'title', this._content.metadata, this._getDefaultLanguage());
		this._ui.title.text( (title && title.length > 0) ? title : '-');

		// set info
		let info = (itemNames[this._content.base]) ? t(itemNames[this._content.base]) : '';
		if ( this._content.base == 'YLView' ) info += ' ('+tp('counts.layers', this._content.layers.length)+')';
		this._ui.info.text(info);
		// set preview
		this._ui.preview.removeClass().addClass('preview');
		if ( this._needsPreview ) this._ui.preview.addClass('loading');
		
		if ( this._content instanceof YLInscription ) {
			this._ui.preview.html(this._getInscriptionPreviewHTML());
		}
	}
}
