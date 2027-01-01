const MODEL_DELIMITER = '{#}';
const ESCAPED_MODEL_DELIMITER = '{\\#}';

const MODES = new Set([
	'regular',
	'bold',
	'italic',
	'underline',
	'subscript',
	'superscript',
	'literal',
	'link'
]);

const BLOCK_TAGS = new Set([
	'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'dt', 'dd',
	'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3',
	'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p',
	'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul'
]);

const IGNORED_TAGS = new Set(['script', 'style', 'noscript', 'template']);

function normalizeNewlines(value) {
	return String(value == null ? '' : value).replace(/\r\n?|\n/g, '\n');
}

function normalizeMode(mode) {
	return MODES.has(mode) ? mode : 'regular';
}

function unescapeModelText(value) {
	return String(value == null ? '' : value).split(ESCAPED_MODEL_DELIMITER).join(MODEL_DELIMITER);
}

function escapeModelText(value) {
	return String(value == null ? '' : value).split(MODEL_DELIMITER).join(ESCAPED_MODEL_DELIMITER);
}

function escapeHTMLText(value) {
	return String(value == null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function escapeHTMLAttribute(value) {
	return escapeHTMLText(value).replace(/"/g, '&quot;');
}

function getNodeTag(node) {
	return node && typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '';
}

function getAttribute(node, name) {
	if ( !node || typeof node.getAttribute !== 'function' ) return null;
	let value = node.getAttribute(name);
	return value == null ? null : String(value);
}

function getLinkTarget(node, inheritedTarget='') {
	let target = getAttribute(node, 'data-yenda-link-target');
	if ( target == null || target.length === 0 ) target = getAttribute(node, 'href');
	if ( target == null || target.length === 0 ) return inheritedTarget;
	return target.replace(/^petal:\/\//i, '');
}

function getElementMode(node, inheritedMode='regular', inheritedTarget='') {
	if ( inheritedMode === 'link' ) return {mode: 'link', ref: inheritedTarget};

	let tag = getNodeTag(node);
	let explicitMode = normalizeMode(getAttribute(node, 'data-yenda-richtext-mode'));
	if ( getAttribute(node, 'data-yenda-richtext-mode') != null ) {
		return {
			mode: explicitMode,
			ref: explicitMode === 'link' ? getLinkTarget(node, inheritedTarget) : ''
		};
	}

	if ( tag === 'a' ) return {mode: 'link', ref: getLinkTarget(node, inheritedTarget)};
	if ( tag === 'b' || tag === 'strong' ) return {mode: 'bold', ref: ''};
	if ( tag === 'i' || tag === 'em' ) return {mode: 'italic', ref: ''};
	if ( tag === 'u' ) return {mode: 'underline', ref: ''};
	if ( tag === 'sub' ) return {mode: 'subscript', ref: ''};
	if ( tag === 'sup' ) return {mode: 'superscript', ref: ''};
	if ( tag === 'pre' || tag === 'code' ) return {mode: 'literal', ref: ''};

	let style = (getAttribute(node, 'style') || '').toLowerCase();
	if ( /font-weight\s*:\s*(bold|[6-9]00)/.test(style) ) return {mode: 'bold', ref: ''};
	if ( /font-style\s*:\s*italic/.test(style) ) return {mode: 'italic', ref: ''};
	if ( /text-decoration(?:-line)?\s*:[^;]*underline/.test(style) ) return {mode: 'underline', ref: ''};
	if ( /vertical-align\s*:\s*sub/.test(style) ) return {mode: 'subscript', ref: ''};
	if ( /vertical-align\s*:\s*(super|sup)/.test(style) ) return {mode: 'superscript', ref: ''};

	return {mode: normalizeMode(inheritedMode), ref: inheritedMode === 'link' ? inheritedTarget : ''};
}

/**
 * Resolves the effective legacy mode at a DOM node. Nested browser markup is
 * reduced with the same precedence rules as editorDOMToLegacyRichTextModel().
 */
export function getLegacyRichTextModeAtNode(node, root=null) {
	let current = node && node.nodeType === 1 ? node : (node ? node.parentNode : null);
	let ancestors = [];
	while ( current && current !== root ) {
		if ( current.nodeType === 1 ) ancestors.push(current);
		current = current.parentNode;
	}
	if ( root && root.nodeType === 1 ) ancestors.push(root);

	let context = {mode: 'regular', ref: ''};
	for ( let element of ancestors.reverse() ) context = getElementMode(element, context.mode, context.ref);
	return context;
}

/**
 * Returns the one effective mode shared by a browser selection, or null for a
 * mixed selection. This mirrors the Java editor's single selected style state.
 */
export function getLegacyRichTextRangeMode(root, nativeRange) {
	if ( !root || !nativeRange ) return 'regular';
	if ( nativeRange.collapsed ) return getLegacyRichTextModeAtNode(nativeRange.startContainer, root).mode;

	let documentRef = root.ownerDocument || globalThis.document;
	if ( !documentRef || typeof documentRef.createTreeWalker !== 'function' ) {
		return getLegacyRichTextModeAtNode(nativeRange.startContainer, root).mode;
	}

	let walker = documentRef.createTreeWalker(root, 4);
	let modes = new Set();
	let node = walker.nextNode();
	while ( node ) {
		let intersects = false;
		try {
			intersects = typeof nativeRange.intersectsNode === 'function' && nativeRange.intersectsNode(node);
		} catch (error) {
			intersects = false;
		}
		if ( intersects && String(node.nodeValue || '').length > 0 ) {
			modes.add(getLegacyRichTextModeAtNode(node, root).mode);
			if ( modes.size > 1 ) return null;
		}
		node = walker.nextNode();
	}
	return modes.size === 1 ? Array.from(modes)[0] : getLegacyRichTextModeAtNode(nativeRange.startContainer, root).mode;
}

function renderChunkText(text, mode, ref='') {
	let breakAttributes = ' data-yenda-richtext-mode="' + escapeHTMLAttribute(mode) + '"';
	if ( mode === 'link' ) breakAttributes += ' data-yenda-link-target="' + escapeHTMLAttribute(ref) + '"';
	let escapedText = escapeHTMLText(text)
		// Preserve intentional OCR/transcription spacing in the editable view;
		// the reverse codec maps NBSP back to ordinary Legacy spaces.
		.replace(/ {2,}/g, (spaces) => '&nbsp;'.repeat(spaces.length))
		.replace(/\n/g, '<br' + breakAttributes + '>');

	switch ( mode ) {
		case 'bold': return '<b>' + escapedText + '</b>';
		case 'italic': return '<i>' + escapedText + '</i>';
		case 'underline': return '<u>' + escapedText + '</u>';
		case 'subscript': return '<sub>' + escapedText + '</sub>';
		case 'superscript': return '<sup>' + escapedText + '</sup>';
		case 'literal': return '<code data-yenda-richtext-mode="literal">' + escapedText + '</code>';
		case 'link': {
			let target = String(ref == null ? '' : ref);
			let href = target.match(/^petal:\/\//i) ? target : 'PeTAL://' + target;
			return '<a href="' + escapeHTMLAttribute(href) + '" data-yenda-richtext-mode="link" data-yenda-link-target="' + escapeHTMLAttribute(target) + '">' + escapedText + '</a>';
		}
		default: return escapedText;
	}
}

/**
 * Parses the persisted HyperImage rich-text model used by HIRichText.
 */
export function parseLegacyRichTextModel(model) {
	let normalizedModel = normalizeNewlines(model);
	if ( normalizedModel.length === 0 ) return [];

	let tokens = normalizedModel.split(MODEL_DELIMITER);
	if ( tokens[0] === '' ) tokens.shift();
	let chunks = [];

	for ( let index=0; index+1 < tokens.length; index += 2 ) {
		let key = tokens[index];
		let text = unescapeModelText(tokens[index+1]);
		let mode = 'regular';
		let ref = '';

		if ( key === 'bold' || key === 'italic' || key === 'underline'
				|| key === 'subscript' || key === 'superscript' || key === 'literal' ) {
			mode = key;
		} else if ( key.startsWith('link') ) {
			mode = 'link';
			let separator = key.indexOf(':');
			if ( separator >= 0 ) ref = key.substring(separator+1);
		}

		chunks.push({mode, text, ref});
	}

	return chunks;
}

/**
 * Serializes semantic chunks using the same delimiter escaping as HIRichTextChunk.
 */
export function serializeLegacyRichTextChunks(chunks) {
	if ( !Array.isArray(chunks) ) return '';
	let model = '';

	for ( let chunk of chunks ) {
		if ( !chunk ) continue;
		let mode = normalizeMode(chunk.mode);
		let key = mode === 'link' ? 'link:' + String(chunk.ref == null ? '' : chunk.ref) : mode;
		model += MODEL_DELIMITER + key + MODEL_DELIMITER + escapeModelText(normalizeNewlines(chunk.text));
	}

	return model;
}

/**
 * Produces safe, editable HTML without changing the persisted legacy model.
 */
export function legacyRichTextModelToEditorHTML(model) {
	let chunks = parseLegacyRichTextModel(model);
	if ( chunks.length === 0 ) return '<p><br></p>';
	let content = chunks.map((chunk) => renderChunkText(chunk.text, chunk.mode, chunk.ref)).join('');
	return '<p>' + (content.length > 0 ? content : '<br>') + '</p>';
}

/**
 * Converts an editor DOM subtree back to the persisted legacy model.
 *
 * The traversal intentionally flattens nested HTML styles to the closest
 * legacy style because the Java model supports exactly one style per chunk.
 * Link identity takes precedence so nested presentation never drops a target.
 */
export function editorDOMToLegacyRichTextModel(root) {
	let chunks = [];
	let textLength = 0;

	function append(text, mode='regular', ref='') {
		let value = normalizeNewlines(text).replace(/\u00a0/g, ' ');
		if ( value.length === 0 ) return;
		let normalizedMode = normalizeMode(mode);
		let normalizedRef = normalizedMode === 'link' ? String(ref == null ? '' : ref) : '';
		let previous = chunks[chunks.length-1];
		if ( previous && previous.mode === normalizedMode && previous.ref === normalizedRef ) previous.text += value;
		else chunks.push({mode: normalizedMode, text: value, ref: normalizedRef});
		textLength += value.length;
	}

	function endsWithNewline() {
		let previous = chunks[chunks.length-1];
		return !!previous && previous.text.endsWith('\n');
	}

	function appendBlockBreak(context) {
		let previous = chunks[chunks.length-1];
		if ( previous ) append('\n', previous.mode, previous.ref);
		else append('\n', context.mode, context.ref);
	}

	function visit(node, context={mode: 'regular', ref: ''}) {
		if ( !node ) return;
		if ( node.nodeType === 3 ) {
			let value = node.nodeValue || node.textContent || '';
			let parent = node.parentNode;
			if ( getAttribute(parent, 'data-yenda-richtext-placeholder') === 'true' ) value = value.replace(/[\u200b\ufeff]/g, '');
			append(value, context.mode, context.ref);
			return;
		}
		if ( node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11 ) return;

		let tag = getNodeTag(node);
		if ( IGNORED_TAGS.has(tag) ) return;
		let elementContext = node.nodeType === 1 ? getElementMode(node, context.mode, context.ref) : context;
		if ( tag === 'br' ) {
			append('\n', elementContext.mode, elementContext.ref);
			return;
		}

		let isBlock = BLOCK_TAGS.has(tag);
		if ( isBlock && textLength > 0 && !endsWithNewline() ) appendBlockBreak(elementContext);
		let lengthBeforeChildren = textLength;
		for ( let child of Array.from(node.childNodes || []) ) visit(child, elementContext);
		if ( isBlock && textLength === lengthBeforeChildren ) appendBlockBreak(elementContext);
	}

	visit(root);
	return serializeLegacyRichTextChunks(chunks);
}

/**
 * Browser convenience wrapper used by the Summernote control.
 */
export function editorHTMLToLegacyRichTextModel(html, documentRef=globalThis.document) {
	if ( !documentRef || typeof documentRef.createElement !== 'function' ) {
		throw new Error('A browser document is required to parse editor HTML.');
	}
	let template = documentRef.createElement('template');
	template.innerHTML = String(html == null ? '' : html);
	let root = template.content || template;
	return editorDOMToLegacyRichTextModel(root);
}

/**
 * Reduces clipboard HTML to the exact legacy rich-text vocabulary before it
 * enters the editor. Unsupported markup and styling cannot leak into stored
 * metadata, while paragraph/newline boundaries and supported modes survive.
 */
export function legacyRichTextClipboardToEditorHTML(clipboardData, documentRef=globalThis.document) {
	if ( !clipboardData || typeof clipboardData.getData !== 'function' ) return '';
	let html = '';
	let plainText = '';
	try { html = String(clipboardData.getData('text/html') || ''); } catch (error) {}
	try { plainText = String(clipboardData.getData('text/plain') || clipboardData.getData('text') || ''); } catch (error) {}

	let model = '';
	if ( html.trim().length > 0 ) {
		try { model = editorHTMLToLegacyRichTextModel(html, documentRef); } catch (error) {}
	}
	if ( model.length === 0 && plainText.length > 0 ) {
		model = serializeLegacyRichTextChunks([{mode: 'regular', text: plainText, ref: ''}]);
	}
	return model.length > 0 ? legacyRichTextModelToEditorHTML(model) : '';
}

export const LEGACY_RICH_TEXT_MODES = Object.freeze(Array.from(MODES));
