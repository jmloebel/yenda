import YLInscription from '../../model/YLInscription.js';
import YLView from '../../model/YLView.js';
import MetadataEditorControl from '../MetadataEditorControl.js';
import YLBaseTagsControl from '../YLBaseTagsControl.js';
import InscriptionViewerControl from '../InscriptionViewerControl.js';
import LayerViewerControl from '../LayerViewerControl.js';
import GUIView from './GUIView.js';
import UIButton from '../UIButton.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class ObjectContentEditView extends GUIView {
	constructor(defLang) {
		super('Ansicht Details', '#6189CA');
		this._defLang = defLang;

		this.metadataEditor = null;
		this._transcriptionEnabled = false;
		this._transcriptionReview = null;
		this._transcriptionTimer = null;
		this._transcriptionAdoption = null;

		this.initComponents();
		this.updateLanguage();

                // attach listeners
		let contentView = this;
		this._ui.panel.find('.content-view-button').on('click', function() {
			contentView._ui.panel.find('.content-view-button').removeClass('btn-primary').addClass('btn-outline-primary').addClass('bg-light');
			$(this).removeClass('btn-outline-primary').removeClass('bg-light').addClass('btn-primary');
			contentView._ui.panel.find('.content-view').removeClass('d-block').addClass('d-none');
			contentView._ui.panel.find('.content-'+$(this).data('view')+'-view').removeClass('d-none').addClass('d-block');
		})
//                tagsButton.addActionListener(this);

		this.setDisplayPanel(this._ui.panel);
	}

	setTranscriptionEnabled(enabled) {
		this._transcriptionEnabled = enabled === true;
		this._updateTranscriptionAction();
	}

	get editLayersButton() {
		return this._ui.editLayersButton;
	}

	hasChanges() {
		if ( this.metadataEditor != null ) return this.metadataEditor.hasChanges();
		return false;
	}

	setDefaultLanguage(defLang) {
		this._defLang = defLang;
		if ( this._ui.inscriptionViewer && typeof this._ui.inscriptionViewer.setDefaultLanguage === 'function' ) this._ui.inscriptionViewer.setDefaultLanguage(defLang);
		if ( this._ui.layerViewer && typeof this._ui.layerViewer.setDefaultLanguage === 'function' ) this._ui.layerViewer.setDefaultLanguage(defLang);
		if ( this._content ) this.updateContent();
	}

	syncChanges() {
		if ( this.metadataEditor != null ) this.metadataEditor.syncChanges();
	}

	markChangesPending() {
		if ( this.metadataEditor != null ) this.metadataEditor.markChangesPending();
	}

	resetChanges() {
		if ( this.metadataEditor != null ) this.metadataEditor.resetChanges();
		void this.discardTranscription('draft_reset');
	}

	setContentView(content) {
		if (this._content && (!content || Number(this._content.id) !== Number(content.id))) void this.discardTranscription('target_switched');
		this._content = content;
		this.setView();
	}

	updateContent({preserveDraft=false}={}) {
		if ( this._content == null ) {
			this.setNoPreview();
			return;
		}
		// A Layer/parent notification may refresh this preview while its View
		// metadata or Inscription has an unsaved draft. Refresh only the display.
		if ( !preserveDraft && !this.hasChanges() && !this.hasPendingTranscription() ) {
			this.resetChanges();
			if ( this.metadataEditor != null ) this.metadataEditor.setMetadata(this._content.metadata, this._defLang);
		}
		void this.refreshTagCount();
		if ( this._content instanceof YLInscription ) this._ui.inscriptionViewer.setInscription(this._content);
		else this._ui.layerViewer.setView(this._content, true);
		this.updateUI();
	}

	updateMetadataLanguages() {
		if ( this._content == null || this.metadataEditor == null ) return;
		this.metadataEditor.setMetadata(this._content.metadata, this._defLang);
		this.updateUI();
	}

	setView() {
		if ( this._content == null || this._content instanceof YLView ) this.title = t('objects.viewDetails');
		else this.title = t('objects.inscriptionDetails');
		this._ui.tagsButton.setBase(this._content);

		if ( this._content == null ) {
			this.setNoPreview();
			return;
		} else {
			this._ui.previewPanel.removeClass('no-view');
			this._ui.previewPanel.empty();
			this._ui.editPanel.removeClass('no-view');

			if ( this._content instanceof YLView ) {
				this.metadataEditor = new MetadataEditorControl("title", t('metadata.title'), 'source', t('metadata.source'), "comment", t('metadata.annotation'));
				this.metadataEditor.setMetadata(this._content.metadata, this._defLang);
				this._ui.previewPanel.append(this._ui.layerViewer.ui);
				this._ui.layerViewer.setView(this._content);
			} else {
				this.metadataEditor = new MetadataEditorControl("title", t('metadata.title'), null, null, "content", t('metadata.content'));
				this.metadataEditor.setMetadata(this._content.metadata, this._defLang);
				this._ui.inscriptionViewer.setInscription(this._content);
				this._ui.previewPanel.append(this._ui.inscriptionViewer.ui);
			}

		}

		this._ui.editPanel.empty();
		this._ui.editPanel.append(this.metadataEditor.ui);
		this._ui.editPanel.append(this._ui.transcriptionReview);
		this._updateTranscriptionAction();
		void this.refreshTagCount();

		this.updateUI();
	}

	setNoPreview() {
		void this.discardTranscription('target_switched');

		this.setTimeLabel(t('objects.noViews'));
		this._ui.previewPanel.addClass('no-view');
		this._ui.previewPanel.empty();
		this._ui.editPanel.addClass('no-view');
		this._ui.editPanel.empty();
		this._ui.tagsButton.setBase(null);
        }



	setTimeLabel(info) {
		this._ui.toolbarLabel.text(info);
	}

	refreshTagCount() {
		return this._ui.tagsButton.refreshTagCount();
	}

	needsPreview() {
		if ( !this._content ) return false;
		return this._ui.layerViewer.needsPreview();
	}

	setPreviewImage(view, image) {
		this._ui.layerViewer.setPreviewImage(view, image);
	}

	updateUI() {
		let canEdit = this._content != null && this.emitIntent('object-content:can-edit', {silent:true}) === true;
		if (this.metadataEditor) this.metadataEditor.setEditable(canEdit);
		if ( this._content instanceof YLInscription ) this.setTimeLabel(t('objects.inscriptionChanged', {date: MetadataHelper.getFuzzyDate(this._content.timestamp)}));
		else if ( this._content ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._content.timestamp));

		this._ui.editLayersButton.setEnabled(this._content != null && !(this._content instanceof YLInscription) );
		this._ui.tagsButton.setEnabled(this._content != null);
		this._updateTranscriptionAction();
	}

	_updateTranscriptionAction() {
		if (!this.metadataEditor) return;
		let enabled = this._content instanceof YLInscription && this._transcriptionEnabled;
		this.metadataEditor.setTranscriptionAction(enabled ? () => this._requestTranscription() : null, enabled);
	}

	async _requestTranscription() {
		if (!(this._content instanceof YLInscription) || !this._transcriptionEnabled) return;
		if (this.emitIntent('object-content:can-edit', {silent:true}) !== true) return;
		await this.discardTranscription('superseded');
		let context=this.metadataEditor ? this.metadataEditor.getTranscriptionContext() : null;
		if (!context || !context.recordId) return;
		try {
			let evidence=await this.emitIntent('object-content:transcription-evidence',{inscription:this._content,context});
			if (!evidence || !evidence.region || !evidence.viewId) return;
			let request=await this.emitIntent('object-content:request-transcription',Object.assign({},context,evidence,{inscription:this._content}));
			if (!(request && request.suggestionId)) throw new Error('research_assistance_unavailable');
			this._transcriptionReview={suggestionId:request.suggestionId,state:request.state||'REQUESTED',context,evidence,proposal:'',proposalChunks:[]};
			this._renderTranscriptionReview();
			this._scheduleTranscriptionPoll(0);
		} catch (error) {
			this._transcriptionReview={state:'FAILED',failureCode:error?.responseJSON?.error||error?.message||'ocr_failed'};
			this._renderTranscriptionReview();
		}
	}

	_scheduleTranscriptionPoll(delay=1400) {
		if (this._transcriptionTimer) clearTimeout(this._transcriptionTimer);
		this._transcriptionTimer=setTimeout(()=>void this._pollTranscription(),delay);
	}

	async _pollTranscription() {
		let review=this._transcriptionReview;
		if (!(review && review.suggestionId) || !['REQUESTED','RUNNING'].includes(review.state)) return;
		try {
			let status=await this.emitIntent('object-content:transcription-status',{suggestionId:review.suggestionId});
			if (!this._transcriptionReview || this._transcriptionReview.suggestionId!==review.suggestionId) return;
			let localEvidence=this._transcriptionReview.evidence||{};
			Object.assign(this._transcriptionReview,status||{});
			this._transcriptionReview.evidence=Object.assign({},localEvidence,status&&status.evidence?status.evidence:{});
			this._renderTranscriptionReview();
			if (['REQUESTED','RUNNING'].includes(this._transcriptionReview.state)) this._scheduleTranscriptionPoll();
		} catch (error) {
			if (this._transcriptionReview && this._transcriptionReview.suggestionId===review.suggestionId) this._scheduleTranscriptionPoll(3000);
		}
	}

	async _adoptTranscription(mode) {
		let review=this._transcriptionReview;
		if (!(review && review.state==='READY' && typeof review.proposal==='string') || !this.metadataEditor) return;
		let reviewedText=String(this._ui.transcriptionText.val()||'').trim();
		if (!reviewedText) return;
		let current=this.metadataEditor.getTranscriptionContext();
		if (!current) return;
		if (mode==='replace' && current.currentValue) {
			let confirmed=await this.emitIntent('object-content:confirm-transcription-replace',{});
			if (confirmed!==true) return;
		}
		this._setTranscriptionBusy(true);
		let applied=null;
		try {
			// Formatting evidence is retained only while the recognised text itself
			// is unchanged. A researcher correction remains safe regular text and
			// can be styled with the normal Legacy toolbar before Save.
			let chunks=reviewedText===review.proposal && Array.isArray(review.proposalChunks) ? review.proposalChunks : null;
			applied=await this.metadataEditor.applyTranscription(reviewedText,mode,chunks);
			let adoption=await this.emitIntent('object-content:adopt-transcription',{suggestionId:review.suggestionId,reviewedText,finalValue:applied.after,mode});
			if (!(adoption && adoption.adoptionToken)) throw new Error('research_assistance_unavailable');
			this._transcriptionAdoption={suggestionId:review.suggestionId,reviewedText,mode,adoptionToken:adoption.adoptionToken,beforeValue:applied.before};
			this._transcriptionReview=null;
			this._renderTranscriptionReview();
		} catch (error) {
			if (applied) this.metadataEditor.restoreTranscription(applied.before);
			this._transcriptionReview=Object.assign(review,{failureCode:error?.responseJSON?.error||error?.message||'ocr_failed'});
			this._renderTranscriptionReview();
		} finally { this._setTranscriptionBusy(false); }
	}

	async prepareTranscriptionAdoption() {
		if (!this._transcriptionAdoption || !this.metadataEditor) return null;
		let adoption=this._transcriptionAdoption;
		let current=this.metadataEditor.getTranscriptionContext();
		if (!current) return null;
		let refreshed=await this.emitIntent('object-content:adopt-transcription',{suggestionId:adoption.suggestionId,reviewedText:adoption.reviewedText,finalValue:current.currentValue,mode:adoption.mode,adoptionToken:adoption.adoptionToken});
		if (!(refreshed && refreshed.adoptionToken)) throw new Error('research_assistance_adoption_failed');
		adoption.adoptionToken=refreshed.adoptionToken;
		return adoption.adoptionToken;
	}

	markTranscriptionApplied() { this._transcriptionAdoption=null; }

	hasPendingTranscription() { return !!(this._transcriptionReview || this._transcriptionAdoption); }

	async discardTranscription(reason='user_cancelled') {
		if (this._transcriptionTimer) clearTimeout(this._transcriptionTimer);
		this._transcriptionTimer=null;
		let adoption=this._transcriptionAdoption;
		let suggestionId=this._transcriptionReview?.suggestionId||adoption?.suggestionId;
		if (adoption && typeof adoption.beforeValue==='string' && this.metadataEditor) this.metadataEditor.restoreTranscription(adoption.beforeValue);
		this._transcriptionReview=null; this._transcriptionAdoption=null;
		this._renderTranscriptionReview();
		if (suggestionId) { try { await this.emitIntent('object-content:cancel-transcription',{suggestionId,reason}); } catch (error) {} }
	}

	_setTranscriptionBusy(busy) {
		this._ui.transcriptionReview.attr('aria-busy',busy?'true':'false');
		this._ui.transcriptionReview.find('button,textarea').prop('disabled',!!busy);
	}

	_renderTranscriptionReview() {
		let review=this._transcriptionReview;
		this._ui.transcriptionReview.prop('hidden',!review);
		if (!review) return;
		let terminal=['FAILED','STALE','CANCELLED','EXPIRED'].includes(review.state)||!!review.failureCode;
		let ready=review.state==='READY'&&!terminal;
		this._ui.transcriptionStatus.text(t(terminal?'transcription.failed':(ready?'transcription.inscriptionReady':'transcription.processing')));
		this._ui.transcriptionText.toggle(ready).val(ready?(review.proposal||''):'');
		this._ui.transcriptionActions.toggle(ready);
		this._ui.transcriptionCancel.text(t(terminal?'common.close':'transcription.cancel'));
		let evidence=review.evidence||{};
		this._ui.transcriptionSourceLabel.text(t('transcription.sourceView'));
		this._ui.transcriptionSourceName.text(review.evidence?.sourceTitle||'');
		if (evidence.sourceUrl) this._ui.transcriptionEvidence.css({backgroundImage:'url("'+String(evidence.sourceUrl).replace(/"/g,'%22')+'")',backgroundSize:'contain',backgroundPosition:'center'}).show();
		else this._ui.transcriptionEvidence.hide();
	}

	initComponents() {
		this._preferredWidth = 440;
		this._preferredHeight = 460;
		this._preferredGutter = '450px';
		// panel
		this._ui.panelTemplate =
		`<div class="ylobjecteditor-contentview">
<div class="input-group input-group-sm justify-content-center mt-2 mb-1 panel-selector">
  <button class="btn btn-sm btn-primary content-view-button" type="button" data-view="preview"><i class="fas fa-eye"></i> Vorschau</button>
  <button class="btn btn-sm btn-outline-primary bg-light content-view-button" type="button" data-view="properties"><i class="fas fa-pen"></i> Eigenschaften</button>
</div>
<div class="content-view-wrapper">
  <div class="content-preview-view content-view"></div>
  <div class="content-properties-view content-view d-none"></div>
</div>
		</div>`;
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.previewPanel = this._ui.panel.find('.content-preview-view');
		this._ui.editPanel = this._ui.panel.find('.content-properties-view');
		this._ui.transcriptionReview=$(`<section class="yl-transcription-review yl-inscription-transcription-review" hidden role="region" aria-live="polite">
		  <div class="yl-transcription-heading"><span><i class="fas fa-file-lines" aria-hidden="true"></i> <strong></strong></span><span><span class="yl-transcription-source-label badge"></span> <span class="yl-transcription-source-name"></span></span></div>
		  <div class="yl-transcription-evidence" role="img"></div><p class="yl-transcription-status"></p>
		  <textarea class="form-control form-control-sm yl-transcription-text" maxlength="32768"></textarea>
		  <div class="yl-transcription-actions"><button type="button" class="btn btn-sm btn-primary yl-transcription-insert"></button><button type="button" class="btn btn-sm btn-outline-primary yl-transcription-append"></button><button type="button" class="btn btn-sm btn-outline-danger yl-transcription-replace"></button></div>
		  <button type="button" class="btn btn-sm btn-link yl-transcription-cancel"></button>
		</section>`);
		this._ui.transcriptionReview.find('strong').text(t('transcription.reviewTitle'));
		this._ui.transcriptionSourceLabel=this._ui.transcriptionReview.find('.yl-transcription-source-label');
		this._ui.transcriptionSourceName=this._ui.transcriptionReview.find('.yl-transcription-source-name');
		this._ui.transcriptionEvidence=this._ui.transcriptionReview.find('.yl-transcription-evidence');
		this._ui.transcriptionStatus=this._ui.transcriptionReview.find('.yl-transcription-status');
		this._ui.transcriptionText=this._ui.transcriptionReview.find('.yl-transcription-text');
		this._ui.transcriptionActions=this._ui.transcriptionReview.find('.yl-transcription-actions');
		this._ui.transcriptionInsert=this._ui.transcriptionReview.find('.yl-transcription-insert');
		this._ui.transcriptionAppend=this._ui.transcriptionReview.find('.yl-transcription-append');
		this._ui.transcriptionReplace=this._ui.transcriptionReview.find('.yl-transcription-replace');
		this._ui.transcriptionCancel=this._ui.transcriptionReview.find('.yl-transcription-cancel');
		this._ui.transcriptionCancel.on('click',()=>void this.discardTranscription('user_cancelled'));
		this._ui.transcriptionInsert.on('click',()=>void this._adoptTranscription('insert'));
		this._ui.transcriptionAppend.on('click',()=>void this._adoptTranscription('append'));
		this._ui.transcriptionReplace.on('click',()=>void this._adoptTranscription('replace'));
	        // inscription panel
	        this._ui.inscriptionViewer = new InscriptionViewerControl(this._defLang);
	        // view panel (layer viewer)
		this._ui.layerViewer = new LayerViewerControl(this._defLang);
		this._ui.layerViewer.setIntentHandler((intent, payload = {}) => this.emitIntent(intent, payload));

		// toolbar buttons
		this._ui.toolbarTemplate = '<div class="ylobjecteditor-content-info yltoolbar-info">&nbsp;<i class="far fa-clock text-secondary"></i> <span class="info-label text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.toolbarLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.editLayersButton = new UIButton('layereditor');
		this._ui.tagsButton = new YLBaseTagsControl();
		this._ui.toolbar.append(this._ui.editLayersButton.ui);
		this._ui.toolbar.append(this._ui.tagsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);

		this.updateUI();
	}

	updateLanguage() {
		this.title = this._content instanceof YLInscription ? t('objects.inscriptionDetails') : t('objects.viewDetails');
		this._ui.panel.find('.content-view-button[data-view="preview"]').html('<i class="fas fa-eye" aria-hidden="true"></i> ' + t('objects.preview'));
		this._ui.panel.find('.content-view-button[data-view="properties"]').html('<i class="fas fa-pen" aria-hidden="true"></i> ' + t('objects.properties'));
		if ( this.metadataEditor ) {
			if ( this._content instanceof YLInscription ) this.metadataEditor.updateLanguage(t('metadata.title'), null, t('metadata.content'));
			else this.metadataEditor.updateLanguage(t('metadata.title'), t('metadata.source'), t('metadata.annotation'));
		}
		this._ui.tagsButton.updateLanguage();
		this._ui.transcriptionReview.find('strong').text(t('transcription.reviewTitle'));
		this._ui.transcriptionInsert.text(t('transcription.insert'));
		this._ui.transcriptionAppend.text(t('transcription.append'));
		this._ui.transcriptionReplace.text(t('transcription.replace'));
		this._renderTranscriptionReview();
		if ( !this._content ) this.setTimeLabel(t('objects.noViews'));
		else this.updateUI();
	}

}
