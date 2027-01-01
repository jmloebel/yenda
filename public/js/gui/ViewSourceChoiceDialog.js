import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {t} from '../util/Localization.js';

let dialogSequence=0;

/** Accessible, single-purpose source chooser for full-View inscription OCR. */
export default class ViewSourceChoiceDialog {
	constructor() {
		let id=`yl-ocr-source-${++dialogSequence}`;
		this._ui=$(`<div class="modal fade yl-ocr-source-dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="${id}-title" aria-describedby="${id}-description">
		  <div class="modal-dialog modal-dialog-centered"><div class="modal-content">
		    <div class="modal-header"><h5 class="modal-title" id="${id}-title"></h5><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
		    <div class="modal-body"><p class="yl-ocr-source-description" id="${id}-description"></p><label class="form-label yl-ocr-source-label" for="${id}-select"></label><select id="${id}-select" class="form-select yl-ocr-source-select"></select></div>
		    <div class="modal-footer"><button type="button" class="btn btn-secondary yl-ocr-source-cancel" data-bs-dismiss="modal"></button><button type="button" class="btn btn-primary yl-ocr-source-confirm"></button></div>
		  </div></div>
		</div>`);
		$('body').append(this._ui);
		this.updateLanguage();
	}

	updateLanguage() {
		this._ui.find('.modal-title').text(t('transcription.chooseSourceTitle'));
		this._ui.find('.yl-ocr-source-description').text(t('transcription.chooseSourceDescription'));
		this._ui.find('.yl-ocr-source-label').text(t('transcription.chooseSourceLabel'));
		this._ui.find('.yl-ocr-source-cancel').text(t('common.cancel'));
		this._ui.find('.yl-ocr-source-confirm').text(t('transcription.startRecognition'));
		this._ui.find('.btn-close').attr('aria-label',t('common.close'));
	}

	/** @param list<{id:number,title:string}> sources */
	choose(sources,preferredId=null) {
		if (!Array.isArray(sources) || sources.length===0) return Promise.resolve(null);
		this.updateLanguage();
		let select=this._ui.find('.yl-ocr-source-select').empty();
		for (let source of sources) $('<option></option>').val(String(source.id)).text(source.title).appendTo(select);
		if (preferredId!=null && sources.some((source)=>Number(source.id)===Number(preferredId))) select.val(String(preferredId));
		return new Promise((resolve)=>{
			let completed=false;
			let finish=(value)=>{ if (completed) return; completed=true; resolve(value); };
			this._ui.find('.yl-ocr-source-confirm').off('.yendaocrsource').on('click.yendaocrsource',()=>{
				let id=Number(select.val());
				finish(Number.isSafeInteger(id)&&id>0?id:null); hideModal(this._ui);
			});
			this._ui.one('hidden.bs.modal',()=>finish(null));
			this._ui.one('shown.bs.modal',()=>select.trigger('focus'));
			showModal(this._ui,{backdrop:'static',keyboard:true,focus:true});
		});
	}

	dispose() { hideModal(this._ui); this._ui.remove(); }
}
