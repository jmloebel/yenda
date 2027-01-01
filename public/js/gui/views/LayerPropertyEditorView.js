import GUIView from './GUIView.js';
import MetadataEditorControl from '../MetadataEditorControl.js';
import YLBaseTagsControl from '../YLBaseTagsControl.js';
import MetadataHelper from '../../util/MetadataHelper.js';
import {readLegacyTransfer} from '../../util/LegacyTransfer.js';
import {t} from '../../util/Localization.js';
import UIButton from '../UIButton.js';
import YLQuickInfoUI from '../YLQuickInfoUI.js';
import YLContextMenu from '../YLContextMenu.js';

/**
 * @author Jens-Martin Loebel
 */
export default class LayerPropertyEditorView extends GUIView {
	constructor(projectColors, defLang) {
		super('Ebenen-Eigenschaften', '#91B9FA');

		this._projectColors = projectColors || [];
		this._defLang = defLang;
		this._layer = null;
		this._customColor = {red: 0, green: 0, blue: 0};
		this._propertyDirty = false;
		this._originalOpacity = null;
		this._originalColor = null;
		this._linkInfoUI = null;
		this._syncingOpacity = false;
		this._colorMenuOpen = false;
		this._transcriptionEnabled = false;
		this._transcriptionReview = null;
		this._transcriptionTimer = null;
		this._transcriptionAdoption = null;

		this.initComponents();
		this.updateLanguage();

		this.setDisplayPanel(this._ui.panel);

		// attach listeners
		let view = this;
		this._ui.saveButton.ui.on('click', function() { view._handleSave(); });
		this._ui.resetButton.ui.on('click', function() { view._handleReset(); });
		this._ui.opacitySlider.on('input', function() { view._handleOpacitySlider(); });
		this._ui.opacityField.on('change', function() { view._handleOpacityField(); });
		this._ui.advancedProperties.on('toggle', function() { view._updateAdvancedPropertiesDisclosure(); });
		this._ui.colorSelectNative.on('change', function() { view._handleColorSelect(); });
		this._ui.colorSelectButton.on('click', function(e) { view._toggleColorMenu(e); });
		this._ui.colorSelectMenu.on('click', '.yl-layer-color-item', function(e) {
			view._selectColorMenuItem($(this));
			if (e && e.preventDefault) e.preventDefault();
			if (e && e.stopPropagation) e.stopPropagation();
		});
		$(document).on('click.layercolorselect', function(e) {
			if (!$(e.target).closest('.yl-layer-color-select').length) view._hideColorMenu();
		});
		this._ui.colorPicker.on('input', function() { view._handleColorPicker(); });
		this._ui.addColorButton.on('click', function() { view._addColorToLibrary(); });
		this._ui.linkTarget.on('dblclick', function() { view._openLinkTarget(); });
		this._ui.linkTarget.on('contextmenu', function(e) { view._showLinkContextMenu(e); });
		this._ui.linkTarget.on('dragover', function(e) { view._handleLinkDragOver(e); });
		this._ui.linkTarget.on('dragleave', function() { view._setLinkDropActive(false); });
		this._ui.linkTarget.on('drop', function(e) { view._handleLinkDrop(e); });
		this._ui.noLink.on('dragover', function(e) { view._handleLinkDragOver(e); });
		this._ui.noLink.on('dragleave', function() { view._setLinkDropActive(false); });
		this._ui.noLink.on('drop', function(e) { view._handleLinkDrop(e); });
		$(document).on('click.layerpropertyeditor', function(e) {
			if (view._ui.contextMenu && !$(e.target).closest('.yl-context-menu').length) view._hideLinkContextMenu();
		});
		this._metadataEditorControl.ui.on('keyup input change', 'input, textarea, .note-editable', function() {
			if (view._metadataEditorControl.isApplyingProgrammaticChanges()) return;
			view.updateUI();
		});
		this._metadataEditorControl.ui.on('summernote.change', function() {
			if (view._metadataEditorControl.isApplyingProgrammaticChanges()) return;
			view.updateUI();
		});
		this._metadataEditorControl.ui.on('yenda:metadata-language-changing', function() { void view.discardTranscription('language_changed'); });
		this._ui.transcriptionCancel.on('click', () => void this.discardTranscription('user_cancelled'));
		this._ui.transcriptionInsert.on('click', () => void this._adoptTranscription('insert'));
		this._ui.transcriptionAppend.on('click', () => void this._adoptTranscription('append'));
		this._ui.transcriptionReplace.on('click', () => void this._adoptTranscription('replace'));
	}

	setTranscriptionEnabled(enabled) {
		this._transcriptionEnabled = enabled === true;
		this._metadataEditorControl.setTranscriptionAction(() => this._requestTranscription(), this._transcriptionEnabled && this._layer != null);
	}

	setTimeLabel(info) {
		this._ui.toolbarLabel.text(info);
	}

	setDefaultLanguage(defLang) {
		this._defLang = defLang;
		if (this._layer == null) this._metadataEditorControl.setMetadata(null, this._defLang);
		else this._metadataEditorControl.setMetadata(this._layer.metadata, this._defLang);
		this.updateUI();
	}

	updateMetadataLanguages() {
		if (this._layer == null) return;
		this._metadataEditorControl.setMetadata(this._layer.metadata, this._defLang);
		this.updateUI();
	}

	updateContent() {
		if (this._layer != null) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._layer.timestamp));
	}

	refreshLayerDisplay() {
		if (this._layer == null) {
			this._setEditingEnabled(false);
			this._metadataEditorControl.setMetadata(null, this._defLang);
			this._ui.tagsButton.setBase(null);
		} else {
			this._setEditingEnabled(this._canEdit(true));
			this._metadataEditorControl.setMetadata(this._layer.metadata, this._defLang);
			this._ui.tagsButton.setBase(this._layer);
			let opacityValue = Math.round((this._layer.opacity != null ? this._layer.opacity : 1.0) * 255);
			this._originalOpacity = this._layer.opacity;
			this._setOpacityValue(opacityValue, false);
			this._originalColor = {red: this._layer.red, green: this._layer.green, blue: this._layer.blue};
			this._customColor = {red: this._layer.red, green: this._layer.green, blue: this._layer.blue};
			this._syncColorSelection();
			this.updateLayerLink();
		}
		void this.refreshTagCount();
		this.updateUI();
	}

	setLayer(layer) {
		if (this._layer && (!layer || Number(this._layer.id) !== Number(layer.id))) void this.discardTranscription('target_switched');
		this._layer = layer;
		this._ui.tagsButton.setBase(layer);
		if (layer == null) {
			this._metadataEditorControl.setMetadata(null, this._defLang);
			this._metadataEditorControl.setEmptyText('');
			this._propertyDirty = false;
			this._originalOpacity = null;
			this._originalColor = null;
			this.updateLayerLink();
			this._setEditingEnabled(false);
		} else {
			// IMPORTANT: Set editing enabled FIRST before updating metadata
			this._setEditingEnabled(this._canEdit(true));
			
			// Now set all the data
			this._metadataEditorControl.setMetadata(layer.metadata, this._defLang);
			this._metadataEditorControl.setEmptyText('Ebene '+(layer.uuid ? '('+layer.uuid+')' : '(L'+layer.id+')'));
			this._propertyDirty = false;
			
			// Set opacity
			let opacityValue = Math.round((layer.opacity != null ? layer.opacity : 1.0) * 255);
			this._originalOpacity = layer.opacity;
			this._setOpacityValue(opacityValue, false);
			
			// Set color
			this._originalColor = {red: layer.red, green: layer.green, blue: layer.blue};
			this._customColor = {red: layer.red, green: layer.green, blue: layer.blue};
			
			// Update color picker input with current color
			this._ui.colorPicker.val(this._rgbToHex(this._customColor));
			
			this._syncColorSelection();
			this._propertyDirty = false;
			this.updateLayerLink();
		}
		void this.refreshTagCount();
		this.updateUI();
	}

	async _requestTranscription() {
		if (!this._transcriptionEnabled || !this._layer || !this._canEdit(true)) return;
		await this.discardTranscription('superseded');
		let context = this._metadataEditorControl.getTranscriptionContext();
		if (!context || !context.recordId) return;
		try {
			let evidence = await this._emitLayerPropertyIntent('layer-property:transcription-evidence', {context});
			if (!evidence || !evidence.region) throw new Error('research_assistance_crop_invalid');
			let request = await this._emitLayerPropertyIntent('layer-property:request-transcription', Object.assign({}, context, evidence));
			if (!(request && request.suggestionId)) throw new Error('research_assistance_unavailable');
			this._transcriptionReview = {suggestionId: request.suggestionId, state: request.state || 'REQUESTED', context, evidence, proposal: ''};
			this._renderTranscriptionReview();
			this._scheduleTranscriptionPoll(0);
		} catch (error) {
			this._transcriptionReview = {state:'FAILED', failureCode: error?.responseJSON?.error || error?.message || 'ocr_failed'};
			this._renderTranscriptionReview();
		}
	}

	_scheduleTranscriptionPoll(delay=1400) {
		if (this._transcriptionTimer) clearTimeout(this._transcriptionTimer);
		this._transcriptionTimer = setTimeout(() => void this._pollTranscription(), delay);
	}

	async _pollTranscription() {
		let review = this._transcriptionReview;
		if (!(review && review.suggestionId) || !['REQUESTED','RUNNING'].includes(review.state)) return;
		try {
			let status = await this._emitLayerPropertyIntent('layer-property:transcription-status', {suggestionId:review.suggestionId});
			if (!this._transcriptionReview || this._transcriptionReview.suggestionId !== review.suggestionId) return;
			let localEvidence=this._transcriptionReview.evidence || {};
			Object.assign(this._transcriptionReview, status || {});
			this._transcriptionReview.evidence=Object.assign({}, localEvidence, status && status.evidence ? status.evidence : {});
			this._renderTranscriptionReview();
			if (['REQUESTED','RUNNING'].includes(this._transcriptionReview.state)) this._scheduleTranscriptionPoll();
		} catch (error) {
			// A transient disconnect must not discard the private job. Resume
			// polling while this layer remains open.
			if (this._transcriptionReview && this._transcriptionReview.suggestionId === review.suggestionId) this._scheduleTranscriptionPoll(3000);
		}
	}

	async _adoptTranscription(mode) {
		let review = this._transcriptionReview;
		if (!(review && review.state === 'READY' && typeof review.proposal === 'string')) return;
		let reviewedText = String(this._ui.transcriptionText.val() || '').trim();
		if (!reviewedText) return;
		let current = this._metadataEditorControl.getTranscriptionContext();
		if (!current) return;
		if (mode === 'replace' && current.currentValue) {
			let confirmed = await this._emitLayerPropertyIntent('layer-property:confirm-transcription-replace', {});
			if (confirmed !== true) return;
		}
		this._setTranscriptionBusy(true);
		let applied = null;
		try {
			applied = await this._metadataEditorControl.applyTranscription(reviewedText, mode);
			let adoption = await this._emitLayerPropertyIntent('layer-property:adopt-transcription', {suggestionId:review.suggestionId, reviewedText, finalValue:applied.after, mode});
			if (!(adoption && adoption.adoptionToken)) throw new Error('research_assistance_unavailable');
			this._transcriptionAdoption = {
				suggestionId:review.suggestionId,
				reviewedText,
				mode,
				adoptionToken:adoption.adoptionToken,
				beforeValue:applied.before
			};
			this._transcriptionReview = null;
			this._renderTranscriptionReview();
			this.updateUI();
		} catch (error) {
			if (applied) this._metadataEditorControl.restoreTranscription(applied.before);
			this._transcriptionReview = Object.assign(review, {failureCode:error?.responseJSON?.error || error?.message || 'ocr_failed'});
			this._renderTranscriptionReview();
		} finally { this._setTranscriptionBusy(false); }
	}

	async prepareTranscriptionAdoption() {
		if (!this._transcriptionAdoption) return null;
		let adoption = this._transcriptionAdoption;
		let current = this._metadataEditorControl.getTranscriptionContext();
		if (!current) return null;
		let refreshed = await this._emitLayerPropertyIntent('layer-property:adopt-transcription', {
			suggestionId:adoption.suggestionId, reviewedText:adoption.reviewedText, finalValue:current.currentValue,
			mode:adoption.mode, adoptionToken:adoption.adoptionToken
		});
		if (!(refreshed && refreshed.adoptionToken)) throw new Error('research_assistance_adoption_failed');
		adoption.adoptionToken = refreshed.adoptionToken;
		return adoption.adoptionToken;
	}

	markTranscriptionApplied() { this._transcriptionAdoption = null; }

	hasPendingTranscription() { return !!(this._transcriptionReview || this._transcriptionAdoption); }

	async discardTranscription(reason='user_cancelled') {
		if (this._transcriptionTimer) clearTimeout(this._transcriptionTimer);
		this._transcriptionTimer = null;
		let adoption = this._transcriptionAdoption;
		let suggestionId = this._transcriptionReview?.suggestionId || adoption?.suggestionId;
		// An adopted proposal is still only a review draft until the ordinary
		// metadata Save succeeds. Abandoning its target must restore the exact
		// pre-assistance value so OCR-derived text cannot later be persisted
		// without the atomic provenance handshake.
		if (adoption && typeof adoption.beforeValue === 'string') {
			this._metadataEditorControl.restoreTranscription(adoption.beforeValue);
		}
		this._transcriptionReview = null;
		this._transcriptionAdoption = null;
		this._renderTranscriptionReview();
		if (suggestionId) {
			try { await this._emitLayerPropertyIntent('layer-property:cancel-transcription', {suggestionId, reason}); } catch (error) {}
		}
	}

	_setTranscriptionBusy(busy) {
		this._ui.transcriptionReview.attr('aria-busy', busy ? 'true' : 'false');
		this._ui.transcriptionReview.find('button,textarea').prop('disabled', !!busy);
	}

	_renderTranscriptionReview() {
		let review = this._transcriptionReview;
		this._ui.transcriptionReview.prop('hidden', !review);
		if (!review) return;
		let terminal = ['FAILED','STALE','CANCELLED','EXPIRED'].includes(review.state) || !!review.failureCode;
		let ready = review.state === 'READY' && !terminal;
		this._ui.transcriptionStatus.text(t(terminal ? 'transcription.failed' : (ready ? 'transcription.ready' : 'transcription.processing')));
		this._ui.transcriptionText.toggle(ready).val(ready ? (review.proposal || '') : '');
		this._ui.transcriptionActions.toggle(ready);
		this._ui.transcriptionCancel.text(t(terminal ? 'common.close' : 'transcription.cancel'));
		let evidence = review.evidence || {};
		this._ui.transcriptionSourceLabel.text(t(evidence.sourceType === 'selection' ? 'transcription.sourceSelection' : 'transcription.sourceView'));
		if (evidence.sourceUrl && evidence.region && evidence.imageWidth && evidence.imageHeight) {
			let region=evidence.region, scaleX=evidence.imageWidth/region.width, scaleY=evidence.imageHeight/region.height;
			this._ui.transcriptionEvidence.css({backgroundImage:'url("'+String(evidence.sourceUrl).replace(/"/g,'%22')+'")',backgroundSize:(scaleX*100)+'% '+(scaleY*100)+'%',backgroundPosition:(region.x/(evidence.imageWidth-region.width||1)*100)+'% '+(region.y/(evidence.imageHeight-region.height||1)*100)+'%'}).show();
		} else this._ui.transcriptionEvidence.hide();
	}

	hasChanges() {
		return this._metadataEditorControl.hasChanges() || this._propertyDirty;
	}

	hasPropertyChanges() {
		return this._propertyDirty;
	}

	hasMetadataChanges() {
		return this._metadataEditorControl.hasChanges();
	}

	syncMetadataChanges() {
		this._metadataEditorControl.syncChanges();
		this.updateUI();
	}

	markMetadataChangesPending() {
		this._metadataEditorControl.markChangesPending();
		this.updateUI();
	}

	syncPropertyChanges(saved = this._layer) {
		if (!saved || !this._layer) return;
		// A response acknowledges the submitted values, not edits made while it waited.
		this._originalOpacity = saved.opacity;
		this._originalColor = {red: saved.red, green: saved.green, blue: saved.blue};
		this._propertyDirty = ['red', 'green', 'blue', 'opacity'].some(key => this._layer[key] !== saved[key]);
		this.updateUI();
	}

	resetMetadataChanges() {
		this._metadataEditorControl.resetChanges();
	}

	resetChanges() {
		this._resetLocalChanges();
	}

	focusTitle() {
		return this._metadataEditorControl.focusTitle({select: true});
	}

	refreshTagCount() {
		return this._ui.tagsButton.refreshTagCount();
	}

	_emitLayerPropertyIntent(intent, payload={}) {
		return this.emitIntent(intent, Object.assign({
			layer: this._layer,
			projectColors: this._projectColors
		}, payload));
	}

	_refreshDependentViews(payload={}) {
		return this._emitLayerPropertyIntent('layer-property:refresh-dependent-views', payload);
	}

	_canEdit(silent=true) {
		return this._emitLayerPropertyIntent('layer-property:can-edit', {silent}) === true;
	}

	_hasPolygonChanges() {
		if (!this._layer) return false;
		return this._emitLayerPropertyIntent('layer-property:has-polygon-changes', {layer: this._layer}) === true;
	}

	updateLayerLink() {
		this._ui.linkTarget.empty();
		this._linkInfoUI = null;
		let hasLink = (this._layer != null && this._layer.linkInfo);
		if (hasLink) {
			let infoUI = new YLQuickInfoUI(this._layer.linkInfo, false);
			this._linkInfoUI = infoUI;
			this._ui.linkTarget.append(infoUI.ui);
			this._emitLayerPropertyIntent('layer-property:load-link-preview', {infoUI});
		}
		this._applyLinkVisibility(hasLink);
		this._updatePropertySummary();
	}

	_updateAdvancedPropertiesDisclosure() {
		if (!this._ui.advancedProperties || !this._ui.advancedPropertiesSummary) return;
		let expanded = this._ui.advancedProperties.prop('open') === true;
		this._ui.advancedPropertiesSummary
			.attr('aria-expanded', expanded ? 'true' : 'false')
			.attr('title', t(expanded ? 'layers.detailsCollapse' : 'layers.detailsExpand'));
		this._ui.advancedPropertiesChevron.toggleClass('fa-chevron-right', !expanded).toggleClass('fa-chevron-down', expanded);
	}

	_updatePropertySummary() {
		if (!this._ui.propertySummarySwatch) return;
		let hasLayer = this._layer != null;
		let color = hasLayer
			? {red: this._layer.red, green: this._layer.green, blue: this._layer.blue}
			: {red: 204, green: 204, blue: 204};
		let opacity = hasLayer ? Math.round((this._layer.opacity == null ? 1 : this._layer.opacity) * 100) : 0;
		let linked = !!(hasLayer && this._layer.linkInfo);
		this._ui.propertySummarySwatch
			.css('background-color', this._colorToCSS(color))
			.attr('aria-label', hasLayer ? 'RGB ' + color.red + ', ' + color.green + ', ' + color.blue : t('layers.noSelection'));
		this._ui.propertySummaryOpacity.text(hasLayer ? opacity + ' %' : '—').attr('title', t('layers.opacity'));
		this._ui.propertySummaryLink
			.toggleClass('is-linked', linked)
			.attr('title', t(linked ? 'layers.linkPresent' : 'layers.linkAbsent'))
			.attr('aria-label', t(linked ? 'layers.linkPresent' : 'layers.linkAbsent'));
	}

	getLayerLinkPreview() {
		return this._linkInfoUI;
	}

	getLinkTargetList() {
		return this._ui.linkTarget;
	}

	_applyLinkVisibility(hasLink) {
		if (hasLink) {
			this._ui.linkTarget.css('display', 'block');
			this._ui.noLink.css('display', 'none');
		} else {
			this._ui.linkTarget.css('display', 'none');
			this._ui.noLink.css('display', 'block');
		}
		let view = this;
		let schedule = (window && window.requestAnimationFrame)
			? window.requestAnimationFrame
			: function(cb) { setTimeout(cb, 0); };
		schedule(function() {
			if (view._layer != null && view._layer.linkInfo) {
				view._ui.linkTarget.css('display', 'block');
				view._ui.noLink.css('display', 'none');
			} else {
				view._ui.linkTarget.css('display', 'none');
				view._ui.noLink.css('display', 'block');
			}
		});
	}

	regenerateProjectColors() {
		if (this._layer) {
			this._customColor = {red: this._layer.red, green: this._layer.green, blue: this._layer.blue};
			if (this._ui.colorPicker) this._ui.colorPicker.val(this._rgbToHex(this._customColor));
		}
		this._buildColorOptions();
		this._syncColorSelection();
	}

	initComponents() {
		this._preferredWidth = 200;
		this._preferredHeight = 500;

		// panel
		this._ui.panelTemplate = `
	<div class="yllayereditor-propertypanel">
	  <details class="yllayereditor-advanced-properties">
	    <summary class="yllayereditor-advanced-summary" aria-expanded="false">
	      <span class="fas fa-chevron-right yl-layer-details-chevron" aria-hidden="true"></span>
	      <span class="yl-layer-details-title"></span>
	      <span class="yl-layer-details-values">
	        <span class="yl-layer-summary-swatch" role="img"></span>
	        <span class="yl-layer-summary-opacity">—</span>
	        <span class="fas fa-link yl-layer-summary-link" role="img"></span>
	      </span>
	    </summary>
	    <div class="yllayereditor-layerpanel">
	    <div class="yllayereditor-linkpanel">
      <div class="yl-layerprop-title yl-layerprop-title-link"></div>
      <div class="yllayereditor-linktarget"></div>
      <div class="yllayereditor-nolink"></div>
    </div>
    <div class="yllayereditor-layerprops">
      <div class="yllayereditor-colorpanel">
        <div class="yl-layerprop-title"></div>
        <div class="yl-layercolor-row">
          <div class="yl-layer-color-select">
            <button type="button" class="form-control form-control-sm yl-layer-color-display"></button>
            <div class="yl-layer-color-menu"></div>
            <select class="yl-layer-color-select-native"></select>
          </div>
        </div>
        <input type="color" class="yl-layer-color-picker" />
        <button class="btn btn-sm btn-outline-secondary yl-layer-color-add"></button>
      </div>
      <div class="yllayereditor-opacitypanel">
        <div class="yl-layerprop-title yl-layerprop-title-opacity"></div>
        <div class="yl-layer-opacity-row">
          <input type="range" min="0" max="255" step="1" class="yl-layer-opacity-slider" />
          <div class="input-group input-group-sm yl-layer-opacity-fieldgroup">
            <input type="text" class="form-control form-control-sm yl-layer-opacity-field" value="100" />
            <span class="input-group-text">%</span>
          </div>
        </div>
      </div>
    </div>
	    </div>
	  </details>
	  <div class="yllayereditor-metadata"></div>
	  <section class="yl-transcription-review" hidden role="region" aria-live="polite">
	    <div class="yl-transcription-heading"><span><i class="fas fa-file-lines" aria-hidden="true"></i> <strong></strong></span><span class="yl-transcription-source-label badge"></span></div>
	    <div class="yl-transcription-evidence" role="img"></div><p class="yl-transcription-status"></p>
	    <textarea class="form-control form-control-sm yl-transcription-text" maxlength="32768"></textarea>
	    <div class="yl-transcription-actions"><button type="button" class="btn btn-sm btn-primary yl-transcription-insert"></button><button type="button" class="btn btn-sm btn-outline-primary yl-transcription-append"></button><button type="button" class="btn btn-sm btn-outline-danger yl-transcription-replace"></button></div>
	    <button type="button" class="btn btn-sm btn-link yl-transcription-cancel"></button>
	  </section>
	</div>`;
		this._ui.panel = $(this._ui.panelTemplate);
		this._ui.advancedProperties = this._ui.panel.find('.yllayereditor-advanced-properties');
		this._ui.advancedPropertiesSummary = this._ui.panel.find('.yllayereditor-advanced-summary');
		this._ui.advancedPropertiesChevron = this._ui.panel.find('.yl-layer-details-chevron');
		this._ui.advancedPropertiesTitle = this._ui.panel.find('.yl-layer-details-title');
		this._ui.propertySummarySwatch = this._ui.panel.find('.yl-layer-summary-swatch');
		this._ui.propertySummaryOpacity = this._ui.panel.find('.yl-layer-summary-opacity');
		this._ui.propertySummaryLink = this._ui.panel.find('.yl-layer-summary-link');
		this._ui.linkTarget = this._ui.panel.find('.yllayereditor-linktarget');
		this._ui.noLink = this._ui.panel.find('.yllayereditor-nolink');
		this._ui.linkTitle = this._ui.panel.find('.yl-layerprop-title-link');
		this._ui.linkTarget.css('display', 'none');
		this._ui.noLink.css('display', 'block');
		this._ui.colorSelect = this._ui.panel.find('.yl-layer-color-select');
		this._ui.colorSelectNative = this._ui.panel.find('.yl-layer-color-select-native');
		this._ui.colorSelectButton = this._ui.panel.find('.yl-layer-color-display');
		this._ui.colorSelectMenu = this._ui.panel.find('.yl-layer-color-menu');
		this._ui.colorPicker = this._ui.panel.find('.yl-layer-color-picker');
		this._ui.addColorButton = this._ui.panel.find('.yl-layer-color-add');
		this._ui.opacitySlider = this._ui.panel.find('.yl-layer-opacity-slider');
		this._ui.opacityField = this._ui.panel.find('.yl-layer-opacity-field');
		this._ui.colorTitle = this._ui.panel.find('.yllayereditor-colorpanel .yl-layerprop-title');
		this._ui.opacityTitle = this._ui.panel.find('.yl-layerprop-title-opacity');
		this._ui.opacitySlider.val(255);

		this._metadataEditorControl = new MetadataEditorControl("title", 'Titel', null, null, "comment", 'Anmerkung');
		this._ui.panel.find('.yllayereditor-metadata').append(this._metadataEditorControl.ui);
		this._ui.transcriptionReview = this._ui.panel.find('.yl-transcription-review');
		this._ui.transcriptionReview.find('strong').text(t('transcription.reviewTitle'));
		this._ui.transcriptionSourceLabel = this._ui.panel.find('.yl-transcription-source-label');
		this._ui.transcriptionEvidence = this._ui.panel.find('.yl-transcription-evidence');
		this._ui.transcriptionStatus = this._ui.panel.find('.yl-transcription-status');
		this._ui.transcriptionText = this._ui.panel.find('.yl-transcription-text');
		this._ui.transcriptionActions = this._ui.panel.find('.yl-transcription-actions');
		this._ui.transcriptionInsert = this._ui.panel.find('.yl-transcription-insert');
		this._ui.transcriptionAppend = this._ui.panel.find('.yl-transcription-append');
		this._ui.transcriptionReplace = this._ui.panel.find('.yl-transcription-replace');
		this._ui.transcriptionCancel = this._ui.panel.find('.yl-transcription-cancel');

		// toolbar buttons
		this._ui.toolbarTemplate = '<div class="yllayereditor-metadata-info yltoolbar-info">&nbsp;<i class="far fa-clock text-secondary"></i> <span class="info-label text-secondary"></span></div>';
		this._ui.toolbarInfo = $(this._ui.toolbarTemplate);
		this._ui.toolbarLabel = this._ui.toolbarInfo.find('.info-label');
		this._ui.resetButton = new UIButton('reset');
		this._ui.saveButton = new UIButton('save');
		this._ui.tagsButton = new YLBaseTagsControl();
		this._ui.toolbar.append(this._ui.resetButton.ui);
		this._ui.toolbar.append(this._ui.saveButton.ui);
		this._ui.toolbar.append(this._ui.tagsButton.ui);
		this._ui.toolbar.append(this._ui.toolbarInfo);

		this._initLinkContextMenu();
		this._buildColorOptions();
		this._setEditingEnabled(false);
		this._updateAdvancedPropertiesDisclosure();
		this._updatePropertySummary();
	}

	updateLanguage() {
		if ( this._linkInfoUI ) this._linkInfoUI.updateUI();
		this.title = t('layers.properties');
		this._ui.linkTitle.text(t('layers.linkTarget'));
		this._ui.noLink.html(t(this._canEdit(true) ? 'layers.noLink' : 'layers.linkAbsent'));
		this._ui.addColorButton.text(t('layers.addColor'));
		this._metadataEditorControl.updateLanguage(t('metadata.title'), null, t('metadata.annotation'));
		this._ui.transcriptionReview.find('strong').text(t('transcription.reviewTitle'));
		this._ui.transcriptionInsert.text(t('transcription.insert'));
		this._ui.transcriptionAppend.text(t('transcription.append'));
		this._ui.transcriptionReplace.text(t('transcription.replace'));
		this._renderTranscriptionReview();
		this._ui.tagsButton.updateLanguage();
		this._ui.colorTitle.text(t('layers.color'));
		this._ui.opacityTitle.text(t('layers.opacity'));
		this._ui.advancedPropertiesTitle.text(t('layers.presentationAndLink'));
		this._updateAdvancedPropertiesDisclosure();
		this._updatePropertySummary();
		if ( this._layer ) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._layer.timestamp));
		else this.setTimeLabel(t('layers.noSelection'));
		if (this._ui.contextMenuItems) {
			this._ui.contextMenuItems.visitLink.text(t('layers.openLink'));
			this._ui.contextMenuItems.removeLink.text(t('layers.removeLink'));
		}
	}

	updateUI() {
		let canEdit = (this._layer != null && this._canEdit(true));
		this._setEditingEnabled(canEdit);
		let hasPendingChanges = (this._layer != null && (this.hasChanges() || this._hasPolygonChanges()));
		this._ui.resetButton.setEnabled(canEdit && hasPendingChanges);
		this._ui.saveButton.setEnabled(canEdit && hasPendingChanges);
		if (this._layer) this.setTimeLabel(MetadataHelper.getFuzzyDate(this._layer.timestamp));
		else this.setTimeLabel(t('layers.noSelection'));
	}

	_initLinkContextMenu() {
		this._ui.contextMenu = new YLContextMenu({
			onAction: (action) => { this._handleLinkMenuAction(action); }
		});
		this._ui.contextMenuItems = {};
		this._ui.contextMenuItems.info = this._ui.contextMenu.addItem('', null, {disabled: true});
		this._ui.contextMenuItems.visitLink = this._ui.contextMenu.addItem('Linkziel oeffnen', 'visitLink');
		this._ui.contextMenu.addSeparator();
		this._ui.contextMenuItems.removeLink = this._ui.contextMenu.addItem('Link entfernen', 'removeLink');
		this._ui.contextMenu.register();
	}

	_showLinkContextMenu(e) {
		if (!this._layer) return;
		this._updateLinkContextMenuState();
		let clientX = e && e.originalEvent ? e.originalEvent.clientX : (e.clientX || 0);
		let clientY = e && e.originalEvent ? e.originalEvent.clientY : (e.clientY || 0);
		this._ui.contextMenu.showAt(clientX, clientY);
		if (e && e.preventDefault) e.preventDefault();
		if (e && e.stopPropagation) e.stopPropagation();
	}

	_hideLinkContextMenu() {
		if (this._ui.contextMenu) this._ui.contextMenu.hide();
	}

	_getDisplayableLinkID(info) {
		if (!info) return '';
		let type = String(info.type || info.contentType || '').toUpperCase();
		let prefixes = {
			HIGROUP: 'G',
			HIINSCRIPTION: 'I',
			HILAYER: 'L',
			HILIGHTTABLE: 'X',
			HIOBJECT: 'O',
			HITEXT: 'T',
			HIVIEW: 'V',
			HIURL: 'U'
		};
		if (info.uuid && info.uuid.length > 0) return info.uuid;
		let id = Number.isFinite(info.baseID) ? info.baseID : info.id;
		let prefix = prefixes[type] || '';
		return (id != null) ? '' + prefix + id : prefix;
	}

	_updateLinkContextMenuState() {
		let hasLink = !!(this._layer && this._layer.linkInfo);
		let title = hasLink ? ('Link zu ID: ' + this._getDisplayableLinkID(this._layer.linkInfo)) : '';
		this._ui.contextMenuItems.info.text(title);
		this._ui.contextMenu.setItemVisible(this._ui.contextMenuItems.info, hasLink);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.visitLink, hasLink);
		this._ui.contextMenu.setItemEnabled(this._ui.contextMenuItems.removeLink, hasLink && this._canEdit(true));
	}

	_handleLinkMenuAction(action) {
		if (action === 'visitLink') this._openLinkTarget();
		if (action === 'removeLink') this._removeLinkTarget();
		this._hideLinkContextMenu();
	}

	_handleLinkDragOver(e) {
		if (!this._layer) return;
		if (!this._canEdit(true)) return;
		let payload = this._extractDragPayload(e);
		if (!payload) return;
		if (e && e.preventDefault) e.preventDefault();
		if (e && e.originalEvent && e.originalEvent.dataTransfer) e.originalEvent.dataTransfer.dropEffect = 'link';
		this._setLinkDropActive(true);
	}

	_handleLinkDrop(e) {
		if (!this._layer) return;
		if (e && e.preventDefault) e.preventDefault();
		this._setLinkDropActive(false);
		if (!this._canEdit(true)) return;
		let payload = this._extractDragPayload(e);
		if (!payload) return;
		let item = null;
		if (payload.items && payload.items.length > 0) {
			if (payload.items.length !== 1) return;
			item = payload.items[0];
		} else if (payload.baseID || payload.id) {
			item = payload;
		}
		if (!item) return;
		let targetID = item.baseID || item.id;
		if (!targetID) return;
		if (item.type === 'HILayer' && this._layer && targetID === this._layer.id) return;
		this._setLinkTarget(targetID);
	}

	_extractDragPayload(e) {
		return readLegacyTransfer(e, {exactItems: 1});
	}

	_setLinkDropActive(active) {
		this._ui.linkTarget.toggleClass('yl-linkdrop-active', active);
		this._ui.noLink.toggleClass('yl-linkdrop-active', active);
	}

	_setLinkTarget(targetID) {
		if (!this._layer || !targetID) return;
		this._emitLayerPropertyIntent('layer-property:set-link-target', {targetID});
	}

	_openLinkTarget() {
		if (!this._layer || !this._layer.linkInfo) return;
		this._emitLayerPropertyIntent('layer-property:open-link-target', {linkInfo: this._layer.linkInfo});
	}

	_removeLinkTarget() {
		if (!this._layer || !this._layer.linkInfo) return;
		this._emitLayerPropertyIntent('layer-property:remove-link-target');
	}

	_setEditingEnabled(enabled) {
		if (this._ui.noLink) this._ui.noLink.html(t(enabled ? 'layers.noLink' : 'layers.linkAbsent'));
		this._ui.colorSelectButton.prop('disabled', !enabled);
		this._ui.colorSelect.toggleClass('disabled', !enabled);
		this._ui.colorPicker.prop('disabled', !enabled);
		if (!enabled) this._hideColorMenu();
		this._ui.opacitySlider.prop('disabled', !enabled);
		this._ui.opacityField.prop('disabled', !enabled);
		this._ui.addColorButton.prop('disabled', !enabled);
		this._metadataEditorControl.setEditable(enabled);
		this._metadataEditorControl.setTranscriptionAction(() => this._requestTranscription(), enabled && this._transcriptionEnabled);
		this._ui.tagsButton.setEnabled(enabled);
		if (enabled) this._syncColorSelection();
	}

	_buildColorOptions() {
		this._ui.colorSelectNative.empty();
		this._ui.colorSelectMenu.empty();
		for (let i = 0; i < this._projectColors.length; i++) {
			let color = this._normalizeColor(this._projectColors[i]);
			let value = 'lib_'+i;
			let option = $('<option></option>');
			option.attr('value', value);
			option.text('RGB '+color.red+','+color.green+','+color.blue);
			this._ui.colorSelectNative.append(option);

			let item = $('<div class="yl-layer-color-item"></div>');
			item.attr('data-value', value);
			let swatch = $('<span class="yl-layercolor-swatch"></span>');
			swatch.css('background-color', this._colorToCSS(color));
			let label = $('<span class="yl-layer-color-label"></span>');
			label.text('RGB '+color.red+','+color.green+','+color.blue);
			item.append(swatch);
			item.append(label);
			this._ui.colorSelectMenu.append(item);
		}
		let customOption = $('<option></option>');
		customOption.attr('value', 'custom');
		customOption.text('Eigene...');
		this._ui.colorSelectNative.append(customOption);

		let customItem = $('<div class="yl-layer-color-item"></div>');
		customItem.attr('data-value', 'custom');
		let customSwatch = $('<span class="yl-layercolor-swatch"></span>');
		customSwatch.css('background-color', this._colorToCSS(this._customColor));
		let customLabel = $('<span class="yl-layer-color-label"></span>');
		customLabel.text('Eigene...');
		customItem.append(customSwatch);
		customItem.append(customLabel);
		this._ui.colorSelectMenu.append(customItem);
	}

	_syncColorSelection() {
		if (!this._layer) return;
		let matchIndex = -1;
		for (let i = 0; i < this._projectColors.length; i++) {
			let color = this._normalizeColor(this._projectColors[i]);
			if (color.red === this._layer.red && color.green === this._layer.green && color.blue === this._layer.blue) {
				matchIndex = i;
				break;
			}
		}
		if (matchIndex >= 0) {
			this._setColorSelectValue('lib_'+matchIndex);
			this._ui.addColorButton.prop('disabled', true);
		} else {
			this._setColorSelectValue('custom');
			this._ui.addColorButton.prop('disabled', !this._canEdit(true));
		}
		this._updateColorSwatch();
	}

	_updateColorSwatch() {
		this._updateColorSelectDisplay();
	}

	_getColorSelectValue() {
		if (this._ui.colorSelectNative) return this._ui.colorSelectNative.val();
		return null;
	}

	_setColorSelectValue(value) {
		if (this._ui.colorSelectNative) this._ui.colorSelectNative.val(value);
	}

	_updateColorSelectDisplay() {
		if (!this._layer) {
			if (this._ui.colorSelectButton) {
				this._ui.colorSelectButton.empty();
				let swatch = $('<span class="yl-layercolor-swatch"></span>');
				swatch.css('background-color', '#CCCCCC');
				this._ui.colorSelectButton.append(swatch);
			}
			return;
		}
		let value = this._getColorSelectValue();
		let label = '';
		let swatchColor = null;
		if (value && value.startsWith('lib_')) {
			let index = parseInt(value.substring(4), 10);
			if (!Number.isNaN(index) && this._projectColors[index]) {
				let color = this._normalizeColor(this._projectColors[index]);
				label = 'RGB '+color.red+','+color.green+','+color.blue;
				swatchColor = this._colorToCSS(color);
			}
		} else if (value === 'custom') {
			label = 'Eigene...';
			swatchColor = this._colorToCSS(this._customColor);
		}

		if (!label) label = 'Eigene...';
		if (!swatchColor) swatchColor = this._colorToCSS(this._customColor);

		if (this._ui.colorSelectButton) {
			this._ui.colorSelectButton.empty();
			let swatch = $('<span class="yl-layercolor-swatch"></span>');
			swatch.css('background-color', swatchColor);
			let text = $('<span class="yl-layer-color-label"></span>');
			text.text(label);
			this._ui.colorSelectButton.append(swatch);
			this._ui.colorSelectButton.append(text);
		}

		if (this._ui.colorSelectMenu) {
			this._ui.colorSelectMenu.find('.yl-layer-color-item').removeClass('active');
			if (value) this._ui.colorSelectMenu.find('.yl-layer-color-item[data-value="'+value+'"]').addClass('active');
			let customItem = this._ui.colorSelectMenu.find('.yl-layer-color-item[data-value="custom"]');
			if (customItem.length) customItem.find('.yl-layercolor-swatch').css('background-color', this._colorToCSS(this._customColor));
		}
	}

	_toggleColorMenu(e) {
		if (this._ui.colorSelectButton && this._ui.colorSelectButton.prop('disabled')) return;
		if (this._colorMenuOpen) this._hideColorMenu();
		else this._showColorMenu();
		if (e && e.preventDefault) e.preventDefault();
		if (e && e.stopPropagation) e.stopPropagation();
	}

	_showColorMenu() {
		if (!this._ui.colorSelectMenu) return;
		this._colorMenuOpen = true;
		this._ui.colorSelectMenu.addClass('open');
	}

	_hideColorMenu() {
		if (!this._ui.colorSelectMenu) return;
		this._colorMenuOpen = false;
		this._ui.colorSelectMenu.removeClass('open');
	}

	_selectColorMenuItem(item) {
		if (!item || !item.length) return;
		let value = item.data('value');
		if (!value) return;
		this._setColorSelectValue(value);
		this._updateColorSelectDisplay();
		this._hideColorMenu();
		let view = this;
		setTimeout(function() { view._handleColorSelect(); }, 0);
	}

	_handleColorSelect() {
		if (!this._layer || !this._canEdit(true)) return;
		let value = this._getColorSelectValue();
		if (value === 'custom') {
			this._openCustomColorPicker();
			return;
		}
		if (value && value.startsWith('lib_')) {
			let index = parseInt(value.substring(4), 10);
			if (!Number.isNaN(index) && this._projectColors[index]) {
				let color = this._normalizeColor(this._projectColors[index]);
				this._applyLayerColor(color);
				this._ui.addColorButton.prop('disabled', true);
			}
		}
		this._updateColorSelectDisplay();
	}

	_handleColorPicker() {
		if (!this._layer || !this._canEdit(true)) return;
		let hex = this._ui.colorPicker.val();
		if (!hex) return;
		let color = this._hexToRGB(hex);
		this._customColor = color;
		this._applyLayerColor(color);
		this._ui.addColorButton.prop('disabled', !this._canEdit(true));
		this._setColorSelectValue('custom');
		this._updateColorSelectDisplay();
	}

	_openCustomColorPicker() {
		if (!this._layer || !this._canEdit(true)) return;
		this._ui.colorPicker.val(this._rgbToHex(this._customColor));
		this._ui.colorPicker.trigger('click');
	}

	_addColorToLibrary() {
		if (!this._layer) return;
		if (!this._canEdit(true)) return;
		let color = {red: this._layer.red, green: this._layer.green, blue: this._layer.blue};
		for (let i = 0; i < this._projectColors.length; i++) {
			let existing = this._normalizeColor(this._projectColors[i]);
			if (existing.red === color.red && existing.green === color.green && existing.blue === color.blue) {
				this._syncColorSelection();
				return;
			}
		}
		let persistPromise = this._emitLayerPropertyIntent('layer-property:add-project-color', {color});
		if (persistPromise && typeof persistPromise.catch === 'function') persistPromise.catch(function() {});
	}

	_applyLayerColor(color) {
		if (!this._layer || !color) return;
		this._layer.red = color.red;
		this._layer.green = color.green;
		this._layer.blue = color.blue;
		this._propertyDirty = true;
		this._updatePropertySummary();
		this._updateColorSwatch();
		this._refreshDependentViews({repaintShapes: true, refreshLayerList: true});
	}

	_handleOpacitySlider() {
		if (!this._layer || this._syncingOpacity || !this._canEdit(true)) return;
		let value = this._getOpacityValue();
		this._setOpacityValue(value);
	}

	_handleOpacityField() {
		if (!this._layer || !this._canEdit(true)) return;
		let value = parseInt(this._ui.opacityField.val(), 10);
		if (Number.isNaN(value)) value = 100;
		value = Math.min(100, Math.max(0, value));
		let layerOpacity = Math.round((255 / 100) * value);
		if (layerOpacity > 0 && layerOpacity < 255) layerOpacity = layerOpacity + 1;
		this._setOpacityValue(layerOpacity);
	}

	_setOpacityValue(value, apply = true) {
		this._syncingOpacity = true;
		this._ui.opacitySlider.val(value);
		let relOpacity = Math.round((value / 255) * 100);
		this._ui.opacityField.val(relOpacity);
		this._syncingOpacity = false;
		// Display rounding must never modify authoritative opacity on load/reset.
		if (apply) this._applyOpacityValue(value);
	}

	_getOpacityValue() {
		let value = parseInt(this._ui.opacitySlider.val(), 10);
		if (Number.isNaN(value)) value = 255;
		return value;
	}

	_applyOpacityValue(value) {
		if (!this._layer) return;
		let relOpacity = value / 255;
		this._layer.opacity = relOpacity;
		this._propertyDirty = true;
		this._updatePropertySummary();
		this._refreshDependentViews({repaintShapes: true});
		this.updateUI();
	}

	_handleSave() {
		if (!this._layer) return;
		this._emitLayerPropertyIntent('layer-property:save');
	}

	_handleReset() {
		if (!this._layer) return;
		let handled = this._emitLayerPropertyIntent('layer-property:reset', {layer: this._layer});
		if (handled === true) return;
		this._resetLocalChanges();
	}

	_resetLocalChanges() {
		this._metadataEditorControl.resetChanges();
		if (this._layer && this._originalColor) {
			this._layer.opacity = this._originalOpacity;
			this._setOpacityValue(Math.round((this._originalOpacity ?? 1) * 255), false);
		}
		if (this._layer && this._originalColor) {
			this._customColor = {red: this._originalColor.red, green: this._originalColor.green, blue: this._originalColor.blue};
			this._applyLayerColor(this._originalColor);
		}
		this._propertyDirty = false;
		this._syncColorSelection();
		this._refreshDependentViews({repaintShapes: true, refreshLayerList: true});
		this.updateUI();
	}

	_normalizeColor(color) {
		if (color == null) return {red: 0, green: 0, blue: 0};
		if (typeof color === 'string') {
			if (color.startsWith('#')) return this._hexToRGB(color);
			let parts = color.replace('rgb', '').replace('(', '').replace(')', '').split(',');
			if (parts.length >= 3) {
				return {red: parseInt(parts[0], 10), green: parseInt(parts[1], 10), blue: parseInt(parts[2], 10)};
			}
		}
		if (Array.isArray(color) && color.length >= 3) return {red: color[0], green: color[1], blue: color[2]};
		if (typeof color === 'object') {
			if ('red' in color && 'green' in color && 'blue' in color) return {red: color.red, green: color.green, blue: color.blue};
			if ('r' in color && 'g' in color && 'b' in color) return {red: color.r, green: color.g, blue: color.b};
		}
		return {red: 0, green: 0, blue: 0};
	}

	_colorToCSS(color) {
		return 'rgb('+color.red+','+color.green+','+color.blue+')';
	}

	_rgbToHex(color) {
		let r = color.red.toString(16).padStart(2, '0');
		let g = color.green.toString(16).padStart(2, '0');
		let b = color.blue.toString(16).padStart(2, '0');
		return '#'+r+g+b;
	}

	_hexToRGB(hex) {
		let normalized = hex.replace('#', '');
		if (normalized.length === 3) normalized = normalized[0]+normalized[0]+normalized[1]+normalized[1]+normalized[2]+normalized[2];
		let r = parseInt(normalized.substring(0,2), 16);
		let g = parseInt(normalized.substring(2,4), 16);
		let b = parseInt(normalized.substring(4,6), 16);
		return {red: r, green: g, blue: b};
	}
}
