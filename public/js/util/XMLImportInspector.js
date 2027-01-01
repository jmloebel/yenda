import {t} from './Localization.js';

export const XML_IMPORT_FORMATS = Object.freeze({
	PETAL_2_0_XML: 'PETAL_2_0_XML',
	PETAL_3_0_XML: 'PETAL_3_0_XML',
	VRA_4_XML: 'VRA_4_XML',
	VRA_4_HDLBG_XML: 'VRA_4_HDLBG_XML',
	TAMBOTI: 'TAMBOTI',
	UNRECOGNISED: 'UNRECOGNISED'
});

export const XML_IMPORT_EXPECTED_FORMATS = Object.freeze({
	PETAL: 'PETAL'
});

const PETAL_2_0_XMLNS = 'http://www.hyperimage.eu/PeTAL/2.0';
const PETAL_3_0_XMLNS = 'http://hyperimage.ws/PeTAL/3.0';
const VRA_4_XMLNS = 'http://www.vraweb.org/vracore4.htm';

const FORMAT_LABEL_KEYS = Object.freeze({
	[XML_IMPORT_FORMATS.PETAL_2_0_XML]: 'export.import.format.petal2',
	[XML_IMPORT_FORMATS.PETAL_3_0_XML]: 'export.import.format.petal3',
	[XML_IMPORT_FORMATS.VRA_4_XML]: 'export.import.format.vra4',
	[XML_IMPORT_FORMATS.VRA_4_HDLBG_XML]: 'export.import.format.vra4Extended',
	[XML_IMPORT_FORMATS.TAMBOTI]: 'export.import.format.tamboti',
	[XML_IMPORT_FORMATS.UNRECOGNISED]: 'export.import.format.unknown'
});

const EXPECTED_FORMAT_LABEL_KEYS = Object.freeze({
	[XML_IMPORT_EXPECTED_FORMATS.PETAL]: 'export.import.format.petal3'
});

export function getXMLImportFormatLabel(format) {
	return t(FORMAT_LABEL_KEYS[format] || FORMAT_LABEL_KEYS[XML_IMPORT_FORMATS.UNRECOGNISED]);
}

export function getXMLImportExpectedFormatLabel(expectedFormat) {
	return t(EXPECTED_FORMAT_LABEL_KEYS[expectedFormat] || EXPECTED_FORMAT_LABEL_KEYS[XML_IMPORT_EXPECTED_FORMATS.PETAL]);
}

export function matchesExpectedImportFormat(detectedFormat, expectedFormat) {
	return expectedFormat === XML_IMPORT_EXPECTED_FORMATS.PETAL
		&& detectedFormat === XML_IMPORT_FORMATS.PETAL_3_0_XML;
}

export function inspectXMLImportFile({xmlText = '', expectedFormat = XML_IMPORT_EXPECTED_FORMATS.PETAL, companionFiles = []} = {}) {
	if ( typeof xmlText !== 'string' || xmlText.trim().length === 0 ) {
		return _createInvalidInspection('emptyXML', expectedFormat);
	}

	let parser = new DOMParser();
	let xmlDocument = parser.parseFromString(xmlText, 'application/xml');
	let parserError = _getParserError(xmlDocument);
	if ( parserError ) return _createInvalidInspection('syntax', expectedFormat, {detail: parserError});

	let rootElement = xmlDocument.documentElement;
	if ( !(rootElement instanceof Element) ) {
		return _createInvalidInspection('missingRoot', expectedFormat);
	}

	let detectedFormat = _detectImportFormat(rootElement);
	let localAssetReferences = _collectAssetReferences(xmlDocument, false);
	let remoteAssetReferences = _collectAssetReferences(xmlDocument, true);
	let companionIndex = _buildCompanionAssetIndex(companionFiles);
	let missingLocalAssets = localAssetReferences.filter((reference) => !_companionAssetExists(reference, companionIndex));
	let summaryCounts = _collectSummaryCounts(xmlDocument, detectedFormat);
	let languageIDs = _collectLanguages(xmlDocument);
	let expectedFormatMatches = matchesExpectedImportFormat(detectedFormat, expectedFormat);
	let warnings = [];
	let blockingIssues = [];
	let warningDetails = [];
	let blockingIssueDetails = [];

	if ( detectedFormat === XML_IMPORT_FORMATS.PETAL_2_0_XML ) _pushDiagnostic(blockingIssues, blockingIssueDetails, 'petal2Unsupported');
	else if ( detectedFormat === XML_IMPORT_FORMATS.VRA_4_XML || detectedFormat === XML_IMPORT_FORMATS.VRA_4_HDLBG_XML || detectedFormat === XML_IMPORT_FORMATS.TAMBOTI ) _pushDiagnostic(blockingIssues, blockingIssueDetails, 'petal3Only');
	else if ( detectedFormat === XML_IMPORT_FORMATS.UNRECOGNISED ) _pushDiagnostic(blockingIssues, blockingIssueDetails, 'unrecognized');
	else if ( !expectedFormatMatches ) _pushDiagnostic(blockingIssues, blockingIssueDetails, 'mismatched', {format: getXMLImportExpectedFormatLabel(expectedFormat)});

	if ( localAssetReferences.length > 0 && missingLocalAssets.length > 0 ) {
		_pushDiagnostic(warnings, warningDetails, 'missingAssets', {count: missingLocalAssets.length});
	}

	if ( remoteAssetReferences.length > 0 ) {
		_pushDiagnostic(warnings, warningDetails, 'remoteAssets', {count: remoteAssetReferences.length});
	}

	return {
		isValid: true,
		detectedFormat: detectedFormat,
		detectedFormatLabel: getXMLImportFormatLabel(detectedFormat),
		expectedFormat: expectedFormat,
		expectedFormatLabel: getXMLImportExpectedFormatLabel(expectedFormat),
		expectedFormatMatches: expectedFormatMatches,
		rootName: _getNodeName(rootElement),
		effectiveRootName: _getEffectiveRootName(rootElement),
		namespaceURI: rootElement.namespaceURI || rootElement.getAttribute('xmlns') || '',
		startRef: typeof rootElement.getAttribute === 'function' ? (rootElement.getAttribute('startRef') || '') : '',
		summaryCounts: summaryCounts,
		languageIDs: languageIDs,
		localAssetReferences: localAssetReferences,
		remoteAssetReferences: remoteAssetReferences,
		missingLocalAssets: missingLocalAssets,
		providedCompanionFiles: _normalizeCompanionFileEntries(companionFiles),
		warnings: warnings,
		warningDetails: warningDetails,
		blockingIssues: blockingIssues,
		blockingIssueDetails: blockingIssueDetails
	};
}

function _createInvalidInspection(code, expectedFormat, parameters = {}) {
	let detail = {code: code, parameters: parameters};
	return {
		isValid: false,
		detectedFormat: XML_IMPORT_FORMATS.UNRECOGNISED,
		detectedFormatLabel: getXMLImportFormatLabel(XML_IMPORT_FORMATS.UNRECOGNISED),
		expectedFormat: expectedFormat,
		expectedFormatLabel: getXMLImportExpectedFormatLabel(expectedFormat),
		expectedFormatMatches: false,
		rootName: '',
		effectiveRootName: '',
		namespaceURI: '',
		startRef: '',
		summaryCounts: [],
		languageIDs: [],
		localAssetReferences: [],
		remoteAssetReferences: [],
		missingLocalAssets: [],
		providedCompanionFiles: [],
		warnings: [],
		warningDetails: [],
		blockingIssues: [t('export.import.issue.' + code, parameters)],
		blockingIssueDetails: [detail]
	};
}

function _pushDiagnostic(messages, details, code, parameters = {}) {
	messages.push(t('export.import.issue.' + code, parameters));
	details.push({code: code, parameters: parameters});
}

function _getParserError(xmlDocument) {
	if ( !xmlDocument ) return t('export.import.issue.readFailed');
	let parserErrors = xmlDocument.getElementsByTagName('parsererror');
	if ( parserErrors && parserErrors.length > 0 ) return _normalizeWhitespace(parserErrors[0].textContent || t('export.import.issue.syntax'));

	let allElements = xmlDocument.getElementsByTagName('*');
	for ( let element of Array.from(allElements) ) {
		if ( _getNodeName(element) === 'parsererror' ) return _normalizeWhitespace(element.textContent || t('export.import.issue.syntax'));
	}

	return '';
}

function _detectImportFormat(rootElement) {
	let namespaceURI = rootElement.namespaceURI || rootElement.getAttribute('xmlns') || '';
	let rootName = _getNodeName(rootElement);

	if ( namespaceURI === PETAL_3_0_XMLNS ) return XML_IMPORT_FORMATS.PETAL_3_0_XML;
	if ( namespaceURI === PETAL_2_0_XMLNS ) return XML_IMPORT_FORMATS.PETAL_2_0_XML;
	if ( namespaceURI === VRA_4_XMLNS ) return XML_IMPORT_FORMATS.VRA_4_HDLBG_XML;
	if ( rootName === 'my-list-export' ) return XML_IMPORT_FORMATS.TAMBOTI;
	if ( rootName === 'vra' ) return XML_IMPORT_FORMATS.VRA_4_HDLBG_XML;

	return XML_IMPORT_FORMATS.UNRECOGNISED;
}

function _collectSummaryCounts(xmlDocument, detectedFormat) {
	if ( detectedFormat === XML_IMPORT_FORMATS.PETAL_2_0_XML || detectedFormat === XML_IMPORT_FORMATS.PETAL_3_0_XML ) {
		let groups = _getElementsByName(xmlDocument, 'group');
		let regularGroups = groups.filter((group) => {
			let type = (group.getAttribute('type') || '').toLowerCase();
			return type !== 'tag' && type !== 'import' && type !== 'trash';
		});
		let tags = groups.filter((group) => (group.getAttribute('type') || '').toLowerCase() === 'tag');
		return [
			_createCountEntry('languages', 'Sprachen', _getElementsByName(xmlDocument, 'language').length),
			_createCountEntry('templates', 'Templates', _getElementsByName(xmlDocument, 'template').length),
			_createCountEntry('groups', 'Gruppen', regularGroups.length),
			_createCountEntry('tags', 'Tags', tags.length),
			_createCountEntry('members', 'Gruppenmitglieder', _getElementsByName(xmlDocument, 'member').length),
			_createCountEntry('texts', 'Texte', _getElementsByName(xmlDocument, 'text').length),
			_createCountEntry('objects', 'Objekte', _getElementsByName(xmlDocument, 'object').length),
			_createCountEntry('views', 'Ansichten', _getElementsByName(xmlDocument, 'view').length),
			_createCountEntry('inscriptions', 'Inschriften', _getElementsByName(xmlDocument, 'inscription').length),
			_createCountEntry('layers', 'Layer', _getElementsByName(xmlDocument, 'layer').length),
			_createCountEntry('urls', 'URLs', _getElementsByName(xmlDocument, 'url').length),
			_createCountEntry('lightTables', 'Lichttische', _getElementsByName(xmlDocument, 'lita').length)
		].filter((entry) => entry.value > 0);
	}

	let tambotiRoot = detectedFormat === XML_IMPORT_FORMATS.TAMBOTI ? _getFirstElementChild(xmlDocument.documentElement) : xmlDocument.documentElement;
	let summaryRoot = tambotiRoot instanceof Element ? tambotiRoot : xmlDocument.documentElement;
	let summaryDocument = summaryRoot instanceof Element ? summaryRoot.ownerDocument : xmlDocument;
	let entries = [
		_createCountEntry('records', 'Datensaetze', _getElementsByName(summaryDocument, 'record').length),
		_createCountEntry('works', 'Works', _getElementsByName(summaryDocument, 'work').length),
		_createCountEntry('images', 'Images', _getElementsByName(summaryDocument, 'image').length),
		_createCountEntry('relations', 'Relationen', _getElementsByName(summaryDocument, 'relation').length),
		_createCountEntry('agents', 'Agents', _getElementsByName(summaryDocument, 'agent').length),
		_createCountEntry('locations', 'Locations', _getElementsByName(summaryDocument, 'location').length)
	].filter((entry) => entry.value > 0);

	if ( entries.length === 0 ) {
		entries.push(_createCountEntry('elements', 'Elemente unter dem Wurzelknoten', _getDirectElementChildren(summaryRoot).length));
	}

	return entries;
}

function _collectLanguages(xmlDocument) {
	let languages = [];
	for ( let languageNode of _getElementsByName(xmlDocument, 'language') ) {
		let languageID = _normalizeWhitespace(languageNode.textContent || '');
		if ( languageID.length > 0 && languages.indexOf(languageID) < 0 ) languages.push(languageID);
	}
	return languages;
}

function _collectAssetReferences(xmlDocument, remoteOnly) {
	let references = [];
	let seenKeys = new Set();
	for ( let element of _getElementsByName(xmlDocument, 'img') ) {
		let source = _normalizeAssetPath(element.getAttribute('src') || '');
		if ( source.length === 0 ) continue;
		let isRemote = /^https?:\/\//i.test(source);
		if ( !!remoteOnly !== isRemote ) continue;

		let reference = {
			path: source,
			baseName: _getAssetBaseName(source),
			lookupKeys: _buildAssetLookupKeys(source)
		};

		if ( seenKeys.has(reference.path) ) continue;
		seenKeys.add(reference.path);
		references.push(reference);
	}

	return references;
}

function _buildCompanionAssetIndex(companionFiles) {
	let index = new Set();
	for ( let fileEntry of _normalizeCompanionFileEntries(companionFiles) ) {
		for ( let key of fileEntry.lookupKeys ) index.add(key);
	}
	return index;
}

function _normalizeCompanionFileEntries(companionFiles) {
	if ( !Array.isArray(companionFiles) ) return [];
	return companionFiles
		.filter((file) => file && typeof file.name === 'string' && file.name.length > 0)
		.map((file) => {
			let relativePath = typeof file.webkitRelativePath === 'string' && file.webkitRelativePath.length > 0 ? file.webkitRelativePath : file.name;
			return {
				name: file.name,
				relativePath: relativePath,
				path: relativePath,
				lookupKeys: _buildAssetLookupKeys(relativePath)
			};
		});
}

function _companionAssetExists(reference, companionIndex) {
	for ( let key of reference.lookupKeys ) {
		if ( companionIndex.has(key) ) return true;
	}
	return false;
}

function _buildAssetLookupKeys(path) {
	let normalizedPath = _normalizeAssetPath(path);
	let baseName = _getAssetBaseName(normalizedPath);
	let keys = [normalizedPath.toLowerCase()];
	if ( baseName.length > 0 && keys.indexOf(baseName.toLowerCase()) < 0 ) keys.push(baseName.toLowerCase());
	return keys.filter((key) => key.length > 0);
}

function _getElementsByName(xmlDocument, nodeName) {
	let matches = [];
	if ( !xmlDocument || typeof nodeName !== 'string' ) return matches;
	for ( let element of Array.from(xmlDocument.getElementsByTagName('*')) ) {
		if ( _getNodeName(element) === nodeName.toLowerCase() ) matches.push(element);
	}
	return matches;
}

function _getNodeName(node) {
	if ( !node ) return '';
	let rawName = node.localName || node.nodeName || '';
	if ( rawName.indexOf(':') >= 0 ) rawName = rawName.split(':').pop();
	return rawName.toLowerCase();
}

function _getEffectiveRootName(rootElement) {
	if ( _getNodeName(rootElement) !== 'my-list-export' ) return _getNodeName(rootElement);
	let child = _getFirstElementChild(rootElement);
	return child instanceof Element ? _getNodeName(child) : 'my-list-export';
}

function _getFirstElementChild(element) {
	if ( !(element instanceof Element) ) return null;
	for ( let child of Array.from(element.childNodes || []) ) {
		if ( child instanceof Element ) return child;
	}
	return null;
}

function _getDirectElementChildren(element) {
	if ( !(element instanceof Element) ) return [];
	return Array.from(element.childNodes || []).filter((child) => child instanceof Element);
}

function _createCountEntry(key, label, value) {
	return {key, label: t('export.import.count.' + key), value: Number.isFinite(value) ? value : 0};
}

function _normalizeWhitespace(value) {
	return String(value || '').replace(/\s+/g, ' ').trim();
}

function _normalizeAssetPath(path) {
	return String(path || '').replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

function _getAssetBaseName(path) {
	let normalizedPath = _normalizeAssetPath(path);
	if ( normalizedPath.length === 0 ) return '';
	let segments = normalizedPath.split('/');
	return segments[segments.length - 1] || '';
}
