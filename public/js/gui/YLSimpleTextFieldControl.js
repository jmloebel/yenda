import YLTextFieldControl from './YLTextFieldControl.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLSimpleTextFieldControl extends YLTextFieldControl {
	constructor(title) {
		super(title);
		
		this.initComponents();
	}
	
	get text() {
		return this._ui.value.val();
	}
	set text(text) {
		this._ui.value.val(text);
	}

	setAssistanceAction(handler, enabled=true) {
		this._assistanceHandler = typeof handler === 'function' ? handler : null;
		this._ui.assistanceButton
			.toggleClass('d-none', !this._assistanceHandler)
			.prop('disabled', !this._assistanceHandler || !enabled || !this._editable);
	}

	async applyAssistanceText(value, mode='insert') {
		if (!this._editable) throw new Error('research_assistance_target_readonly');
		let normalized=String(value==null?'':value).replace(/\r\n?|\f/g,'\n');
		if (!normalized.trim()) throw new Error('research_assistance_evidence_selection_empty');
		let before=this.text||'';
		if (mode==='replace') this.text=normalized;
		else if (mode==='append') this.text=before+(before?' ':'')+normalized;
		else {
			if (before) throw new Error('research_assistance_insert_requires_empty_target');
			this.text=normalized;
		}
		return {before,after:this.text};
	}

	initComponents() {
		this._ui.template = '<div class="yltextfield-simple"><div class="yl-richtext-titlebar"><div class="field-title badge"></div><button type="button" class="yl-richtext-assistance-button d-none" aria-label=""><i class="fas fa-wand-magic-sparkles" aria-hidden="true"></i></button></div><div class="input-group input-group-sm flex-nowrap"><input type="text" class="field-value form-control form-control-sm" placeholder="" aria-label=""></div></div>';
		this._ui.element = $(this._ui.template);
		this._ui.title = this._ui.element.find('.field-title');
		this._ui.value = this._ui.element.find('.field-value');
		this._ui.assistanceButton = this._ui.element.find('.yl-richtext-assistance-button');
		this._assistanceHandler=null;
		this._editable=true;
		this._ui.assistanceButton.on('click',()=>{ if (this._assistanceHandler) void this._assistanceHandler(); });
		
		this.updateUI();		
	}
	
	setFocus(focus) {
		if (focus) this._ui.value.focus(); else this._ui.value.blur();
	}

	focusAndSelect() {
		let input = this._ui.value.get(0);
		if (!input || input.disabled) return false;
		input.focus();
		if (typeof input.select === 'function') input.select();
		return true;
	}
	
	updateTitle(title) {
		this._title = ( title != null ) ? title : '';
		this.updateUI();
	}
	
	setEmptyText(placeholder) {
		this._ui.value.attr('placeholder', (placeholder != null) ? placeholder : '' );
	}
	
	setEditable(editable, {readOnly=false}={}) {
		this._editable=editable===true;
		this._ui.value.prop('disabled', !this._editable && !readOnly).prop('readOnly', !this._editable && readOnly);
		this._ui.assistanceButton.prop('disabled',!this._editable||!this._assistanceHandler);
	}
	
	updateUI() {
		this._ui.title.text(this._title);
		this._ui.value.attr('aria-label', this._title);
		this._ui.assistanceButton.attr('aria-label',this._title);
	}
}
