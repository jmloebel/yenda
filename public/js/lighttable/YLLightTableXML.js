const XML_LANG_NAMESPACE = 'http://www.w3.org/XML/1998/namespace';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
const FRAME_MIN_SIZE = 32;
const DEFAULT_THUMB_MAX_SIZE = 160;
const DEFAULT_FRAME_OFFSET = 24;
const DEFAULT_FRAME_CONTENT_Y = 24;
const LEGACY_FRAME_Y_OFFSET = 64;
const DEFAULT_ANNOTATION_FRAME = Object.freeze({
	x: 14,
	y: 24,
	width: 200,
	height: 200
});

function _safeString(value) {
	if ( value == null ) return '';
	return String(value);
}

function _parseNumber(value, fallback = 0) {
	let parsed = Number.parseFloat(value);
	return Number.isFinite(parsed) ? parsed : fallback;
}

function _roundNumber(value, fallback = 0) {
	return Math.round(_parseNumber(value, fallback));
}

function _clamp(value, min, max) {
	return Math.min(max, Math.max(min, value));
}

function _parseLegacyFrameY(value, fallback = DEFAULT_FRAME_CONTENT_Y) {
	let parsed = _roundNumber(value, fallback + LEGACY_FRAME_Y_OFFSET);
	return Math.max(0, parsed - LEGACY_FRAME_Y_OFFSET);
}

function _serializeLegacyFrameY(value, fallback = DEFAULT_FRAME_CONTENT_Y) {
	return Math.max(0, _roundNumber(value, fallback)) + LEGACY_FRAME_Y_OFFSET;
}

function _parseTimestampValue(timestamp) {
	if ( timestamp instanceof Date ) {
		let dateTimestamp = timestamp.getTime();
		return Number.isFinite(dateTimestamp) && dateTimestamp > 0 ? dateTimestamp : Number.NaN;
	}
	let raw = _safeString(timestamp).trim();
	if ( raw.length === 0 ) return Number.NaN;
	if ( /^\d+$/.test(raw) ) {
		let numericTimestamp = Number(raw);
		return Number.isFinite(numericTimestamp) && numericTimestamp > 0 ? numericTimestamp : Number.NaN;
	}
	let parsedTimestamp = Date.parse(raw);
	return Number.isFinite(parsedTimestamp) && parsedTimestamp > 0 ? parsedTimestamp : Number.NaN;
}

export function formatLightTableTimestamp(timestamp) {
	let normalizedTimestamp = _parseTimestampValue(timestamp);
	if ( !Number.isFinite(normalizedTimestamp) || normalizedTimestamp <= 0 ) return '';
	return new Date(normalizedTimestamp).toISOString();
}

function _escapeXML(value) {
	return _safeString(value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function _serializeFragment(element) {
	return (new XMLSerializer()).serializeToString(element);
}

function _indentFragment(fragment, indent = '  ') {
	return _safeString(fragment).trim().split('\n').map((line) => indent + line).join('\n');
}

function _getElementLocalName(node) {
	let name = _safeString(node && (node.localName || node.nodeName)).trim().toLowerCase();
	let colonIndex = name.indexOf(':');
	return colonIndex >= 0 ? name.substring(colonIndex + 1) : name;
}

function _matchesLocalName(node, localName) {
	return _getElementLocalName(node) === _safeString(localName).trim().toLowerCase();
}

function _findFirstDescendantElementByLocalName(root, localName) {
	let target = _safeString(localName).trim().toLowerCase();
	if ( target.length === 0 ) return null;
	if ( root instanceof Document ) return _findFirstDescendantElementByLocalName(root.documentElement, target);
	if ( !(root instanceof Element) ) return null;
	if ( _matchesLocalName(root, target) ) return root;
		for ( let child of _getDirectChildElements(root) ) {
		let match = _findFirstDescendantElementByLocalName(child, target);
		if ( match instanceof Element ) return match;
	}
	return null;
}

function _getAttributeValue(element, attributeNames = []) {
	if ( !(element instanceof Element) ) return '';
	let names = Array.isArray(attributeNames) ? attributeNames : [attributeNames];
	for ( let name of names ) {
		let normalizedName = _safeString(name).trim();
		if ( normalizedName.length === 0 ) continue;
		let value = '';
		if ( normalizedName === 'xlink:href' ) value = _safeString(element.getAttributeNS(XLINK_NAMESPACE, 'href') || element.getAttribute('xlink:href'));
		else value = _safeString(element.getAttribute(normalizedName));
		if ( value.length > 0 ) return value;
	}
	return '';
}

function _parseBoolean(value, fallback = false) {
	let normalized = _safeString(value).trim().toLowerCase();
	if ( ['true', '1', 'yes', 'on'].includes(normalized) ) return true;
	if ( ['false', '0', 'no', 'off'].includes(normalized) ) return false;
	return !!fallback;
}

function _getDirectChildElements(parent, localName = null) {
	if ( !(parent instanceof Element) ) return [];
	return Array.from(parent.childNodes || []).filter((node) => {
		if ( !node || node.nodeType !== 1 ) return false;
		if ( localName == null || localName === '*' ) return true;
		return _matchesLocalName(node, localName);
	});
}

function _getXMLLang(element) {
	if ( !(element instanceof Element) ) return '';
	return _safeString(
		element.getAttribute('xml:lang')
		|| element.getAttributeNS(XML_LANG_NAMESPACE, 'lang')
	).trim();
}

function _generateFrameID() {
	return 'yl-lighttable-frame-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 8);
}

export function normalizeLinkReference(reference) {
	let normalized = _safeString(reference).trim();
	if ( normalized.startsWith('#') ) normalized = normalized.substring(1);
	while ( normalized.endsWith('/') ) normalized = normalized.substring(0, normalized.length - 1);
	return normalized;
}

export function extractLightTableRootMetadata(xml = '') {
	let source = _safeString(xml).trim();
	if ( source.length === 0 ) return {id: '', timestamp: '', timestampValue: Number.NaN};
	let parsed = new DOMParser().parseFromString(source, 'application/xml');
	if ( parsed.getElementsByTagName('parsererror').length > 0 ) return {id: '', timestamp: '', timestampValue: Number.NaN};
	let root = _findFirstDescendantElementByLocalName(parsed, 'lita');
	if ( !(root instanceof Element) ) return {id: '', timestamp: '', timestampValue: Number.NaN};
	let id = _safeString(root.getAttribute('id')).trim();
	let timestampValue = _parseTimestampValue(root.getAttribute('timestamp'));
	return {
		id: id,
		timestamp: formatLightTableTimestamp(timestampValue),
		timestampValue: timestampValue
	};
}

function _getReferenceAttribute(element) {
	return normalizeLinkReference(_getAttributeValue(element, ['ref', 'href', 'xlink:href']));
}

function _isFrameElementName(name) {
	return ['frame', 'framecontent', 'frameimg', 'frameobj', 'frametext', 'frameurl', 'frameview', 'framelayer'].includes(_safeString(name).trim().toLowerCase());
}

function _getFrameContentElement(frameElement) {
	if ( !(frameElement instanceof Element) ) return null;
	let directChildren = _getDirectChildElements(frameElement);
	let directFrameContent = directChildren.find((child) => _matchesLocalName(child, 'frameContent'));
	if ( directFrameContent instanceof Element ) return directFrameContent;
	if ( _getReferenceAttribute(frameElement).length > 0 ) return frameElement;
	return directChildren.find((child) => _getReferenceAttribute(child).length > 0) || null;
}

function _parseFrameElement(frameElement, index) {
	if ( !(frameElement instanceof Element) ) return null;
	let elementName = _getElementLocalName(frameElement);
	let contentElement = (elementName === 'framecontent') ? frameElement : _getFrameContentElement(frameElement);
	if ( !(contentElement instanceof Element) ) return null;
	let reference = _getReferenceAttribute(contentElement) || _getReferenceAttribute(frameElement);
	if ( reference.length === 0 ) return null;
	let frameSource = (elementName === 'frame') ? frameElement : contentElement;
	let useFrameAttributesForImage = contentElement === frameElement && elementName !== 'framecontent';
	return _normalizeFrame({
		reference: reference,
		x: _getAttributeValue(frameSource, 'x'),
		y: _parseLegacyFrameY(_getAttributeValue(frameSource, 'y'), DEFAULT_FRAME_CONTENT_Y + (index * DEFAULT_FRAME_OFFSET)),
		width: _getAttributeValue(frameSource, 'width'),
		height: _getAttributeValue(frameSource, 'height'),
		imageX: useFrameAttributesForImage ? 0 : _getAttributeValue(contentElement, 'x'),
		imageY: useFrameAttributesForImage ? 0 : _getAttributeValue(contentElement, 'y'),
		imageWidth: useFrameAttributesForImage ? _getAttributeValue(frameSource, 'width') : _getAttributeValue(contentElement, 'width'),
		imageHeight: useFrameAttributesForImage ? _getAttributeValue(frameSource, 'height') : _getAttributeValue(contentElement, 'height')
	}, index);
}

function _normalizeFrame(frame, fallbackOffset = 0) {
	let normalized = Object.assign({}, frame || {});
	normalized.id = _safeString(normalized.id).trim() || _generateFrameID();
	normalized.reference = _safeString(normalized.reference).trim();
	normalized.label = _safeString(normalized.label).trim();
	normalized.x = Math.max(0, _roundNumber(normalized.x, DEFAULT_FRAME_OFFSET + (fallbackOffset * DEFAULT_FRAME_OFFSET)));
	normalized.y = Math.max(0, _roundNumber(normalized.y, DEFAULT_FRAME_CONTENT_Y + (fallbackOffset * DEFAULT_FRAME_OFFSET)));
	normalized.width = Math.max(FRAME_MIN_SIZE, _roundNumber(normalized.width, DEFAULT_THUMB_MAX_SIZE));
	normalized.height = Math.max(FRAME_MIN_SIZE, _roundNumber(normalized.height, DEFAULT_THUMB_MAX_SIZE));
	normalized.imageX = _roundNumber(normalized.imageX, 0);
	normalized.imageY = _roundNumber(normalized.imageY, 0);
	normalized.imageWidth = Math.max(FRAME_MIN_SIZE, _roundNumber(normalized.imageWidth, normalized.width));
	normalized.imageHeight = Math.max(FRAME_MIN_SIZE, _roundNumber(normalized.imageHeight, normalized.height));
	return normalized;
}

function _extractLayerRelativeBounds(polygons) {
	let minX = 1;
	let minY = 1;
	let maxX = 0;
	let maxY = 0;
	let pointCount = 0;

	for ( let polygonModel of _safeString(polygons).split('|') ) {
		if ( polygonModel.length === 0 ) continue;
		let chunks = polygonModel.split(';');
		chunks.shift();
		for ( let chunk of chunks ) {
			if ( chunk.length === 0 ) continue;
			let coords = chunk.split('#');
			if ( coords.length < 2 ) continue;
			let x = Number.parseFloat(coords[0]);
			let y = Number.parseFloat(coords[1]);
			if ( !Number.isFinite(x) || !Number.isFinite(y) ) continue;
			minX = Math.min(minX, x);
			minY = Math.min(minY, y);
			maxX = Math.max(maxX, x);
			maxY = Math.max(maxY, y);
			pointCount += 1;
		}
	}

	if ( pointCount === 0 ) return null;
	return {
		minX: _clamp(minX, 0, 1),
		minY: _clamp(minY, 0, 1),
		maxX: _clamp(maxX, 0, 1),
		maxY: _clamp(maxY, 0, 1)
	};
}

function _buildLanguageEntries(valueMap, languages = [], defaultLanguage = '', fallbackValue = '') {
	let languageIDs = [];
	for ( let language of languages || [] ) {
		let languageID = _safeString(language && (language.languageId || language.id || language)).trim();
		if ( languageID.length > 0 && languageIDs.indexOf(languageID) < 0 ) languageIDs.push(languageID);
	}
	for ( let key of Object.keys(valueMap || {}) ) {
		if ( key.length > 0 && languageIDs.indexOf(key) < 0 ) languageIDs.push(key);
	}
	let normalizedDefault = _safeString(defaultLanguage).trim();
	if ( normalizedDefault.length > 0 && languageIDs.indexOf(normalizedDefault) < 0 ) languageIDs.unshift(normalizedDefault);
	if ( languageIDs.length === 0 ) languageIDs.push(normalizedDefault || '');

	let entries = languageIDs.map((languageID) => ({
		language: languageID,
		value: _safeString((valueMap || {})[languageID])
	}));
	if ( entries.every((entry) => entry.value.trim().length === 0) ) entries[0].value = _safeString(fallbackValue);
	return entries;
}

function _serializeAnnotationNodeToHTML(node) {
	if ( !node ) return '';
	if ( node.nodeType === Node.TEXT_NODE ) return _escapeXML(node.textContent);
	if ( node.nodeType !== Node.ELEMENT_NODE ) return '';
	let tagName = _safeString(node.localName || node.nodeName).toLowerCase();
	if ( tagName === 'br' ) return '<br>';
	if ( tagName === 'link' || tagName === 'a' ) {
		let ref = normalizeLinkReference(node.getAttribute('ref') || node.getAttribute('href') || node.getAttribute('data-ref'));
		let content = Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToHTML(child)).join('');
		return '<a href="#' + _escapeXML(ref) + '" class="yl-lighttable-annotation-link" data-ref="' + _escapeXML(ref) + '">' + content + '</a>';
	}
	if ( ['b', 'strong', 'i', 'em', 'u', 'sup', 'sub', 'span'].includes(tagName) ) {
		let content = Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToHTML(child)).join('');
		return '<' + tagName + '>' + content + '</' + tagName + '>';
	}
	return Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToHTML(child)).join('');
}

function _parseAnnotationHTML(annotationElement) {
	let lines = _getDirectChildElements(annotationElement, 'line');
	if ( lines.length === 0 ) return Array.from(annotationElement.childNodes || []).map((child) => _serializeAnnotationNodeToHTML(child)).join('');
	return lines.map((line) => Array.from(line.childNodes || []).map((child) => _serializeAnnotationNodeToHTML(child)).join('')).join('<br>');
}

function _serializeAnnotationNodeToXML(node) {
	if ( !node ) return '';
	if ( node.nodeType === Node.TEXT_NODE ) return _escapeXML(node.textContent);
	if ( node.nodeType !== Node.ELEMENT_NODE ) return '';
	let tagName = _safeString(node.localName || node.nodeName).toLowerCase();
	if ( tagName === 'br' ) return '';
	if ( tagName === 'a' || tagName === 'link' ) {
		let ref = normalizeLinkReference(node.getAttribute('data-ref') || node.getAttribute('href') || node.getAttribute('ref'));
		let content = Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToXML(child)).join('');
		return '<link ref="' + _escapeXML(ref) + '">' + content + '</link>';
	}
	if ( ['b', 'strong', 'i', 'em', 'u', 'sup', 'sub', 'span'].includes(tagName) ) {
		let content = Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToXML(child)).join('');
		return '<' + tagName + '>' + content + '</' + tagName + '>';
	}
	return Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToXML(child)).join('');
}

function _serializeAnnotationHTMLToLines(html) {
	let container = document.createElement('div');
	container.innerHTML = _safeString(html);
	let lines = [];
	let buffer = [];
	let flushBuffer = (force = false) => {
		if ( buffer.length === 0 && !force ) return;
		let serialized = buffer.map((node) => _serializeAnnotationNodeToXML(node)).join('').trim();
		lines.push(serialized);
		buffer = [];
	};

	for ( let node of Array.from(container.childNodes || []) ) {
		if ( node.nodeType === Node.ELEMENT_NODE ) {
			let tagName = _safeString(node.localName || node.nodeName).toLowerCase();
			if ( tagName === 'div' || tagName === 'p' ) {
				flushBuffer();
				lines.push(Array.from(node.childNodes || []).map((child) => _serializeAnnotationNodeToXML(child)).join('').trim());
				continue;
			}
			if ( tagName === 'br' ) {
				flushBuffer(true);
				continue;
			}
		}
		buffer.push(node);
	}

	flushBuffer(lines.length === 0);
	if ( lines.length === 0 ) lines.push('');
	return lines;
}

export function createEmptyFrameAnnotation(defaultLanguage = '', fallbackText = '') {
	let annotationMap = {};
	let languageID = _safeString(defaultLanguage).trim();
	if ( languageID.length > 0 || _safeString(fallbackText).length > 0 ) annotationMap[languageID] = _safeString(fallbackText);
	return {
		visible: false,
		x: DEFAULT_ANNOTATION_FRAME.x,
		y: DEFAULT_ANNOTATION_FRAME.y,
		width: DEFAULT_ANNOTATION_FRAME.width,
		height: DEFAULT_ANNOTATION_FRAME.height,
		annotationMap: annotationMap,
		preservedExtraChildrenXML: []
	};
}

function _normalizeFrameAnnotation(frameAnnotation, defaultLanguage = '', fallbackText = '') {
	let source = frameAnnotation || createEmptyFrameAnnotation(defaultLanguage, fallbackText);
	let normalized = {
		visible: !!source.visible,
		x: Math.max(0, _roundNumber(source.x, DEFAULT_ANNOTATION_FRAME.x)),
		y: Math.max(0, _roundNumber(source.y, DEFAULT_ANNOTATION_FRAME.y)),
		width: Math.max(160, _roundNumber(source.width, DEFAULT_ANNOTATION_FRAME.width)),
		height: Math.max(90, _roundNumber(source.height, DEFAULT_ANNOTATION_FRAME.height)),
		annotationMap: Object.assign({}, source.annotationMap || {}),
		preservedExtraChildrenXML: Array.isArray(source.preservedExtraChildrenXML) ? source.preservedExtraChildrenXML.slice() : []
	};
	if ( Object.keys(normalized.annotationMap).length === 0 && _safeString(defaultLanguage).length > 0 ) normalized.annotationMap[_safeString(defaultLanguage).trim()] = _safeString(fallbackText);
	return normalized;
}

export function getFrameAnnotationHTML(annotationMap, language = '', fallbackLanguage = '', fallbackText = '') {
	let primaryLanguage = _safeString(language).trim();
	if ( primaryLanguage.length > 0 ) {
		let preferred = _safeString((annotationMap || {})[primaryLanguage]);
		if ( preferred.length > 0 ) return preferred;
	}
	let secondaryLanguage = _safeString(fallbackLanguage).trim();
	if ( secondaryLanguage.length > 0 ) {
		let secondary = _safeString((annotationMap || {})[secondaryLanguage]);
		if ( secondary.length > 0 ) return secondary;
	}
	for ( let value of Object.values(annotationMap || {}) ) {
		let normalized = _safeString(value);
		if ( normalized.length > 0 ) return normalized;
	}
	return _safeString(fallbackText);
}

export function updateFrameAnnotationMap(annotationMap, language, html) {
	let normalizedLanguage = _safeString(language).trim();
	let updated = Object.assign({}, annotationMap || {});
	updated[normalizedLanguage] = _safeString(html);
	return updated;
}

export function createEmptyLightTableState(defaultLanguage = '', fallbackTitle = '') {
	let titleMap = {};
	let languageID = _safeString(defaultLanguage).trim();
	if ( languageID.length > 0 || _safeString(fallbackTitle).length > 0 ) titleMap[languageID] = _safeString(fallbackTitle);
	return {
		rootID: '',
		rootTimestamp: '',
		titleMap: titleMap,
		frames: [],
		frameAnnotation: createEmptyFrameAnnotation(defaultLanguage, ''),
		preservedExtraChildrenXML: []
	};
}

export function cloneLightTableState(state, defaultLanguage = '', fallbackTitle = '') {
	let source = state || createEmptyLightTableState(defaultLanguage, fallbackTitle);
	return JSON.parse(JSON.stringify(source));
}

export function getLightTableTitle(titleMap, defaultLanguage = '', fallbackTitle = '') {
	let normalizedDefault = _safeString(defaultLanguage).trim();
	if ( normalizedDefault.length > 0 ) {
		let preferred = _safeString((titleMap || {})[normalizedDefault]);
		if ( preferred.trim().length > 0 ) return preferred;
	}
	for ( let value of Object.values(titleMap || {}) ) {
		let normalized = _safeString(value);
		if ( normalized.trim().length > 0 ) return normalized;
	}
	return _safeString(fallbackTitle);
}

export function updateLightTableTitleMap(titleMap, language, value) {
	let normalizedLanguage = _safeString(language).trim();
	let updated = Object.assign({}, titleMap || {});
	updated[normalizedLanguage] = _safeString(value);
	return updated;
}

export function parseLightTableXML(xml, {defaultLanguage = '', fallbackTitle = ''} = {}) {
	let source = _safeString(xml).trim();
	if ( source.length === 0 ) return createEmptyLightTableState(defaultLanguage, fallbackTitle);

	let parsed = new DOMParser().parseFromString(source, 'application/xml');
	if ( parsed.getElementsByTagName('parsererror').length > 0 ) return createEmptyLightTableState(defaultLanguage, fallbackTitle);

	let root = _findFirstDescendantElementByLocalName(parsed, 'lita');
	if ( !(root instanceof Element) ) return createEmptyLightTableState(defaultLanguage, fallbackTitle);
	let rootID = _safeString(root.getAttribute('id')).trim();
	let rootTimestamp = formatLightTableTimestamp(root.getAttribute('timestamp'));

	let directChildren = _getDirectChildElements(root);
	let titleMap = {};
	for ( let titleElement of directChildren.filter((element) => _matchesLocalName(element, 'title')) ) {
		let languageID = _getXMLLang(titleElement);
		titleMap[languageID] = _safeString(titleElement.textContent).trim();
	}
	if ( Object.keys(titleMap).length === 0 && (_safeString(defaultLanguage).length > 0 || _safeString(fallbackTitle).length > 0) ) titleMap[_safeString(defaultLanguage).trim()] = _safeString(fallbackTitle);

	let frames = [];
	let preservedExtraChildrenXML = [];
	let frameAnnotationElement = directChildren.find((element) => _matchesLocalName(element, 'frameAnn')) || null;
	let annotationFallbackElements = [];
	for ( let childElement of directChildren ) {
		let childName = _getElementLocalName(childElement);
		if ( childName === 'title' ) continue;
		if ( childElement === frameAnnotationElement ) continue;
		if ( childName === 'annotation' && !(frameAnnotationElement instanceof Element) ) {
			annotationFallbackElements.push(childElement);
			continue;
		}
		if ( _isFrameElementName(childName) ) {
			let frame = _parseFrameElement(childElement, frames.length);
			if ( frame ) frames.push(frame);
			else preservedExtraChildrenXML.push(_serializeFragment(childElement));
			continue;
		}
		preservedExtraChildrenXML.push(_serializeFragment(childElement));
	}

	let frameAnnotation = createEmptyFrameAnnotation(defaultLanguage, '');
	if ( frameAnnotationElement instanceof Element ) {
		let annotationElements = _getDirectChildElements(frameAnnotationElement, 'annotation');
		frameAnnotation.visible = _parseBoolean(frameAnnotationElement.getAttribute('visible'), annotationElements.length > 0);
		frameAnnotation.x = _roundNumber(_getAttributeValue(frameAnnotationElement, 'x'), DEFAULT_ANNOTATION_FRAME.x);
		frameAnnotation.y = _parseLegacyFrameY(_getAttributeValue(frameAnnotationElement, 'y'), DEFAULT_ANNOTATION_FRAME.y);
		frameAnnotation.width = Math.max(160, _roundNumber(_getAttributeValue(frameAnnotationElement, 'width'), DEFAULT_ANNOTATION_FRAME.width));
		frameAnnotation.height = Math.max(90, _roundNumber(_getAttributeValue(frameAnnotationElement, 'height'), DEFAULT_ANNOTATION_FRAME.height));
		frameAnnotation.annotationMap = {};
		for ( let annotationElement of annotationElements ) {
			let languageID = _getXMLLang(annotationElement);
			frameAnnotation.annotationMap[languageID] = _parseAnnotationHTML(annotationElement);
		}
		frameAnnotation.preservedExtraChildrenXML = _getDirectChildElements(frameAnnotationElement)
			.filter((element) => !_matchesLocalName(element, 'annotation'))
			.map((element) => _serializeFragment(element));
	} else if ( annotationFallbackElements.length > 0 ) {
		frameAnnotation.visible = true;
		frameAnnotation.annotationMap = {};
		for ( let annotationElement of annotationFallbackElements ) {
			let languageID = _getXMLLang(annotationElement);
			frameAnnotation.annotationMap[languageID] = _parseAnnotationHTML(annotationElement);
		}
	}

	return {
		rootID: rootID,
		rootTimestamp: rootTimestamp,
		titleMap: titleMap,
		frames: frames,
		frameAnnotation: _normalizeFrameAnnotation(frameAnnotation, defaultLanguage, ''),
		preservedExtraChildrenXML: preservedExtraChildrenXML
	};
}

export function serializeLightTableXML(state, {languages = [], defaultLanguage = '', fallbackTitle = '', rootID = '', timestamp = ''} = {}) {
	let normalizedState = cloneLightTableState(state, defaultLanguage, fallbackTitle);
	let lines = ['<lita id="' + _escapeXML(_safeString(rootID || normalizedState.rootID).trim()) + '" timestamp="' + _escapeXML(formatLightTableTimestamp(timestamp || normalizedState.rootTimestamp)) + '">'];
	let titleEntries = _buildLanguageEntries(normalizedState.titleMap, languages, defaultLanguage, fallbackTitle);
	for ( let entry of titleEntries ) lines.push('  <title xml:lang="' + _escapeXML(entry.language) + '">' + _escapeXML(entry.value) + '</title>');
	for ( let [index, frame] of (normalizedState.frames || []).entries() ) {
		let normalizedFrame = _normalizeFrame(frame, index);
		lines.push('  <frame order="' + (index + 1) + '" x="' + normalizedFrame.x + '" y="' + _serializeLegacyFrameY(normalizedFrame.y, DEFAULT_FRAME_CONTENT_Y + (index * DEFAULT_FRAME_OFFSET)) + '" width="' + normalizedFrame.width + '" height="' + normalizedFrame.height + '">');
		lines.push('    <frameContent ref="' + _escapeXML(normalizedFrame.reference) + '" x="' + normalizedFrame.imageX + '" y="' + normalizedFrame.imageY + '" width="' + normalizedFrame.imageWidth + '" height="' + normalizedFrame.imageHeight + '" />');
		lines.push('  </frame>');
	}
	let frameAnnotation = _normalizeFrameAnnotation(normalizedState.frameAnnotation, defaultLanguage, '');
	lines.push('  <frameAnn visible="' + (frameAnnotation.visible ? 'true' : 'false') + '" x="' + frameAnnotation.x + '" y="' + _serializeLegacyFrameY(frameAnnotation.y, DEFAULT_ANNOTATION_FRAME.y) + '" width="' + frameAnnotation.width + '" height="' + frameAnnotation.height + '">');
	let annotationEntries = _buildLanguageEntries(frameAnnotation.annotationMap, languages, defaultLanguage, '');
	for ( let entry of annotationEntries ) {
		lines.push('    <annotation xml:lang="' + _escapeXML(entry.language) + '">');
		for ( let line of _serializeAnnotationHTMLToLines(entry.value) ) lines.push('      <line>' + line + '</line>');
		lines.push('    </annotation>');
	}
	for ( let fragment of frameAnnotation.preservedExtraChildrenXML || [] ) {
		if ( _safeString(fragment).trim().length === 0 ) continue;
		lines.push(_indentFragment(fragment, '    '));
	}
	lines.push('  </frameAnn>');
	for ( let fragment of normalizedState.preservedExtraChildrenXML || [] ) {
		if ( _safeString(fragment).trim().length === 0 ) continue;
		lines.push(_indentFragment(fragment));
	}
	lines.push('</lita>');
	return lines.join('\n');
}

export function createFrameFromView(view, reference = null, offsetIndex = 0, maxDisplaySize = DEFAULT_THUMB_MAX_SIZE, label = '') {
	let baseWidth = Math.max(FRAME_MIN_SIZE, _roundNumber(view && view.width, DEFAULT_THUMB_MAX_SIZE));
	let baseHeight = Math.max(FRAME_MIN_SIZE, _roundNumber(view && view.height, DEFAULT_THUMB_MAX_SIZE));
	let scale = Math.min(1, maxDisplaySize / Math.max(baseWidth, baseHeight));
	let frameWidth = Math.max(FRAME_MIN_SIZE, Math.round(baseWidth * scale));
	let frameHeight = Math.max(FRAME_MIN_SIZE, Math.round(baseHeight * scale));
	return _normalizeFrame({
		reference: _safeString(reference).trim() || _safeString(view && (view.uuid || view.id)).trim(),
		label: label,
		x: DEFAULT_FRAME_OFFSET + (offsetIndex * DEFAULT_FRAME_OFFSET),
		y: DEFAULT_FRAME_CONTENT_Y + (offsetIndex * DEFAULT_FRAME_OFFSET),
		width: frameWidth,
		height: frameHeight,
		imageX: 0,
		imageY: 0,
		imageWidth: frameWidth,
		imageHeight: frameHeight
	}, offsetIndex);
}

export function createFrameFromLayer(layer, view, reference = null, offsetIndex = 0, label = '') {
	let bounds = _extractLayerRelativeBounds(layer && layer.polygons);
	if ( !bounds || !view ) return createFrameFromView(view, reference, offsetIndex, 128, label);

	let viewWidth = Math.max(FRAME_MIN_SIZE, _roundNumber(view.width, DEFAULT_THUMB_MAX_SIZE));
	let viewHeight = Math.max(FRAME_MIN_SIZE, _roundNumber(view.height, DEFAULT_THUMB_MAX_SIZE));
	let layerWidth = Math.max(1, (bounds.maxX - bounds.minX) * viewWidth);
	let layerHeight = Math.max(1, (bounds.maxY - bounds.minY) * viewHeight);
	let factor = 128.0 / Math.max(layerWidth, layerHeight);
	let displayWidth = Math.max(FRAME_MIN_SIZE, Math.ceil(viewWidth * factor));
	let displayHeight = Math.max(FRAME_MIN_SIZE, Math.ceil(viewHeight * factor));
	let frameWidth = Math.min(128, displayWidth);
	let frameHeight = Math.min(128, displayHeight);
	let imageX = Math.min(0, Math.round((frameWidth / 2.0) - (((bounds.minX + bounds.maxX) * displayWidth) / 2.0)));
	let imageY = Math.min(0, Math.round((frameHeight / 2.0) - (((bounds.minY + bounds.maxY) * displayHeight) / 2.0)));

	return _normalizeFrame({
		reference: _safeString(reference).trim() || _safeString(view && (view.uuid || view.id)).trim(),
		label: label,
		x: DEFAULT_FRAME_OFFSET + (offsetIndex * DEFAULT_FRAME_OFFSET),
		y: DEFAULT_FRAME_CONTENT_Y + (offsetIndex * DEFAULT_FRAME_OFFSET),
		width: frameWidth,
		height: frameHeight,
		imageX: imageX,
		imageY: imageY,
		imageWidth: displayWidth,
		imageHeight: displayHeight
	}, offsetIndex);
}

export function clampFrameImage(frame, asset = null) {
	let normalized = _normalizeFrame(frame);
	let assetWidth = Math.max(1, _roundNumber(asset && asset.width, normalized.imageWidth));
	let assetHeight = Math.max(1, _roundNumber(asset && asset.height, normalized.imageHeight));
	let aspectRatio = assetWidth / assetHeight;

	if ( normalized.imageWidth <= 0 ) normalized.imageWidth = Math.max(FRAME_MIN_SIZE, normalized.width);
	if ( normalized.imageHeight <= 0 ) normalized.imageHeight = Math.max(FRAME_MIN_SIZE, Math.round(normalized.imageWidth / aspectRatio));

	if ( normalized.imageWidth <= normalized.width ) normalized.imageX = Math.round((normalized.width - normalized.imageWidth) / 2);
	else normalized.imageX = _clamp(normalized.imageX, normalized.width - normalized.imageWidth, 0);

	if ( normalized.imageHeight <= normalized.height ) normalized.imageY = Math.round((normalized.height - normalized.imageHeight) / 2);
	else normalized.imageY = _clamp(normalized.imageY, normalized.height - normalized.imageHeight, 0);

	return normalized;
}

export function ensureFrameCoverage(frame, asset = null) {
	let normalized = _normalizeFrame(frame);
	let assetWidth = Math.max(1, _roundNumber(asset && asset.width, normalized.imageWidth));
	let assetHeight = Math.max(1, _roundNumber(asset && asset.height, normalized.imageHeight));
	let scale = normalized.imageWidth / assetWidth;
	if ( !Number.isFinite(scale) || scale <= 0 ) scale = normalized.imageHeight / assetHeight;
	if ( !Number.isFinite(scale) || scale <= 0 ) scale = 1;
	let minScale = Math.max(
		normalized.width / assetWidth,
		normalized.height / assetHeight,
		FRAME_MIN_SIZE / assetWidth,
		FRAME_MIN_SIZE / assetHeight
	);
	scale = Math.max(scale, minScale);
	scale = Math.min(scale, 3);
	normalized.imageWidth = Math.max(FRAME_MIN_SIZE, Math.round(assetWidth * scale));
	normalized.imageHeight = Math.max(FRAME_MIN_SIZE, Math.round(assetHeight * scale));
	return clampFrameImage(normalized, {width: assetWidth, height: assetHeight});
}

export function scaleFrameImage(frame, asset = null, factor = 1) {
	let normalized = _normalizeFrame(frame);
	let assetWidth = Math.max(1, _roundNumber(asset && asset.width, normalized.imageWidth));
	let assetHeight = Math.max(1, _roundNumber(asset && asset.height, normalized.imageHeight));
	let currentScale = normalized.imageWidth / assetWidth;
	if ( !Number.isFinite(currentScale) || currentScale <= 0 ) currentScale = 1;
	let minScale = Math.max(
		normalized.width / assetWidth,
		normalized.height / assetHeight,
		FRAME_MIN_SIZE / assetWidth,
		FRAME_MIN_SIZE / assetHeight
	);
	let nextScale = _clamp(currentScale * factor, minScale, 3);

	let centerRatioX = normalized.imageWidth > 0 ? ((normalized.width / 2) - normalized.imageX) / normalized.imageWidth : 0.5;
	let centerRatioY = normalized.imageHeight > 0 ? ((normalized.height / 2) - normalized.imageY) / normalized.imageHeight : 0.5;
	let nextWidth = Math.max(FRAME_MIN_SIZE, Math.round(assetWidth * nextScale));
	let nextHeight = Math.max(FRAME_MIN_SIZE, Math.round(assetHeight * nextScale));

	normalized.imageWidth = nextWidth;
	normalized.imageHeight = nextHeight;
	normalized.imageX = Math.round((normalized.width / 2) - (centerRatioX * nextWidth));
	normalized.imageY = Math.round((normalized.height / 2) - (centerRatioY * nextHeight));
	return clampFrameImage(normalized, {width: assetWidth, height: assetHeight});
}

export function fitFrameToImage(frame, asset = null) {
	let normalized = _normalizeFrame(frame);
	let assetWidth = Math.max(1, _roundNumber(asset && asset.width, normalized.imageWidth));
	let assetHeight = Math.max(1, _roundNumber(asset && asset.height, normalized.imageHeight));
	let scale = Math.max(normalized.width / assetWidth, normalized.height / assetHeight);
	normalized.imageWidth = Math.max(FRAME_MIN_SIZE, Math.round(assetWidth * scale));
	normalized.imageHeight = Math.max(FRAME_MIN_SIZE, Math.round(assetHeight * scale));
	normalized.width = normalized.imageWidth;
	normalized.height = normalized.imageHeight;
	normalized.imageX = 0;
	normalized.imageY = 0;
	return clampFrameImage(normalized, {width: assetWidth, height: assetHeight});
}

export function fitFrameToThumbnail(frame, asset = null, maxDisplaySize = DEFAULT_THUMB_MAX_SIZE) {
	let normalized = _normalizeFrame(frame);
	let assetWidth = Math.max(1, _roundNumber(asset && asset.width, normalized.imageWidth));
	let assetHeight = Math.max(1, _roundNumber(asset && asset.height, normalized.imageHeight));
	let scale = Math.min(1, maxDisplaySize / Math.max(assetWidth, assetHeight));
	normalized.imageWidth = Math.max(FRAME_MIN_SIZE, Math.round(assetWidth * scale));
	normalized.imageHeight = Math.max(FRAME_MIN_SIZE, Math.round(assetHeight * scale));
	normalized.width = normalized.imageWidth;
	normalized.height = normalized.imageHeight;
	normalized.imageX = 0;
	normalized.imageY = 0;
	return clampFrameImage(normalized, {width: assetWidth, height: assetHeight});
}