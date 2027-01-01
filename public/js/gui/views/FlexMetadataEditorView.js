import YLSimpleTextFieldControl from '../YLSimpleTextFieldControl.js';
import YLRichTextFieldControl from '../YLRichTextFieldControl.js';
import YLBaseTagsControl from '../YLBaseTagsControl.js';
import GUIView from './GUIView.js';
import UIButton from '../UIButton.js';
import MetadataEvidenceDialog from '../MetadataEvidenceDialog.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {parseLegacyRichTextModel} from '../../util/LegacyRichTextCodec.js';
import {toggleCollapse} from '../../util/BootstrapComponents.js';
import {getUILocale, t} from '../../util/Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class FlexMetadataEditorView extends GUIView {
	constructor(templates, base, defLang) {
		super('Metadaten des Objekts', '#6189CA');
		this._templates = templates;
		this._base = base;
		this._defLang = defLang;
		this._metadata = MetadataHelper.resolveMetadataRecords(base);
		this._languageKeys = [];

		this._curLang = null;
		this._metadataAssistanceEnabled=false;
		this._metadataSuggestion=null;
		this._metadataAdoption=null;
		this._evidenceDialog=null;

		this.initComponents();
		this.updateLanguage();

		this._initFields();
		this._buildLanguages();

                // attach listeners
		let oe = this;
		this._ui.resetButton.ui.on('click', function() {oe.resetChanges();});


		this._initBuffer();
		this.setMetadataFields();
		this.updateLanguage();
		this._ui.tagsButton.setBase(this._base);
		void this.refreshTagCount();

		this.setDisplayPanel(this._ui.panel);
	}

	get saveButton() {
		return this._ui.saveButton;
	}

	setMetadataAssistanceEnabled(enabled) {
		this._metadataAssistanceEnabled=enabled===true;
		this._updateMetadataAssistanceActions();
	}

	_recordForLanguage(owner,language) {
		let records=MetadataHelper.resolveMetadataRecords(owner);
		return Array.isArray(records)?records.find((record)=>record&&record.language===language)||null:null;
	}

	_templateEntry(key) {
		let separator=String(key||'').indexOf('.');
		if (separator<1) return null;
		let prefix=key.substring(0,separator), tag=key.substring(separator+1);
		let template=this._templates.find((candidate)=>candidate.namespacePrefix===prefix);
		let entry=template?.entries?.find((candidate)=>candidate.tagname===tag);
		return template&&entry?{template,entry,key}:null;
	}

	_plainEvidence(value,richText) {
		let normalized=String(value==null?'':value).replace(/\r\n?|\f/g,'\n');
		if (!richText) return normalized;
		return parseLegacyRichTextModel(normalized).map((chunk)=>chunk.text).join('');
	}

	_evidenceSources(targetKey) {
		let language=this._curLang, sources=[];
		let owners=[this._base,...(Array.isArray(this._base?.views)?this._base.views:[])];
		for (let owner of owners) {
			let record=this._recordForLanguage(owner,language);
			if (!record||!Number.isFinite(Number(record.id))) continue;
			let entityTitle=MetadataHelper.findValue('HIBase','title',owner.metadata,language)
				|| MetadataHelper.findValue('dc','title',owner.metadata,language)
				|| (owner===this._base?t('metadataAssistance.objectSource'):t('metadataAssistance.contentSource',{id:owner.id}));
			for (let content of record.contents||[]) {
				let key=String(content?.key||'');
				if (!key||(owner===this._base&&key===targetKey)) continue;
				let descriptor=this._templateEntry(key);
				if (!descriptor) continue;
				let text=this._plainEvidence(content.value,descriptor.entry.richText===true);
				if (!text.trim()) continue;
				let fieldTitle=MetadataHelper.getTemplateKeyDisplayName(descriptor.template,descriptor.entry,getUILocale())||key;
				sources.push({id:`${owner.id}:${record.id}:${key}`,ownerId:Number(owner.id),ownerUuid:String(owner.uuid||''),recordId:Number(record.id),key,language,richText:descriptor.entry.richText===true,text,label:`${entityTitle} · ${fieldTitle}`});
			}
		}
		return sources;
	}

	_targetContext(key) {
		let descriptor=this._templateEntry(key), record=this._recordForLanguage(this._base,this._curLang), field=this._ui.metadataFields[key];
		if (!descriptor||!record||!field) return null;
		this._syncToBuffer();
		return {key,template:descriptor.template,entry:descriptor.entry,recordId:Number(record.id),language:this._curLang,currentValue:String(this._metadataBuffer[this._curLang]?.[key]||''),field,label:MetadataHelper.getTemplateKeyDisplayName(descriptor.template,descriptor.entry,getUILocale())||key};
	}

	_updateMetadataAssistanceActions() {
		let canEdit=this.emitIntent('object-metadata-can-edit')===true;
		for (let [key,field] of Object.entries(this._ui.metadataFields||{})) {
			if (typeof field.setAssistanceAction!=='function') continue;
			field.setAssistanceAction(this._metadataAssistanceEnabled?()=>this._requestMetadataSuggestion(key):null,this._metadataAssistanceEnabled&&canEdit);
			field.ui.find('.yl-richtext-assistance-button').attr({'aria-label':t('metadataAssistance.request'),'title':t('metadataAssistance.request')});
		}
	}

	async _requestMetadataSuggestion(key) {
		if (!this._metadataAssistanceEnabled||this.emitIntent('object-metadata-can-edit')!==true) return;
		await this.discardMetadataSuggestion('target_switched');
		let target=this._targetContext(key); if (!target) return;
		let sources=this._evidenceSources(key);
		if (sources.length===0) { this.emitIntent('object-metadata:no-evidence',{}); return; }
		if (!this._evidenceDialog) this._evidenceDialog=new MetadataEvidenceDialog();
		let selection=await this._evidenceDialog.choose(target.label,sources);
		if (!selection) return;
		try {
			let response=await this.emitIntent('object-metadata:request-assistance',{target,source:selection.source,selectionStart:selection.selectionStart,selectionEnd:selection.selectionEnd});
			if (!(response&&response.suggestionId&&response.state==='READY')) throw new Error('research_assistance_unavailable');
			this._metadataSuggestion={suggestionId:response.suggestionId,state:'READY',proposal:String(response.proposal||''),target,source:selection.source,evidence:response.evidence||{}};
			this._renderMetadataSuggestion();
		} catch(error) {
			this._metadataSuggestion={state:'FAILED',failureCode:error?.responseJSON?.error||error?.reason||error?.message,target,source:selection.source};
			this._renderMetadataSuggestion();
		}
	}

	async _adoptMetadataSuggestion(mode) {
		let review=this._metadataSuggestion;
		if (!(review&&review.state==='READY'&&review.target)) return;
		let reviewedValue=String(this._ui.metadataSuggestionText.val()||'');
		if (!reviewedValue.trim()) return;
		let current=this._targetContext(review.target.key); if (!current) return;
		if (mode==='insert'&&current.currentValue!=='') return;
		if (mode==='replace'&&current.currentValue!=='') {
			let confirmed=await this.emitIntent('object-metadata:confirm-replace',{target:current});
			if (confirmed!==true) return;
		}
		this._setMetadataSuggestionBusy(true); let applied=null;
		try {
			applied=await current.field.applyAssistanceText(reviewedValue,mode);
			this._metadataBuffer[this._curLang][current.key]=applied.after; this._hasChanges=true;
			let adoption=await this.emitIntent('object-metadata:adopt-assistance',{suggestionId:review.suggestionId,reviewedValue,finalValue:applied.after,mode});
			if (!(adoption&&adoption.adoptionToken)) throw new Error('research_assistance_unavailable');
			this._metadataAdoption={suggestionId:review.suggestionId,reviewedValue,mode,adoptionToken:adoption.adoptionToken,beforeValue:applied.before,targetKey:current.key,targetLanguage:this._curLang};
			this._metadataSuggestion=null; this._renderMetadataSuggestion(); this.updateUI();
		} catch(error) {
			if (applied) { current.field.text=applied.before; this._metadataBuffer[this._curLang][current.key]=applied.before; }
			this._metadataSuggestion=Object.assign(review,{state:'FAILED',failureCode:error?.responseJSON?.error||error?.reason||error?.message}); this._renderMetadataSuggestion();
		} finally { this._setMetadataSuggestionBusy(false); }
	}

	async prepareMetadataAssistanceAdoption() {
		let adoption=this._metadataAdoption; if (!adoption) return null;
		let target=this._targetContext(adoption.targetKey);
		if (!target||target.language!==adoption.targetLanguage) throw new Error('research_assistance_target_invalid');
		let refreshed=await this.emitIntent('object-metadata:adopt-assistance',{suggestionId:adoption.suggestionId,reviewedValue:adoption.reviewedValue,finalValue:target.currentValue,mode:adoption.mode,adoptionToken:adoption.adoptionToken});
		if (!(refreshed&&refreshed.adoptionToken)) throw new Error('research_assistance_adoption_failed');
		adoption.adoptionToken=refreshed.adoptionToken; return adoption.adoptionToken;
	}

	markMetadataAssistanceApplied() { this._metadataAdoption=null; }

	async discardMetadataSuggestion(reason='user_rejected',{restore=true}={}) {
		let adoption=this._metadataAdoption, suggestionId=this._metadataSuggestion?.suggestionId||adoption?.suggestionId;
		if (restore&&adoption&&adoption.targetLanguage===this._curLang) {
			let target=this._targetContext(adoption.targetKey);
			if (target) { target.field.text=adoption.beforeValue; this._metadataBuffer[this._curLang][adoption.targetKey]=adoption.beforeValue; }
		}
		this._metadataSuggestion=null; this._metadataAdoption=null; this._renderMetadataSuggestion();
		if (suggestionId) { try { await this.emitIntent('object-metadata:reject-assistance',{suggestionId,reason}); } catch(error) {} }
	}

	_setMetadataSuggestionBusy(busy) {
		this._ui.metadataSuggestion.attr('aria-busy',busy?'true':'false');
		this._ui.metadataSuggestion.find('button,textarea').prop('disabled',!!busy);
	}

	_renderMetadataSuggestion() {
		let review=this._metadataSuggestion;
		this._ui.metadataSuggestion.prop('hidden',!review);
		if (!review) return;
		let failed=review.state!=='READY';
		this._ui.metadataSuggestionStatus.text(t(failed?'metadataAssistance.failed':'metadataAssistance.ready'));
		this._ui.metadataSuggestionEvidence.text(review.source?.label||'');
		this._ui.metadataSuggestionText.toggle(!failed).val(failed?'':review.proposal);
		this._ui.metadataSuggestionActions.toggle(!failed);
		let populated=String(review.target?.currentValue||'')!=='';
		this._ui.metadataSuggestionInsert.toggle(!populated);
		this._ui.metadataSuggestionAppend.toggle(populated);
		this._ui.metadataSuggestionReplace.toggle(populated);
		this._ui.metadataSuggestionCancel.text(t(failed?'common.close':'metadataAssistance.discard'));
		if (review.target?.field?.ui) review.target.field.ui.after(this._ui.metadataSuggestion);
	}

	hasChanges() {
		// check changes
		this._syncToBuffer();
		if ( !this._hasChanges ) if ( this._entryModified() ) this._hasChanges = true;

		return this._hasChanges;
	}

	syncChanges() {
		this._syncToBuffer();
		for (let lang of this._languageKeys) {
			for (let template of this._templates) for (let entry of template.entries)
				MetadataHelper.setValue(
					template.namespacePrefix,
					entry.tagname,
					this._metadataBuffer[lang][template.namespacePrefix+'.'+entry.tagname],
					this._metadata,
					lang
				)
		}
		this._hasChanges = false;
	}

	markChangesPending() {
		this._hasChanges = true;
		this.updateUI();
	}

	resetChanges() {
		void this.discardMetadataSuggestion('draft_reset',{restore:false});
		this._initBuffer();
		this.setMetadataFields();
		this._hasChanges = false;
	}

	updateContent() {
		void this.discardMetadataSuggestion('target_switched',{restore:false});
		this._metadata = MetadataHelper.resolveMetadataRecords(this._base);
		this.resetChanges();
		void this.refreshTagCount();
		this.updateUI();
	}

	updateMetadataLanguages() {
		let currentLanguage = this._curLang;
		this._metadata = MetadataHelper.resolveMetadataRecords(this._base);
		this._buildLanguages();
		if ( currentLanguage && this._languageKeys.indexOf(currentLanguage) >= 0 ) {
			this._curLang = currentLanguage;
			this._ui.languages.val(currentLanguage);
		}
		this._initBuffer();
		this.setMetadataFields();
		this.updateUI();
	}

	setTemplates(templates) {
		void this.discardMetadataSuggestion('target_switched',{restore:false});
		let previousLanguage = this._curLang;
		this._syncToBuffer();
		let previousBuffer = this._metadataBuffer ? JSON.parse(JSON.stringify(this._metadataBuffer)) : {};
		this._templates = Array.isArray(templates) ? templates : [];
		this._metadata = MetadataHelper.resolveMetadataRecords(this._base);
		this._ui.fieldsPanel.empty();
		this._initFields();
		this._buildLanguages();
		this._initBuffer();
		for (let language of this._languageKeys) {
			if ( !previousBuffer[language] ) continue;
			for (let key of Object.keys(this._metadataBuffer[language])) {
				if ( Object.prototype.hasOwnProperty.call(previousBuffer[language], key) ) this._metadataBuffer[language][key] = previousBuffer[language][key];
			}
		}
		if ( previousLanguage && this._languageKeys.indexOf(previousLanguage) >= 0 ) {
			this._curLang = previousLanguage;
			this._ui.languages.val(previousLanguage);
		}
		this.setMetadataFields();
		this.updateUI();
	}

	_entryModified() {
		let modified = false;
		for (let lang of this._languageKeys) {
			for (let template of this._templates) for (let entry of template.entries)
				if ( this._metadataBuffer[lang][template.namespacePrefix+'.'+entry.tagname] != MetadataHelper.findValue(template.namespacePrefix, entry.tagname, this._metadata, lang) )
					modified = true;
		}

		return modified;
	}

	getLanguageUI(lang) {
		let langUI = $(this._ui.languageTemplate);
		langUI.attr('value', lang);
		langUI.text(lang.toUpperCase());
		return langUI;
	}

	setMetadataFields() {
		for (let template of this._templates) {
			for (let entry of template.entries) {
				let field = this._ui.metadataFields[template.namespacePrefix+'.'+entry.tagname];
				if ( !field ) continue;
				field.text = this._metadataBuffer[this._curLang][template.namespacePrefix+'.'+entry.tagname];
			}
		}
	}

	_syncToBuffer() {
		for (let template of this._templates) for (let entry of template.entries) {
			let field = this._ui.metadataFields[template.namespacePrefix+'.'+entry.tagname];
			if ( !field ) continue;
			this._metadataBuffer[this._curLang][template.namespacePrefix+'.'+entry.tagname] = field.text;
		}
	}

	_initFields() {
		// metadata templates
		this._ui.metadataFields = {};
		this._ui.metadataGroupTemplate = '<div class="template-wrapper mb-2"><button type="button" class="template-header btn btn-sm w-100 btn-outline-secondary text-start fw-bold show"><i class="template-caret fas fa-fw"></i> <span class="template-title"></span></button><div class="template-contents pb-2 collapse show"></div></div>';
		for (let template of this._templates) {
			if ( template.namespacePrefix == 'HIBase' ) continue;
			let templateUI = $(this._ui.metadataGroupTemplate);
			templateUI.find('.template-title').text(this._processDisplayFields(template.namespacePrefix));
			if ( template.namespacePrefix == 'HIInternal' ) {
				templateUI.find('.template-header').removeClass('show');
				templateUI.find('.template-contents').removeClass('show');
			}
			templateUI.find('button.template-header').on('click', function() {
				if ( templateUI.find('.template-contents').hasClass('show') ) templateUI.find('button.template-header').removeClass('show');
				else templateUI.find('button.template-header').addClass('show');
				toggleCollapse(templateUI.find('.template-contents'));
			});
			// metadata template entries
			for (let entry of template.entries) {
				let field = (entry.richText) ? new YLRichTextFieldControl(MetadataHelper.getTemplateKeyDisplayName(template, entry, getUILocale())) : new YLSimpleTextFieldControl(MetadataHelper.getTemplateKeyDisplayName(template, entry, getUILocale()));
				this._ui.metadataFields[template.namespacePrefix+'.'+entry.tagname] = field;
				templateUI.find('.template-contents').append(field.ui);
			}
			this._ui.fieldsPanel.append(templateUI);
		}
		this._updateMetadataAssistanceActions();
	}

	_initBuffer() {
		this._metadataBuffer = {};
		for (let lang of this._languageKeys) {
			this._metadataBuffer[lang] = {};
			for (let template of this._templates) for (let entry of template.entries)
				this._metadataBuffer[lang][template.namespacePrefix+'.'+entry.tagname] = MetadataHelper.findValue(template.namespacePrefix, entry.tagname, this._metadata, lang);
		}
		this._hasChanges = false;
	}

	_buildLanguages() {
		this._languageKeys = [];
		this._ui.languages.empty();
		let hasDefLang = false;
		if ( this._metadata != null ) {
			for ( let record of this._metadata ) {
				this._languageKeys.push(record.language);
				this._ui.languages.append(this.getLanguageUI(record.language));
				if ( this._defLang && record.language == this._defLang ) hasDefLang = true;
			};
			if ( this._defLang && hasDefLang && this._languageKeys.indexOf(this._defLang) >= 0 ) this._ui.languages.val(this._defLang);
			this._curLang = this._ui.languages.val();
		} else this._curLang = null;
	}

	setTimeLabel(info) {
		this._ui.toolbarLabel.text(info);
	}

	refreshTagCount() {
		return this._ui.tagsButton.refreshTagCount();
	}

	_processDisplayFields(prefix) {
	        let displayPrefix = prefix;
		if ( prefix == 'HIInternal' ) displayPrefix=t('metadata.masterData');
		if ( prefix == 'dc' ) displayPrefix='Dublin Core Legacy Set';
		if ( prefix == 'cdwalite' ) displayPrefix='CDWA Lite';
		if ( prefix == 'vra4' ) displayPrefix='VRA Core 4';
		if ( prefix == 'vra4hdlbg' ) displayPrefix='VRA Core 4 (erweitert)';
		if ( prefix == 'custom' ) displayPrefix='Custom Template';
		if ( prefix == 'HIClassic' ) displayPrefix='HyperImage Classic';

	        return displayPrefix;
	    }

	updateLanguage() {
		this.title = t('objects.metadata');
		this._ui.tagsButton.updateLanguage();
		if ( this._base ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._base.timestamp));
		if ( !this._ui.metadataFields ) return;
		let wrapperIndex = 0;
		for ( let template of this._templates ) {
			if ( template.namespacePrefix === 'HIBase' ) continue;
			this._ui.fieldsPanel.find('.template-wrapper').eq(wrapperIndex).find('.template-title').text(this._processDisplayFields(template.namespacePrefix));
			wrapperIndex++;
			for ( let entry of template.entries ) {
				let field = this._ui.metadataFields[template.namespacePrefix+'.'+entry.tagname];
				if ( field ) field.updateTitle(MetadataHelper.getTemplateKeyDisplayName(template, entry, getUILocale()) || entry.tagname);
			}
		}
		this._ui.metadataSuggestion.find('strong').text(t('metadataAssistance.reviewTitle'));
		this._ui.metadataSuggestionInsert.text(t('metadataAssistance.insert'));
		this._ui.metadataSuggestionAppend.text(t('metadataAssistance.append'));
		this._ui.metadataSuggestionReplace.text(t('metadataAssistance.replace'));
		this._renderMetadataSuggestion();
		this._updateMetadataAssistanceActions();
	}

	updateUI() {
		this.setTimeLabel(MetadataHelper.getFuzzyDate(this._base.timestamp));
		let canEdit = this.emitIntent('object-metadata-can-edit');
		for (let field of Object.values(this._ui.metadataFields || {})) field.setEditable(canEdit === true, {readOnly: true});
		this._ui.resetButton.setEnabled(canEdit === true);
		this._ui.saveButton.setEnabled(canEdit === true);
		this._ui.tagsButton.setEnabled(canEdit === true);
		this._updateMetadataAssistanceActions();
	}

	initComponents() {
		this._preferredWidth = 450;
		this._preferredHeight = 460;
		this._preferredGutter = '1fr';
		// panel
		this._ui.panelTemplate = '<div class="ylflexmetadatacontrol"><div class="d-flex justify-content-end ms-2 me-2 mt-2 language-widget"><div class="input-group input-group-sm"><label class="input-group-text"><i class="fas fa-globe"></i></label><select class="form-select language-value"></select></div></div><div class="ylflexmetadatacontrol-fields ms-2 me-2 mt-2"></div></div>';
		this._ui.languageTemplate = '<option></option>';
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.fieldsPanel = this._ui.panel.find('.ylflexmetadatacontrol-fields');
		this._ui.languages = this._ui.panel.find('.language-value');

		// events
		this._ui.languages.on('change', this, this._languageSelected);
		this._ui.metadataSuggestion=$(`<section class="yl-transcription-review yl-metadata-suggestion-review" hidden role="region" aria-live="polite">
		  <div class="yl-transcription-heading"><span><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i> <strong></strong></span><span class="badge yl-transcription-source-label">${t('metadataAssistance.extraction')}</span></div>
		  <div class="yl-metadata-suggestion-evidence"></div><p class="yl-transcription-status"></p>
		  <textarea class="form-control form-control-sm yl-metadata-suggestion-text" maxlength="8192"></textarea>
		  <div class="yl-transcription-actions"><button type="button" class="btn btn-sm btn-primary yl-metadata-suggestion-insert"></button><button type="button" class="btn btn-sm btn-outline-primary yl-metadata-suggestion-append"></button><button type="button" class="btn btn-sm btn-outline-danger yl-metadata-suggestion-replace"></button></div>
		  <button type="button" class="btn btn-sm btn-link yl-transcription-cancel yl-metadata-suggestion-cancel"></button>
		</section>`);
		this._ui.metadataSuggestionStatus=this._ui.metadataSuggestion.find('.yl-transcription-status');
		this._ui.metadataSuggestionEvidence=this._ui.metadataSuggestion.find('.yl-metadata-suggestion-evidence');
		this._ui.metadataSuggestionText=this._ui.metadataSuggestion.find('.yl-metadata-suggestion-text');
		this._ui.metadataSuggestionActions=this._ui.metadataSuggestion.find('.yl-transcription-actions');
		this._ui.metadataSuggestionInsert=this._ui.metadataSuggestion.find('.yl-metadata-suggestion-insert');
		this._ui.metadataSuggestionAppend=this._ui.metadataSuggestion.find('.yl-metadata-suggestion-append');
		this._ui.metadataSuggestionReplace=this._ui.metadataSuggestion.find('.yl-metadata-suggestion-replace');
		this._ui.metadataSuggestionCancel=this._ui.metadataSuggestion.find('.yl-metadata-suggestion-cancel');
		this._ui.metadataSuggestionInsert.on('click',()=>void this._adoptMetadataSuggestion('insert'));
		this._ui.metadataSuggestionAppend.on('click',()=>void this._adoptMetadataSuggestion('append'));
		this._ui.metadataSuggestionReplace.on('click',()=>void this._adoptMetadataSuggestion('replace'));
		this._ui.metadataSuggestionCancel.on('click',()=>void this.discardMetadataSuggestion('user_rejected'));

		// toolbar buttons
		this._ui.toolbarTemplate = '<div class="ylobjecteditor-metadata-info yltoolbar-info">&nbsp;<i class="far fa-clock text-secondary"></i> <span class="info-label text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.toolbarLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.resetButton = new UIButton('reset');
		this._ui.saveButton = new UIButton('save');
		this._ui.tagsButton = new YLBaseTagsControl();
		this._ui.toolbar.append(this._ui.resetButton.ui);
		this._ui.toolbar.append(this._ui.saveButton.ui);
		this._ui.toolbar.append(this._ui.tagsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);

		this.updateUI();
	}

	_languageSelected(event) {
		let control = event.data;
		if ( !(control instanceof FlexMetadataEditorView) ) return;
		if ( control._metadata == null ) return;
		void control.discardMetadataSuggestion('language_changed');

		// trigger change state update
		control.hasChanges();
		// save changes to buffer
		control._syncToBuffer();
		control._curLang = control._ui.languages.val();
		control.setMetadataFields();
	}

	dispose() {
		void this.discardMetadataSuggestion('component_closed');
		if (this._evidenceDialog) this._evidenceDialog.dispose();
	}

}
