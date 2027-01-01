import {hideModal, showModal} from '../util/BootstrapComponents.js';
import {t} from '../util/Localization.js';

let dialogSequence=0;

export function utf16SelectionToScalarRange(text,start,end) {
	let value=String(text==null?'':text), from=Number(start), to=Number(end);
	if (!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<=from||to>value.length) return null;
	let selected=value.slice(from,to);
	if (!selected.trim()) return null;
	let scalarStart=Array.from(value.slice(0,from)).length;
	return {selectionStart:scalarStart,selectionEnd:scalarStart+Array.from(selected).length,selectedText:selected};
}

/** Selects one explicit, immutable-in-request text span from known local evidence. */
export default class MetadataEvidenceDialog {
	constructor() {
		let id=`yl-metadata-evidence-${++dialogSequence}`;
		this._ui=$(`<div class="modal fade yl-metadata-evidence-dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="${id}-title" aria-describedby="${id}-description">
		  <div class="modal-dialog modal-dialog-centered modal-lg"><div class="modal-content">
		    <div class="modal-header"><h5 class="modal-title" id="${id}-title"></h5><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
		    <div class="modal-body">
		      <p class="yl-metadata-evidence-description" id="${id}-description"></p>
		      <div class="row g-2"><div class="col-md-5"><label class="form-label yl-metadata-target-label"></label><div class="form-control form-control-sm yl-metadata-target" aria-live="polite"></div></div>
		      <div class="col-md-7"><label class="form-label yl-metadata-source-label" for="${id}-source"></label><select id="${id}-source" class="form-select form-select-sm yl-metadata-source"></select></div></div>
		      <label class="form-label mt-3 yl-metadata-passage-label" for="${id}-passage"></label>
		      <textarea id="${id}-passage" class="form-control yl-metadata-passage" rows="9" readonly spellcheck="false"></textarea>
		      <p class="form-text yl-metadata-selection-help"></p><div class="invalid-feedback d-block yl-metadata-selection-error" hidden></div>
		    </div>
		    <div class="modal-footer"><button type="button" class="btn btn-secondary yl-metadata-cancel" data-bs-dismiss="modal"></button><button type="button" class="btn btn-primary yl-metadata-confirm"></button></div>
		  </div></div>
		</div>`);
		$('body').append(this._ui);
		this._ui.find('.yl-metadata-source').on('change',()=>this._renderSource());
		this.updateLanguage();
	}

	updateLanguage() {
		this._ui.find('.modal-title').text(t('metadataAssistance.evidenceTitle'));
		this._ui.find('.yl-metadata-evidence-description').text(t('metadataAssistance.evidenceDescription'));
		this._ui.find('.yl-metadata-target-label').text(t('metadataAssistance.targetField'));
		this._ui.find('.yl-metadata-source-label').text(t('metadataAssistance.source'));
		this._ui.find('.yl-metadata-passage-label').text(t('metadataAssistance.passage'));
		this._ui.find('.yl-metadata-selection-help').text(t('metadataAssistance.selectionHelp'));
		this._ui.find('.yl-metadata-selection-error').text(t('metadataAssistance.selectionRequired'));
		this._ui.find('.yl-metadata-cancel').text(t('common.cancel'));
		this._ui.find('.yl-metadata-confirm').text(t('metadataAssistance.createSuggestion'));
		this._ui.find('.btn-close').attr('aria-label',t('common.close'));
	}

	_renderSource() {
		let selected=this._sources?.find((source)=>String(source.id)===String(this._ui.find('.yl-metadata-source').val()));
		this._ui.find('.yl-metadata-passage').val(selected?.text||'');
		this._ui.find('.yl-metadata-selection-error').prop('hidden',true);
	}

	/** @param {Array<object>} sources */
	choose(targetLabel,sources) {
		if (!Array.isArray(sources)||sources.length===0) return Promise.resolve(null);
		this.updateLanguage(); this._sources=sources;
		this._ui.find('.yl-metadata-target').text(String(targetLabel||''));
		let select=this._ui.find('.yl-metadata-source').empty();
		for (let source of sources) $('<option></option>').val(String(source.id)).text(source.label).appendTo(select);
		this._renderSource();
		return new Promise((resolve)=>{
			let completed=false;
			let finish=(value)=>{ if(completed)return; completed=true; resolve(value); };
			this._ui.find('.yl-metadata-confirm').off('.yendametadataevidence').on('click.yendametadataevidence',()=>{
				let source=this._sources.find((candidate)=>String(candidate.id)===String(select.val()));
				let textarea=this._ui.find('.yl-metadata-passage').get(0);
				let start=Number(textarea?.selectionStart), end=Number(textarea?.selectionEnd);
				if (!source||!Number.isInteger(start)||!Number.isInteger(end)||end<=start) {
					this._ui.find('.yl-metadata-selection-error').prop('hidden',false); textarea?.focus(); return;
				}
				let range=utf16SelectionToScalarRange(source.text,start,end);
				if (!range) { this._ui.find('.yl-metadata-selection-error').prop('hidden',false); textarea.focus(); return; }
				finish({source,...range}); hideModal(this._ui);
			});
			this._ui.one('hidden.bs.modal',()=>finish(null));
			this._ui.one('shown.bs.modal',()=>this._ui.find('.yl-metadata-passage').trigger('focus'));
			showModal(this._ui,{backdrop:'static',keyboard:true,focus:true});
		});
	}

	dispose() { hideModal(this._ui); this._ui.remove(); }
}
