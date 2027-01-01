import MetadataHelper from '../util/MetadataHelper.js';

/**
 * @author Jens-Martin Loebel
 */
export default class InscriptionViewerControl {

	constructor(defLang) {
		this._defLang = defLang;
		this._inscription = null;

		this._ui = {};		
		this.initComponents();
	}
	
	get ui() {
		return this._ui.element;
	}

	setDefaultLanguage(defLang) {
		this._defLang = defLang;
		if ( this._inscription != null ) this.setInscription(this._inscription);
	}
	
	setInscription(inscription) {
		this._inscription = inscription;
		
		this._ui.element.find('.ylinscription-viewer-content').empty();
		if ( this._inscription != null ) {
			let preview = MetadataHelper.findValue('HIBase', 'content', this._inscription.metadata, this._defLang);
			let html = MetadataHelper.richTextToHTML(preview, false, true);
			
			this._ui.element.find('.ylinscription-viewer-content').html(html);
		}
	}
	
	initComponents() {
		this._ui.template = '<div class="ylinscription-viewer"><div class="ylinscription-viewer-content ms-2 me-2 ps-2 pe-2"></div></div>';
		this._ui.element = $(this._ui.template);
	}
}
