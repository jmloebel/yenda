import YLTextFieldControl from './YLTextFieldControl.js';
import {
	editorHTMLToLegacyRichTextModel,
	getLegacyRichTextRangeMode,
	legacyRichTextClipboardToEditorHTML,
	legacyRichTextModelToEditorHTML,
	serializeLegacyRichTextChunks
} from '../util/LegacyRichTextCodec.js';
import {readLegacyTransfer} from '../util/LegacyTransfer.js';
import {getUILocale, t} from '../util/Localization.js';

export const LEGACY_RICH_TEXT_PRESENTATION_MODES = Object.freeze([
	'bold',
	'italic',
	'underline',
	'superscript',
	'subscript',
	'literal'
]);

const LEGACY_RICH_TEXT_ICONS = Object.freeze({
	bold: 'fas fa-bold',
	italic: 'fas fa-italic',
	underline: 'fas fa-underline',
	superscript: 'fas fa-superscript',
	subscript: 'fas fa-subscript',
	literal: 'fas fa-code'
});

const LEGACY_RICH_TEXT_MODE_CLASSES = ['regular', ...LEGACY_RICH_TEXT_PRESENTATION_MODES]
	.map((mode) => 'yl-richtext-mode-' + mode).join(' ');

export function getLegacyRichTextDropItem(dataTransfer) {
	let payload = readLegacyTransfer(dataTransfer, {exactItems: 1});
	if ( !payload ) return null;
	let item = payload.items[0];
	let target = item.uuid || item.baseID || item.id;
	if ( target == null || String(target).trim().length === 0 ) return null;
	return {
		target: String(target).trim(),
		title: String(item.title || item.uuid || item.baseID || item.id || '').trim(),
		type: String(item.type || '').trim()
	};
}

/**
 * @author Jens-Martin Loebel
 */
export default class YLRichTextFieldControl extends YLTextFieldControl {
	constructor(title) {
		super(title);

		this.initComponents();
	}

	get text() {
		if ( !this._editorInitialized || !this._dirty ) return this._text;
		this._text = this._ui.value.summernote('isEmpty')
			? ''
			: editorHTMLToLegacyRichTextModel(this._ui.value.summernote('code'));
		return this._text;
	}
	set text(model) {
		this._text = String(model == null ? '' : model);
		this._dirty = false;
		if ( this._editorInitialized ) this._applyTextModel();
	}

	set height(height) {
		if ( height instanceof Number ) height += 'px';
		this._ui.element.find('.note-editable').css('height', height);
	}

	_modelToHTML(value) {
		return legacyRichTextModelToEditorHTML(value);
	}

	_getSummernoteContext() {
		return this._summernoteContext || this._ui.value.data('summernote') || null;
	}

	_createLegacyModeButton(mode) {
		let field = this;
		return function() {
			return $.summernote.ui.button({
				className: 'note-btn-legacy-' + mode,
				contents: '<i class="' + LEGACY_RICH_TEXT_ICONS[mode] + '" aria-hidden="true"></i>',
				tooltip: t('richText.' + mode),
				click: function() { field._applyLegacyMode(mode); }
			}).render();
		};
	}

	_createUnlinkButton() {
		let field = this;
		return function() {
			return $.summernote.ui.button({
				className: 'note-btn-legacy-unlink',
				contents: '<i class="fas fa-link-slash" aria-hidden="true"></i>',
				tooltip: t('richText.removeLink'),
				click: function() {
					if (!field._editable) return;
					let context = field._getSummernoteContext();
					if ( context ) context.invoke('editor.unlink');
					field._updateLegacyModeButtons();
				}
			}).render();
		};
	}

	_applyLegacyMode(requestedMode) {
		if (!this._editable) return;
		let context = this._getSummernoteContext();
		let editor = context && context.modules ? context.modules.editor : null;
		let editable = this._ui.element.find('.note-editable').get(0);
		if ( !editor || !editable || !LEGACY_RICH_TEXT_PRESENTATION_MODES.includes(requestedMode) ) return;

		editor.restoreRange();
		let range = editor.getLastRange();
		let currentMode = getLegacyRichTextRangeMode(editable, range.nativeRange());
		let targetMode = currentMode === requestedMode ? 'regular' : requestedMode;

		editor.beforeCommand();
		range.select();
		// The Java StyledDocument replaces every prior attribute in the selected
		// run. Let the browser split existing inline markup before adding the one
		// requested legacy mode.
		document.execCommand('removeFormat', false, null);
		document.execCommand('unlink', false, null);
		editor.setLastRange();
		range = editor.getLastRange();
		let styleNodes = editor.style.styleNodes(range);
		for ( let node of styleNodes ) {
			let element = $(node);
			element
				.attr('data-yenda-richtext-mode', targetMode)
				.addClass('yl-richtext-mode')
				.removeClass(LEGACY_RICH_TEXT_MODE_CLASSES)
				.addClass('yl-richtext-mode-' + targetMode);
		}

		if ( range.isCollapsed() && styleNodes.length > 0 ) {
			let placeholder = styleNodes[0];
			placeholder.setAttribute('data-yenda-richtext-placeholder', 'true');
			// Match Summernote's collapsed font-style workaround. U+FEFF keeps
			// subsequent Chromium input inside the semantic span.
			if ( placeholder.textContent.length === 0 ) placeholder.appendChild(document.createTextNode('\ufeff'));
			this._ui.element.find('.note-editable').data('bogus', placeholder);
			let caret = document.createRange();
			// Select the bogus character instead of collapsing after it. Browser
			// input then replaces the character inside the span, preserving mode.
			caret.selectNodeContents(placeholder.firstChild);
			let selection = document.getSelection();
			selection.removeAllRanges();
			selection.addRange(caret);
			editor.setLastRange();
		} else {
			range.select();
			editor.setLastRange(range);
		}

		editor.afterCommand();
		this._dirty = true;
		this._updateLegacyModeButtons();
	}

	_updateLegacyModeButtons() {
		let context = this._getSummernoteContext();
		let editor = context && context.modules ? context.modules.editor : null;
		let editable = this._ui.element.find('.note-editable').get(0);
		if ( !editor || !editable ) return;
		let range = editor.getLastRange();
		let mode = getLegacyRichTextRangeMode(editable, range.nativeRange());
		for ( let candidate of LEGACY_RICH_TEXT_PRESENTATION_MODES ) {
			let active = candidate === mode;
			this._ui.element.find('.note-btn-legacy-' + candidate)
				.toggleClass('active', active)
				.attr('aria-pressed', active ? 'true' : 'false');
		}
		let onLink = mode === 'link';
		this._ui.element.find('.note-btn-legacy-unlink')
			.prop('disabled', !this._editable || !onLink)
			.attr('aria-disabled', (!this._editable || !onLink) ? 'true' : 'false');
	}

	_setDropCaret(event) {
		let originalEvent = event && event.originalEvent ? event.originalEvent : event;
		let documentRef = this._ui.element.get(0).ownerDocument;
		let range = null;
		if ( typeof documentRef.caretRangeFromPoint === 'function' ) {
			range = documentRef.caretRangeFromPoint(originalEvent.clientX, originalEvent.clientY);
		} else if ( typeof documentRef.caretPositionFromPoint === 'function' ) {
			let position = documentRef.caretPositionFromPoint(originalEvent.clientX, originalEvent.clientY);
			if ( position ) {
				range = documentRef.createRange();
				range.setStart(position.offsetNode, position.offset);
				range.collapse(true);
			}
		}
		if ( !range ) return;
		let editable = this._ui.element.find('.note-editable').get(0);
		if ( !editable.contains(range.startContainer) ) return;
		let selection = documentRef.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
		if ( this._summernoteContext && this._summernoteContext.modules ) this._summernoteContext.modules.editor.setLastRange();
	}

	_insertDroppedLink(item, event) {
		let context = this._getSummernoteContext();
		if ( !context || !item ) return false;
		this._setDropCaret(event);
		let editor = context.modules.editor;
		editor.restoreRange();
		let range = editor.getLastRange();
		let selectedText = range.toString();
		let title = item.title || item.target;
		context.invoke('editor.createLink', {
			text: selectedText.length > 0 ? selectedText : t('richText.linkTo', {title}),
			url: 'PeTAL://' + item.target,
			isNewWindow: false,
			range
		});
		this._dirty = true;
		this._updateLegacyModeButtons();
		return true;
	}

	_applyTextModel() {
		if ( !this._editorInitialized ) return;
		this._applyingModel = true;
		try {
			this._ui.value.summernote('code', this._modelToHTML(this._text));
		} catch(e) {
		} finally {
			this._applyingModel = false;
		}
	}

	isApplyingModel() {
		return this._applyingModel === true;
	}

	setAssistanceAction(handler, enabled=true) {
		this._assistanceHandler = typeof handler === 'function' ? handler : null;
		this._ui.assistanceButton
			.toggleClass('d-none', !this._assistanceHandler)
			.prop('disabled', !this._assistanceHandler || !enabled || !this._editable);
	}

	async applyAssistanceText(value, mode='insert', chunks=null) {
		let normalized = String(value == null ? '' : value).replace(/\r\n?|\f/g, '\n');
		if (!normalized.trim()) throw new Error('research_assistance_ocr_no_text');
		let formatted = Array.isArray(chunks) && chunks.length > 0
			? serializeLegacyRichTextChunks(chunks.map((chunk) => ({mode:chunk.mode, text:String(chunk.text || ''), ref:''})))
			: serializeLegacyRichTextChunks([{mode:'regular', text:normalized, ref:''}]);
		await this._ui.init;
		if (!this._editable) throw new Error('research_assistance_target_readonly');
		let before = this.text || '';
		if (mode === 'replace') {
			this.text = formatted;
			this._dirty = true;
		} else if (mode === 'append') {
			this.text = before + (before ? serializeLegacyRichTextChunks([{mode:'regular', text:'\n', ref:''}]) : '') + formatted;
			this._dirty = true;
		} else {
			this._ui.value.summernote('focus');
			if (Array.isArray(chunks) && chunks.length > 0) this._ui.value.summernote('pasteHTML', legacyRichTextModelToEditorHTML(formatted).replace(/^<p>|<\/p>$/g, ''));
			else this._ui.value.summernote('insertText', normalized);
			this._dirty = true;
		}
		return {before, after:this.text};
	}


	initComponents() {
		this._ui.template = '<div class="yltextfield-rich"><div class="yl-richtext-titlebar"><div class="field-title badge"></div><button type="button" class="yl-richtext-assistance-button d-none" aria-label=""><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i></button></div><div class="input-group input-group-sm flex-nowrap"><textarea name="" class="field-value form-control form-control-sm" placeholder="" aria-label=""></textarea></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.title = this._ui.element.find('.field-title');
		this._ui.value = this._ui.element.find('.field-value');
		this._ui.assistanceButton = this._ui.element.find('.yl-richtext-assistance-button');
		this._assistanceHandler = null;
		this._ui.assistanceButton.on('click', () => { if (this._assistanceHandler) void this._assistanceHandler(); });
		this._editorInitialized = false;
		this._applyingModel = false;
		this._dirty = false;
		this._editable = true;
		this._summernoteContext = null;
		this.updateUI();

		// init rich text editor plugin
		let field = this;
		this._ui.init = new Promise(function(resolve, reject) {
			setTimeout(function() {
				let buttons = {};
				for ( let mode of LEGACY_RICH_TEXT_PRESENTATION_MODES ) buttons['legacy' + mode] = field._createLegacyModeButton(mode);
				buttons.legacyUnlink = field._createUnlinkButton();
				field._ui.value.summernote({
					lang: getUILocale() === 'de' ? 'de-DE' : 'en-US',
					height: 90,
					minHeight: 30,
					maxHeight: 195,
					codeviewFilter: false,
					codeviewIframeFilter: true,
					disableDragAndDrop: true,
					shortcuts: false,
					toolbar: [
						['legacyStyle', LEGACY_RICH_TEXT_PRESENTATION_MODES.map((mode) => 'legacy' + mode)],
						['legacyLink', ['legacyUnlink']],
					],
					buttons,
					callbacks: {
						onChange: function() {
							if ( !field.isApplyingModel() ) field._dirty = true;
							field._updateLegacyModeButtons();
						},
						onKeyup: function() { field._updateLegacyModeButtons(); },
						onMouseup: function() { field._updateLegacyModeButtons(); },
						onPaste: function(event) {
							if (!field._editable) { event.preventDefault(); return; }
							let originalEvent = event && event.originalEvent ? event.originalEvent : event;
							let clipboardData = originalEvent ? originalEvent.clipboardData : null;
							if ( !clipboardData ) return;
							let documentRef = field._ui.element.get(0).ownerDocument;
							let safeHTML = legacyRichTextClipboardToEditorHTML(clipboardData, documentRef);
							event.preventDefault();
							if ( !safeHTML ) return;
							let context = field._getSummernoteContext();
							if ( context ) context.invoke('editor.pasteHTML', safeHTML);
						},
					}
				});
				field._summernoteContext = field._ui.value.data('summernote') || null;
				field._editorInitialized = true;
				field._applyTextModel();
				let editable = field._ui.element.find('.note-editable');
				editable.on('keydown', function(event) {
					if (!field._editable) return;
					if ( !(event.metaKey || event.ctrlKey) || event.altKey ) return;
					let shortcuts = {b: 'bold', i: 'italic', u: 'underline'};
					let mode = shortcuts[String(event.key || '').toLowerCase()];
					if ( !mode ) return;
					event.preventDefault();
					event.stopImmediatePropagation();
					field._applyLegacyMode(mode);
				});
				// disable drop of html contents on area
				editable.on('dragover', function(event) {
					if (!field._editable) return;
					let dt = event.originalEvent ? event.originalEvent.dataTransfer : null;
					if ( getLegacyRichTextDropItem(dt) ) {
						event.preventDefault();
						dt.dropEffect = 'link';
						field._ui.element.addClass('yl-richtext-link-drop-active');
					}
				}).on('dragleave', function() {
					field._ui.element.removeClass('yl-richtext-link-drop-active');
				}).on('drop', function(event) {
					event.preventDefault();
					if (!field._editable) return;
					let dt = event.originalEvent.dataTransfer;
					field._ui.element.removeClass('yl-richtext-link-drop-active');
					let linkItem = getLegacyRichTextDropItem(dt);
					if ( linkItem && field._insertDroppedLink(linkItem, event) ) return;
					let data = dt.getData('text/plain');
					if ( data ) field._ui.value.summernote('insertText', data);
				});
				editable.on('dblclick', 'a', function(event) {
					event.preventDefault();
					let target = String($(this).attr('data-yenda-link-target') || $(this).attr('href') || '').replace(/^petal:\/\//i, '');
					if ( !target || !window.YLEditor || !window.YLEditor.manager ) return;
					window.YLEditor.manager.getBaseQuickInfo(target).then((info) => {
						if ( info ) window.YLEditor.gui.openContentEditor(info);
					}).catch(() => {});
				});
				field.updateLanguage();
				field._updateLegacyModeButtons();
				resolve();

			}, 0);
		});


	}

	updateTitle(title) {
		this._title = ( title != null ) ? title : '';
		this.updateUI();
	}

	updateLanguage() {
		for ( let mode of LEGACY_RICH_TEXT_PRESENTATION_MODES ) {
			let label = t('richText.' + mode);
			this._ui.element.find('.note-btn-legacy-' + mode).attr({
				'aria-label': label,
				'title': label,
				'data-original-title': label
			});
		}
		let unlinkLabel = t('richText.removeLink');
		this._ui.element.find('.note-btn-legacy-unlink').attr({
			'aria-label': unlinkLabel,
			'title': unlinkLabel,
			'data-original-title': unlinkLabel
		});
		this._ui.assistanceButton.attr({'aria-label':t('transcription.request'),'title':t('transcription.request')});
	}

	setEditable(editable, {readOnly=false}={}) {
		this._editable = !!editable;
		this._readOnly = !this._editable && readOnly;
		this._ui.assistanceButton.prop('disabled', !editable || !this._assistanceHandler);
		this._ui.init.then((init)=>{
			// Use the latest permission after delayed initialization, not an earlier
			// captured request. Repeated UI refreshes must not disturb the caret.
			if (this._appliedEditable === this._editable && this._appliedReadOnly === this._readOnly) return;
			this._ui.value.summernote(this._editable ? 'enable' : 'disable');
			this._ui.element.find('.note-editable').attr({'aria-readonly': this._editable ? 'false' : 'true', tabindex: this._readOnly ? '0' : null});
			this._appliedEditable = this._editable;
			this._appliedReadOnly = this._readOnly;
			this._updateLegacyModeButtons();
		});
	}

	updateUI() {
		this._ui.title.text(this._title);
		this._ui.value.attr('aria-label', this._title);
		this._ui.value.attr('name', this._title);
	}
}
