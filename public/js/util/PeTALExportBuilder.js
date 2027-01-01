import MetadataHelper from './MetadataHelper.js';
import {parseLegacyRichTextModel} from './LegacyRichTextCodec.js';
import {t} from './Localization.js';
import {createProjectOperationScope} from './ProjectOperationScope.js';

const PETAL_XMLNS = 'http://hyperimage.ws/PeTAL/3.0';
const XSI_XMLNS = 'http://www.w3.org/2001/XMLSchema-instance';
const SVG_XMLNS = 'http://www.w3.org/2000/svg';
const XLINK_XMLNS = 'http://www.w3.org/1999/xlink';
const XHTML_XMLNS = 'http://www.w3.org/1999/xhtml';
const RDF_XMLNS = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const XMLNS_XMLNS = 'http://www.w3.org/2000/xmlns/';
const XML_XMLNS = 'http://www.w3.org/XML/1998/namespace';
const DUBLIN_CORE_XMLNS = 'http://purl.org/dc/elements/1.1/';
const HIBASE_XMLNS = 'http://hyperimage.ws/PeTAL/HIBase/2.0';
const HIINTERNAL_XMLNS = 'http://hyperimage.ws/PeTAL/HIInternal/2.0';
const HICLASSIC_XMLNS = 'http://www.hyperimage.eu/PeTAL/HIClassic/1.0';
const PETAL_SCHEMA_LOCATION = 'http://hyperimage.ws/PeTAL/3.0 http://hyperimage.ws/dev/schema/PeTAL_schema_3.0.xsd';
const HIBASE_SCHEMA_LOCATION = 'http://hyperimage.ws/dev/schema/hibase_schema_v2.xsd';
const HIINTERNAL_SCHEMA_LOCATION = 'http://hyperimage.ws/dev/schema/hiinternal_schema_v2.xsd';

export async function buildPeTALProjectXMLExport({manager, project = null, onProgress = null} = {}) {
	if ( !manager ) throw new Error(t('export.petal.error.managerRequired'));

	let effectiveProject = project;
	if ( !effectiveProject && typeof manager.getProject === 'function' ) effectiveProject = manager.getProject();
	if ( !effectiveProject && manager._project ) effectiveProject = manager._project;
	if ( !effectiveProject || !Number.isFinite(effectiveProject.id) ) throw new Error(t('export.petal.error.projectRequired'));

	let scope = createProjectOperationScope(manager, effectiveProject);
	let context = _createExportContext(scope.manager, effectiveProject);

	await _reportProgress(onProgress, t('export.petal.progress.context'));
	_registerReference(context, effectiveProject.startObjectInfo);
	_populateStaticProjectSections(context);

	let exportState = await _loadProjectExportState(context, onProgress);

	await _reportProgress(onProgress, t('export.petal.progress.serializingXML'));
	let xml = _serializeDocument(context.document);
	scope.assertCurrent();
	return {
		xml: xml,
		blob: new Blob([xml], {type: 'application/xml;charset=utf-8'}),
		filename: 'project.xml',
		assets: {
			images: context.assets.images.slice()
		},
		stats: exportState.stats
	};
}

function _createExportContext(manager, project) {
	let projectURI = _buildProjectURI(manager, project);
	let document = window.document.implementation.createDocument(PETAL_XMLNS, 'petal', null);
	let root = document.documentElement;
	let namespaceMap = _collectTemplateNamespaceMap(project);

	let context = {
		manager: manager,
		project: project,
		projectURI: projectURI,
		document: document,
		root: root,
		namespaceMap: namespaceMap,
		referenceMap: new Map(),
		assets: {
			images: []
		},
		assetImageMap: new Map(),
		stats: {
			languages: 0,
			templates: 0,
			importGroup: 0,
			regularGroups: 0,
			tagGroups: 0,
			memberships: 0,
			texts: 0,
			objects: 0,
			views: 0,
			inscriptions: 0,
			layers: 0,
			lightTables: 0,
			urls: 0,
			imageAssets: 0
		}
	};

	_populateRootAttributes(context);
	return context;
}

function _populateRootAttributes(context) {
	let root = context.root;
	let project = context.project;
	let startRef = _getDisplayableID(project && project.startObjectInfo ? project.startObjectInfo : null);

	root.setAttributeNS(XMLNS_XMLNS, 'xmlns', PETAL_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:xsi', XSI_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:svg', SVG_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:xlink', XLINK_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:html', XHTML_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:rdf', RDF_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:dc', DUBLIN_CORE_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:HIBase', HIBASE_XMLNS);
	root.setAttributeNS(XMLNS_XMLNS, 'xmlns:HIInternal', HIINTERNAL_XMLNS);

	for ( let [prefix, namespaceURI] of context.namespaceMap.entries() ) {
		if ( typeof prefix !== 'string' || prefix.length === 0 ) continue;
		root.setAttributeNS(XMLNS_XMLNS, 'xmlns:' + prefix, namespaceURI);
	}

	root.setAttributeNS(XSI_XMLNS, 'xsi:schemaLocation', PETAL_SCHEMA_LOCATION);
	root.setAttribute('version', '3.0');
	root.setAttributeNS(XML_XMLNS, 'xml:base', context.projectURI + '/');
	root.setAttribute('id', 'P' + project.id);
	root.setAttribute('startRef', startRef || '');
}

function _populateStaticProjectSections(context) {
	_appendLanguageElements(context);
	_appendProjectMetadataElement(context);
	_appendProjectTemplateElements(context);
}

async function _loadProjectExportState(context, onProgress) {
	let manager = context.manager;
	let regularGroups = [];
	let importGroup = null;
	let tagGroups = [];

	await _reportProgress(onProgress, t('export.petal.progress.loadingGroups'));
	let loaded = await Promise.all([
		manager.getGroups(),
		manager.getImportGroup().catch(() => null),
		typeof manager.getTagGroups === 'function' ? manager.getTagGroups().catch(() => []) : Promise.resolve([])
	]);
	regularGroups = Array.isArray(loaded[0]) ? loaded[0] : [];
	importGroup = loaded[1];
	tagGroups = Array.isArray(loaded[2]) ? loaded[2] : [];

	context.stats.regularGroups = regularGroups.length;
	context.stats.importGroup = importGroup ? 1 : 0;
	context.stats.tagGroups = tagGroups.length;

	let groups = [];
	if ( importGroup ) groups.push(importGroup);
	for ( let group of regularGroups ) groups.push(group);
	for ( let group of tagGroups ) groups.push(group);
	groups = _deduplicateBases(groups);

	for ( let group of groups ) _registerReference(context, group);

	let groupedContents = [];
	let objectIDs = [];
	let objectIDSet = new Set();
	let textIDs = [];
	let textIDSet = new Set();
	let lightTableIDs = [];
	let lightTableIDSet = new Set();
	let urlIDs = [];
	let urlIDSet = new Set();

	for ( let index = 0; index < groups.length; index++ ) {
		let group = groups[index];
		await _reportProgress(onProgress, t('export.petal.progress.loadingGroupContents', {current: index + 1, total: groups.length}));
		let contents = [];
		try {
			contents = await manager.getGroupContents(group.id);
		} catch (error) {
			contents = [];
		}
		contents = _sortBySortOrder(contents, group.sortOrder, (content) => Number(content && content.baseID));

		for ( let content of contents ) {
			_registerReference(context, content);
			let typeCode = _getTypeCode(content);
			let baseID = _getNumericID(content, 'baseID');
			context.stats.memberships += 1;
			if ( !Number.isFinite(baseID) ) continue;
			if ( typeCode === 'O' ) _pushUniqueID(objectIDs, objectIDSet, baseID);
			else if ( typeCode === 'T' ) _pushUniqueID(textIDs, textIDSet, baseID);
			else if ( typeCode === 'X' ) _pushUniqueID(lightTableIDs, lightTableIDSet, baseID);
			else if ( typeCode === 'U' ) _pushUniqueID(urlIDs, urlIDSet, baseID);
		}

		groupedContents.push({group: group, contents: contents});
	}

	await _reportProgress(onProgress, t('export.petal.progress.loadingBaseObjects'));
	let loadedBases = await Promise.all([
		_loadBaseElements(manager, textIDs),
		_loadBaseElements(manager, objectIDs),
		_loadBaseElements(manager, lightTableIDs),
		_loadBaseElements(manager, urlIDs)
	]);

	let texts = _deduplicateBases(loadedBases[0]);
	let objects = _deduplicateBases(loadedBases[1]);
	let lightTables = _deduplicateBases(loadedBases[2]);
	let urls = _deduplicateBases(loadedBases[3]);

	for ( let text of texts ) _registerReference(context, text);
	for ( let object of objects ) _registerObjectNestedReferences(context, object);
	for ( let lightTable of lightTables ) _registerReference(context, lightTable);
	for ( let url of urls ) _registerReference(context, url);

	context.stats.texts = texts.length;
	context.stats.objects = objects.length;
	context.stats.lightTables = lightTables.length;
	context.stats.urls = urls.length;

	await _reportProgress(onProgress, t('export.petal.progress.serializingTexts'));
	for ( let text of texts ) context.root.appendChild(_buildTextElement(context, text));

	await _reportProgress(onProgress, t('export.petal.progress.serializingObjects'));
	for ( let object of objects ) context.root.appendChild(_buildObjectElement(context, object));

	await _reportProgress(onProgress, t('export.petal.progress.serializingLightTables'));
	for ( let lightTable of lightTables ) context.root.appendChild(_buildLightTableElement(context, lightTable));

	await _reportProgress(onProgress, t('export.petal.progress.serializingURLs'));
	for ( let url of urls ) context.root.appendChild(_buildURLElement(context, url));

	await _reportProgress(onProgress, t('export.petal.progress.finishingGroups'));
	for ( let groupRecord of groupedContents ) context.root.appendChild(_buildGroupElement(context, groupRecord.group, groupRecord.contents));

	return {stats: context.stats};
}

async function _loadBaseElements(manager, baseIDs) {
	if ( !Array.isArray(baseIDs) || baseIDs.length === 0 ) return [];
	let bases = await Promise.all(baseIDs.map((baseID) => manager.getBaseElement(baseID).catch(() => null)));
	return bases.filter((base) => base != null);
}

function _appendLanguageElements(context) {
	let project = context.project;
	let defaultLanguage = project && project.defLang ? project.defLang : null;
	let languages = Array.isArray(project && project.languages) ? project.languages : [];

	for ( let language of languages ) {
		let languageElement = _createPeTALElement(context, 'language');
		let isDefault = !!defaultLanguage && (
			(_getNumericID(language) > 0 && _getNumericID(language) === _getNumericID(defaultLanguage))
			|| (_safeString(language.languageId).length > 0 && _safeString(language.languageId) === _safeString(defaultLanguage.languageId))
		);
		if ( isDefault ) languageElement.setAttribute('default', 'true');
		languageElement.appendChild(context.document.createTextNode(_safeString(language.languageId)));
		context.root.appendChild(languageElement);
		context.stats.languages += 1;
	}
}

function _appendProjectMetadataElement(context) {
	let projectMetadataElement = _createPeTALElement(context, 'projectMetadata');
	let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
	let metadataRecords = Array.isArray(context.project && context.project.metadata) ? context.project.metadata : [];

	projectMetadataElement.appendChild(rdfElement);
	for ( let metadata of metadataRecords ) {
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		_setXMLLang(description, _safeString(metadata && metadata.lang));
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', context.projectURI);
		rdfElement.appendChild(description);

		let titleElement = _createNamespacedElement(context.document, DUBLIN_CORE_XMLNS, 'dc:title');
		_setXMLLang(titleElement, _safeString(metadata && metadata.lang));
		titleElement.appendChild(context.document.createTextNode(_safeString(metadata && metadata.title)));
		description.appendChild(titleElement);
	}

	context.root.appendChild(projectMetadataElement);
}

function _appendProjectTemplateElements(context) {
	let templates = Array.isArray(context.project && context.project.templates) ? context.project.templates : [];
	for ( let template of templates ) {
		if ( _safeString(template && template.namespacePrefix) === 'HIBase' ) continue;

		let templateElement = _createPeTALElement(context, 'template');
		let prefix = _safeString(template && template.namespacePrefix);
		let templateID = Number.isFinite(template && template.id) ? template.id : 0;
		let schema = _resolveTemplateSchemaURI(template);
		let schemaLocation = _resolveTemplateSchemaLocation(template);

		templateElement.setAttribute('id', 'T_' + templateID + '_' + prefix);
		templateElement.setAttribute('nsPrefix', prefix);
		templateElement.setAttribute('schema', schema);
		if ( schemaLocation.length > 0 ) templateElement.setAttribute('schemaLocation', schemaLocation);

		let entries = Array.isArray(template && template.entries) ? template.entries : [];
		for ( let entry of entries ) {
			let keyElement = _createPeTALElement(context, 'key');
			keyElement.setAttribute('tagName', _safeString(entry && entry.tagname));
			if ( !!(entry && entry.richText) ) keyElement.setAttribute('richText', 'true');

			let displayNames = Array.isArray(entry && entry.displayNames) ? entry.displayNames : [];
			for ( let displayName of displayNames ) {
				let displayNameElement = _createPeTALElement(context, 'displayName');
				_setXMLLang(displayNameElement, _safeString(displayName && displayName.language));
				displayNameElement.appendChild(context.document.createTextNode(_safeString(displayName && displayName.displayName)));
				keyElement.appendChild(displayNameElement);
			}

			templateElement.appendChild(keyElement);
		}

		context.root.appendChild(templateElement);
		context.stats.templates += 1;
	}
}

function _buildGroupElement(context, group, contents) {
	let groupElement = _createPeTALElement(context, 'group');
	groupElement.setAttribute('id', _getDisplayableID(group));
	let timestamp = _formatUTCTimestamp(group && group.timestamp);
	if ( timestamp.length > 0 ) groupElement.setAttribute('timestamp', timestamp);
	groupElement.setAttribute('type', _normalizeGroupType(group));

	let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
	groupElement.appendChild(rdfElement);

	for ( let record of _getMetadataRecords(group) ) {
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', '#' + _getFullyQualifiedURI(context, group));
		_setXMLLang(description, _safeString(record && record.language));
		rdfElement.appendChild(description);

		let titleElement = _createSingleLineBaseElement(context, record, 'HIBase', 'title', 'dc:title', false);
		if ( _normalizeGroupType(group) === 'tag' && _safeString(titleElement.textContent).trim().length === 0 ) titleElement.textContent = _buildFallbackTagTitle(group);
		description.appendChild(titleElement);
		description.appendChild(_createMultiLineBaseElement(context, record, 'HIBase', 'comment', 'HIBase:annotation', false));
	}

	for ( let content of Array.isArray(contents) ? contents : [] ) {
		let memberElement = _createPeTALElement(context, 'member');
		memberElement.setAttributeNS(XLINK_XMLNS, 'xlink:type', 'simple');
		memberElement.setAttributeNS(XLINK_XMLNS, 'xlink:href', '#' + _getFullyQualifiedURI(context, content));
		groupElement.appendChild(memberElement);
	}

	return groupElement;
}

function _buildTextElement(context, text) {
	let textElement = _createPeTALElement(context, 'text');
	textElement.setAttribute('id', _getDisplayableID(text));
	let timestamp = _formatUTCTimestamp(text && text.timestamp);
	if ( timestamp.length > 0 ) textElement.setAttribute('timestamp', timestamp);

	let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
	textElement.appendChild(rdfElement);

	for ( let record of _getMetadataRecords(text) ) {
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		_setXMLLang(description, _safeString(record && record.language));
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', '#' + _getFullyQualifiedURI(context, text));
		rdfElement.appendChild(description);

		description.appendChild(_createSingleLineBaseElement(context, record, 'HIBase', 'title', 'dc:title', false));
		description.appendChild(_createMultiLineBaseElement(context, record, 'HIBase', 'content', 'HIBase:content', false));
	}

	return textElement;
}

function _buildObjectElement(context, object) {
	let objectElement = _createPeTALElement(context, 'object');
	objectElement.setAttribute('id', _getDisplayableID(object));
	let timestamp = _formatUTCTimestamp(object && object.timestamp);
	if ( timestamp.length > 0 ) objectElement.setAttribute('timestamp', timestamp);

	if ( object && object.defaultView ) {
		let defaultViewElement = _createPeTALElement(context, 'defaultView');
		defaultViewElement.setAttributeNS(XLINK_XMLNS, 'xlink:type', 'simple');
		defaultViewElement.setAttributeNS(XLINK_XMLNS, 'xlink:href', '#' + _getFullyQualifiedURI(context, object.defaultView));
		objectElement.appendChild(defaultViewElement);
	}

	let objectContents = _sortBySortOrder(object && object.views, object && object.sortOrder, (content) => _getNumericID(content));
	for ( let content of objectContents ) {
		let typeCode = _getTypeCode(content);
		if ( typeCode === 'V' ) objectElement.appendChild(_buildViewElement(context, content));
		else if ( typeCode === 'I' ) objectElement.appendChild(_buildInscriptionElement(context, content));
	}

	for ( let record of _getMetadataRecords(object) ) {
		let metadataElement = _createPeTALElement(context, 'metadata');
		_setXMLLang(metadataElement, _safeString(record && record.language));

		let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		_setXMLLang(description, _safeString(record && record.language));
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', '#' + _getFullyQualifiedURI(context, object));

		rdfElement.appendChild(description);
		metadataElement.appendChild(rdfElement);

		let templates = Array.isArray(context.project && context.project.templates) ? context.project.templates : [];
		for ( let template of templates ) {
			if ( _safeString(template && template.namespacePrefix) === 'HIBase' ) continue;
			let entries = Array.isArray(template && template.entries) ? template.entries : [];
			for ( let entry of entries ) {
				let valueElement;
				if ( entry && entry.richText ) valueElement = _createMultiLineBaseElement(context, record, template.namespacePrefix, entry.tagname, template.namespacePrefix + ':' + entry.tagname, false);
				else valueElement = _createSingleLineBaseElement(context, record, template.namespacePrefix, entry.tagname, template.namespacePrefix + ':' + entry.tagname, false);
				description.appendChild(valueElement);
			}
		}

		objectElement.appendChild(metadataElement);
	}

	return objectElement;
}

function _buildInscriptionElement(context, inscription) {
	let inscriptionElement = _createPeTALElement(context, 'inscription');
	inscriptionElement.setAttribute('id', _getDisplayableID(inscription));
	let timestamp = _formatUTCTimestamp(inscription && inscription.timestamp);
	if ( timestamp.length > 0 ) inscriptionElement.setAttribute('timestamp', timestamp);

	let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
	inscriptionElement.appendChild(rdfElement);

	for ( let record of _getMetadataRecords(inscription) ) {
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		_setXMLLang(description, _safeString(record && record.language));
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', '#' + _getFullyQualifiedURI(context, inscription));
		rdfElement.appendChild(description);
		description.appendChild(_createMultiLineBaseElement(context, record, 'HIBase', 'content', 'HIBase:content', false));
	}

	context.stats.inscriptions += 1;
	return inscriptionElement;
}

function _buildViewElement(context, view) {
	let viewElement = _createPeTALElement(context, 'view');
	viewElement.setAttribute('id', _getDisplayableID(view));
	let timestamp = _formatUTCTimestamp(view && view.timestamp);
	if ( timestamp.length > 0 ) viewElement.setAttribute('timestamp', timestamp);

	let originalElement = _createPeTALElement(context, 'original');
	originalElement.setAttribute('filename', _safeString(view && view.filename));
	originalElement.setAttribute('hash', _safeString(view && view.hash));
	viewElement.appendChild(originalElement);

	let imageElement = _createPeTALElement(context, 'img');
	imageElement.setAttribute('width', String(_getFiniteNumber(view && view.width, 0)));
	imageElement.setAttribute('height', String(_getFiniteNumber(view && view.height, 0)));
	imageElement.setAttribute('src', _buildExportImageSource(view));
	imageElement.setAttribute('use', 'pict');
	viewElement.appendChild(imageElement);
	_registerExportImageAsset(context, view);

	let sortedLayers = _sortBySortOrder(view && view.layers, view && view.sortOrder, (layer) => _getNumericID(layer));
	for ( let layer of sortedLayers ) {
		_registerReference(context, layer);
		_registerReference(context, layer && layer.linkInfo ? layer.linkInfo : null);
	}

	let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
	viewElement.appendChild(rdfElement);

	for ( let record of _getMetadataRecords(view) ) {
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		_setXMLLang(description, _safeString(record && record.language));
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', '#' + _getFullyQualifiedURI(context, view));
		rdfElement.appendChild(description);
		description.appendChild(_createSingleLineBaseElement(context, record, 'HIBase', 'title', 'dc:title', false));
		description.appendChild(_createSingleLineBaseElement(context, record, 'HIBase', 'source', 'dc:source', false));
		description.appendChild(_createMultiLineBaseElement(context, record, 'HIBase', 'comment', 'HIBase:annotation', false));
	}

	for ( let index = sortedLayers.length - 1; index >= 0; index-- ) viewElement.appendChild(_buildLayerElement(context, sortedLayers[index], index + 1));

	context.stats.views += 1;
	return viewElement;
}

function _buildLayerElement(context, layer, order) {
	let layerElement = _createPeTALElement(context, 'layer');
	layerElement.setAttribute('id', _getDisplayableID(layer));
	let timestamp = _formatUTCTimestamp(layer && layer.timestamp);
	if ( timestamp.length > 0 ) layerElement.setAttribute('timestamp', timestamp);
	if ( layer && layer.linkInfo ) {
		layerElement.setAttributeNS(XLINK_XMLNS, 'xlink:type', 'simple');
		layerElement.setAttributeNS(XLINK_XMLNS, 'xlink:href', '#' + _getFullyQualifiedURI(context, layer.linkInfo));
	}
	layerElement.setAttribute('order', String(order));

	let rdfElement = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:RDF');
	layerElement.appendChild(rdfElement);
	for ( let record of _getMetadataRecords(layer) ) {
		let description = _createNamespacedElement(context.document, RDF_XMLNS, 'rdf:Description');
		description.setAttributeNS(RDF_XMLNS, 'rdf:about', '#' + _getFullyQualifiedURI(context, layer));
		_setXMLLang(description, _safeString(record && record.language));
		rdfElement.appendChild(description);
		description.appendChild(_createSingleLineBaseElement(context, record, 'HIBase', 'title', 'dc:title', false));
		description.appendChild(_createMultiLineBaseElement(context, record, 'HIBase', 'comment', 'HIBase:annotation', false));
	}

	let svgElement = _createNamespacedElement(context.document, SVG_XMLNS, 'svg:svg');
	svgElement.setAttribute('version', '1.1');
	svgElement.setAttribute('width', '100');
	svgElement.setAttribute('height', '100');

	let groupElement = _createNamespacedElement(context.document, SVG_XMLNS, 'svg:g');
	groupElement.setAttribute('transform', 'scale(100)');
	groupElement.setAttribute('stroke', 'none');
	groupElement.setAttribute('fill', _buildHexColor(layer));
	groupElement.setAttribute('opacity', String(_getFiniteNumber(layer && layer.opacity, 1)));
	groupElement.setAttribute('fill-opacity', String(_getFiniteNumber(layer && layer.opacity, 1)));
	svgElement.appendChild(groupElement);
	layerElement.appendChild(svgElement);

	for ( let polygonModel of _extractPolygonModels(layer) ) {
		let polygonElement = _buildLayerPolygonElement(context.document, polygonModel);
		if ( polygonElement ) groupElement.appendChild(polygonElement);
	}

	context.stats.layers += 1;
	return layerElement;
}

function _buildLightTableElement(context, lightTable) {
	let fallbackElement = _createPeTALElement(context, 'lita');
	fallbackElement.setAttribute('id', _getDisplayableID(lightTable));
	let timestamp = _formatUTCTimestamp(lightTable && lightTable.timestamp);
	if ( timestamp.length > 0 ) fallbackElement.setAttribute('timestamp', timestamp);

	let parser = new DOMParser();
	let parsed = parser.parseFromString(_safeString(lightTable && lightTable.xml), 'application/xml');
	if ( _hasXMLParseError(parsed) ) {
		_appendFallbackLightTableTitle(context, fallbackElement, lightTable);
		return fallbackElement;
	}

	let sourceElement = _getFirstElementByName(parsed, 'lita');
	if ( !(sourceElement instanceof Element) ) {
		_appendFallbackLightTableTitle(context, fallbackElement, lightTable);
		return fallbackElement;
	}

	let lightTableElement = context.document.importNode(sourceElement, true);
	lightTableElement.setAttribute('id', _getDisplayableID(lightTable));
	if ( timestamp.length > 0 ) lightTableElement.setAttribute('timestamp', timestamp);

	let frames = ['frameAnn', 'frame', 'frameContent'];
	for ( let frameName of frames ) {
		for ( let frame of _getElementsByName(lightTableElement, frameName) ) _roundLightTableFrameAttributes(frame);
	}

	let allElements = [lightTableElement].concat(_getElementsByName(lightTableElement, '*'));
	for ( let element of allElements ) {
		if ( element.hasAttribute && element.hasAttribute('ref') ) {
			let remappedRef = _remapEmbeddedReferenceValue(element.getAttribute('ref'), context, false);
			if ( remappedRef !== element.getAttribute('ref') ) element.setAttribute('ref', remappedRef);
		}
		if ( element.hasAttributeNS && element.hasAttributeNS(XLINK_XMLNS, 'href') ) {
			let currentHref = element.getAttributeNS(XLINK_XMLNS, 'href');
			let remappedHref = _remapEmbeddedReferenceValue(currentHref, context, true);
			if ( remappedHref !== currentHref ) element.setAttributeNS(XLINK_XMLNS, 'xlink:href', remappedHref);
		} else if ( element.hasAttribute && element.hasAttribute('xlink:href') ) {
			let currentHref = element.getAttribute('xlink:href');
			let remappedHref = _remapEmbeddedReferenceValue(currentHref, context, true);
			if ( remappedHref !== currentHref ) element.setAttributeNS(XLINK_XMLNS, 'xlink:href', remappedHref);
		}
		if ( element.hasAttribute && element.hasAttribute('href') ) {
			let currentHref = element.getAttribute('href');
			let remappedHref = _remapEmbeddedReferenceValue(currentHref, context, currentHref.indexOf('#') === 0);
			if ( remappedHref !== currentHref ) element.setAttribute('href', remappedHref);
		}
	}

	return lightTableElement;
}

function _buildURLElement(context, url) {
	let urlElement = _createPeTALElement(context, 'url');
	urlElement.setAttribute('id', _getDisplayableID(url));
	let timestamp = _formatUTCTimestamp(url && url.timestamp);
	if ( timestamp.length > 0 ) urlElement.setAttribute('timestamp', timestamp);
	urlElement.setAttributeNS(XLINK_XMLNS, 'xlink:href', _safeString(url && url.url));
	urlElement.setAttributeNS(XLINK_XMLNS, 'xlink:type', 'simple');
	urlElement.setAttributeNS(XLINK_XMLNS, 'xlink:title', _safeString(url && url.title));
	urlElement.appendChild(context.document.createTextNode(_safeString(url && url.title)));

	let annotationElement = _createPeTALElement(context, 'annotation');
	_serializeRichTextModel(_safeString(url && url.lastAccess), annotationElement, context);
	urlElement.appendChild(annotationElement);

	return urlElement;
}

function _createSingleLineBaseElement(context, record, templatePrefix, key, qualifiedName, includeLanguage) {
	let element = _createTemplateValueElement(context, qualifiedName);
	if ( includeLanguage ) _setXMLLang(element, _safeString(record && record.language));
	let value = MetadataHelper.findValue(templatePrefix, key, record);
	element.appendChild(context.document.createTextNode(_safeString(value)));
	return element;
}

function _createMultiLineBaseElement(context, record, templatePrefix, key, qualifiedName, includeLanguage) {
	let element = _createTemplateValueElement(context, qualifiedName);
	if ( includeLanguage ) _setXMLLang(element, _safeString(record && record.language));
	let value = MetadataHelper.findValue(templatePrefix, key, record);
	_serializeRichTextModel(_safeString(value), element, context);
	return element;
}

function _serializeRichTextModel(model, hostElement, context) {
	let chunks = parseLegacyRichTextModel(model);
	if ( chunks.length === 0 ) return;
	if ( chunks.length === 1 && chunks[0].mode === 'regular' && _safeString(chunks[0].text).length === 0 ) return;

	let chunkState = '';
	let chunkNode = hostElement;
	for ( let chunk of chunks ) {
		if ( chunk.mode !== 'link' ) {
			if ( chunk.mode === 'literal' ) {
				hostElement.appendChild(context.document.createCDATASection(_safeString(chunk.text)));
				chunkState = 'literal';
				chunkNode = hostElement;
				continue;
			}

			if ( chunkState !== chunk.mode ) {
				if ( chunk.mode === 'regular' ) chunkNode = hostElement;
				else {
					let tagName = _getRichTextTagName(chunk.mode);
					chunkNode = tagName ? _createNamespacedElement(context.document, XHTML_XMLNS, tagName) : hostElement;
					if ( chunkNode !== hostElement ) hostElement.appendChild(chunkNode);
				}
				chunkState = chunk.mode;
			}

			_appendRichTextLines(context.document, chunkNode, _safeString(chunk.text));
			continue;
		}

		let lines = _breakdownLines(_safeString(chunk.text));
		for ( let index = 0; index < lines.length; index++ ) {
			let line = lines[index];
			if ( line.length > 0 ) {
				let linkElement = _createPeTALElement(context, 'link');
				linkElement.setAttributeNS(XLINK_XMLNS, 'xlink:type', 'simple');
				linkElement.setAttributeNS(XLINK_XMLNS, 'xlink:href', '#' + _resolveExportReferenceValue(chunk.ref, context));
				linkElement.appendChild(context.document.createTextNode(line));
				chunkNode.appendChild(linkElement);
			}
			if ( index < (lines.length - 1) ) chunkNode.appendChild(_createNamespacedElement(context.document, XHTML_XMLNS, 'html:br'));
		}
	}
}

function _appendRichTextLines(document, hostNode, value) {
	let lines = _breakdownLines(value);
	for ( let index = 0; index < lines.length; index++ ) {
		hostNode.appendChild(document.createTextNode(lines[index]));
		if ( index < (lines.length - 1) ) hostNode.appendChild(_createNamespacedElement(document, XHTML_XMLNS, 'html:br'));
	}
}

function _buildLayerPolygonElement(document, polygonModel) {
	let normalizedModel = _safeString(polygonModel);
	if ( normalizedModel.length === 0 ) return null;

	let polygonChunks = normalizedModel.split('|');
	if ( polygonChunks.length === 0 ) return null;

	let primaryChunk = _safeString(polygonChunks[0]);
	if ( primaryChunk.length === 0 ) return null;

	let parts = primaryChunk.split(';');
	let type = _safeString(parts.shift()).toUpperCase();
	let points = [];
	for ( let part of parts ) {
		if ( !part ) continue;
		let coordinates = part.split('#');
		if ( coordinates.length < 2 ) continue;
		let x = parseFloat(coordinates[0]);
		let y = parseFloat(coordinates[1]);
		if ( Number.isNaN(x) || Number.isNaN(y) ) continue;
		points.push({x: x, y: y});
	}

	if ( points.length === 0 ) return null;
	if ( type === 'R' && points.length >= 2 ) {
		let minX = points[0].x;
		let minY = points[0].y;
		let maxX = points[0].x;
		let maxY = points[0].y;
		for ( let point of points ) {
			if ( point.x < minX ) minX = point.x;
			if ( point.y < minY ) minY = point.y;
			if ( point.x > maxX ) maxX = point.x;
			if ( point.y > maxY ) maxY = point.y;
		}

		let rectElement = _createNamespacedElement(document, SVG_XMLNS, 'svg:rect');
		rectElement.setAttribute('x', String(minX));
		rectElement.setAttribute('y', String(minY));
		rectElement.setAttribute('width', String(maxX - minX));
		rectElement.setAttribute('height', String(maxY - minY));
		return rectElement;
	}

	let polygonElement = _createNamespacedElement(document, SVG_XMLNS, 'svg:polygon');
	if ( type === 'U' ) polygonElement.setAttribute('type', 'custom');
	polygonElement.setAttribute('points', points.map((point) => String(point.x) + ',' + String(point.y)).join(' '));
	return polygonElement;
}

function _registerObjectNestedReferences(context, object) {
	_registerReference(context, object);
	let contents = Array.isArray(object && object.views) ? object.views : [];
	for ( let content of contents ) {
		_registerReference(context, content);
		if ( _getTypeCode(content) !== 'V' ) continue;
		let layers = Array.isArray(content && content.layers) ? content.layers : [];
		for ( let layer of layers ) {
			_registerReference(context, layer);
			_registerReference(context, layer && layer.linkInfo ? layer.linkInfo : null);
		}
	}
}

function _registerReference(context, base) {
	if ( !base ) return '';
	let displayableID = _getDisplayableID(base);
	if ( displayableID.length === 0 ) return '';

	let numericID = _getNumericID(base);
	let prefixedID = _getPrefixedID(base);
	let uuid = _safeString(_getUUID(base));

	context.referenceMap.set(displayableID, displayableID);
	if ( prefixedID.length > 0 ) context.referenceMap.set(prefixedID, displayableID);
	if ( uuid.length > 0 ) context.referenceMap.set(uuid, displayableID);
	if ( Number.isFinite(numericID) ) context.referenceMap.set(String(numericID), displayableID);
	return displayableID;
}

function _resolveExportReferenceValue(reference, context) {
	let normalized = _extractReferenceValue(reference);
	if ( normalized.length === 0 ) return normalized;
	if ( context.referenceMap.has(normalized) ) return context.referenceMap.get(normalized);
	if ( /^[A-Za-z]\d+$/.test(normalized) ) {
		let numericPart = normalized.substring(1);
		if ( context.referenceMap.has(numericPart) ) return context.referenceMap.get(numericPart);
	}
	return normalized;
}

function _remapEmbeddedReferenceValue(value, context, keepHash) {
	let normalized = _safeString(value).trim();
	if ( normalized.length === 0 ) return normalized;
	let extractedReference = _extractReferenceValue(normalized);
	let resolved = _resolveExportReferenceValue(normalized, context);
	if ( resolved.length === 0 || resolved === extractedReference ) return normalized;
	return keepHash ? ('#' + resolved) : resolved;
}

function _getFullyQualifiedURI(context, base) {
	let displayableID = _registerReference(context, base);
	if ( displayableID.length === 0 ) return context.projectURI;
	if ( _safeString(_getUUID(base)).length > 0 ) return displayableID;
	return context.projectURI + '/' + displayableID;
}

function _createPeTALElement(context, name) {
	return _createNamespacedElement(context.document, PETAL_XMLNS, name);
}

function _createTemplateValueElement(context, qualifiedName) {
	let prefix = qualifiedName.indexOf(':') >= 0 ? qualifiedName.split(':', 1)[0] : '';
	let namespaceURI = prefix.length > 0 && context.namespaceMap.has(prefix)
		? context.namespaceMap.get(prefix)
		: PETAL_XMLNS;
	return _createNamespacedElement(context.document, namespaceURI, qualifiedName);
}

function _createNamespacedElement(document, namespaceURI, qualifiedName) {
	let effectiveNamespace = _safeString(namespaceURI);
	if ( effectiveNamespace.length === 0 ) effectiveNamespace = PETAL_XMLNS;
	return document.createElementNS(effectiveNamespace, qualifiedName);
}

function _collectTemplateNamespaceMap(project) {
	let namespaceMap = new Map();
	namespaceMap.set('dc', DUBLIN_CORE_XMLNS);
	namespaceMap.set('HIBase', HIBASE_XMLNS);
	namespaceMap.set('HIInternal', HIINTERNAL_XMLNS);

	let templates = Array.isArray(project && project.templates) ? project.templates : [];
	for ( let template of templates ) {
		let prefix = _safeString(template && template.namespacePrefix);
		if ( prefix.length === 0 ) continue;
		namespaceMap.set(prefix, _resolveTemplateNamespaceURI(template));
	}

	return namespaceMap;
}

function _resolveTemplateNamespaceURI(template) {
	let prefix = _safeString(template && template.namespacePrefix);
	if ( prefix === 'HIBase' ) return HIBASE_XMLNS;
	if ( prefix === 'HIInternal' ) return HIINTERNAL_XMLNS;
	if ( prefix === 'HIClassic' ) return HICLASSIC_XMLNS;
	let namespaceURI = _safeString(template && template.namespaceURI);
	return namespaceURI.length > 0 ? namespaceURI : 'unknown';
}

function _resolveTemplateSchemaURI(template) {
	let prefix = _safeString(template && template.namespacePrefix);
	if ( prefix === 'HIBase' ) return HIBASE_XMLNS;
	if ( prefix === 'HIInternal' ) return HIINTERNAL_XMLNS;
	if ( prefix === 'HIClassic' ) return HICLASSIC_XMLNS;
	let namespaceURI = _safeString(template && template.namespaceURI);
	return namespaceURI.length > 0 ? namespaceURI : 'unknown';
}

function _resolveTemplateSchemaLocation(template) {
	let prefix = _safeString(template && template.namespacePrefix);
	if ( prefix === 'HIBase' ) return HIBASE_SCHEMA_LOCATION;
	if ( prefix === 'HIInternal' ) return HIINTERNAL_SCHEMA_LOCATION;
	return _safeString(template && template.namespaceURL);
}

function _buildProjectURI(manager, project) {
	let base = manager && typeof manager.getLegacyAPIBaseURL === 'function'
		? manager.getLegacyAPIBaseURL()
		: '/api/legacy/';
	base = base.replace(/api\/legacy\/?$/i, '');
	if ( base.length === 0 ) base = '/';
	if ( !base.endsWith('/') ) base += '/';
	return base + 'project/P' + project.id;
}

function _buildExportImageSource(view) {
	let uuid = _safeString(_getUUID(view));
	let identifier = uuid.length > 0 ? uuid : _getPrefixedID(view);
	let mimeType = _safeString(view && view.mimeType).toLowerCase();
	let filename = _safeString(view && view.filename).toLowerCase();
	let extension = '.original';
	if ( mimeType === 'image/jpeg' || filename.endsWith('.jpg') || filename.endsWith('.jpeg') ) extension = '.jpg';
	else if ( mimeType === 'image/png' || filename.endsWith('.png') ) extension = '.png';
	return 'img/' + identifier + extension;
}

function _registerExportImageAsset(context, view) {
	if ( !context || !view ) return null;

	let baseID = _getNumericID(view);
	let path = _normalizeExportAssetPath(_buildExportImageSource(view));
	if ( !Number.isFinite(baseID) || path.length === 0 ) return null;

	let assetKey = String(baseID) + '::' + path;
	if ( context.assetImageMap.has(assetKey) ) return context.assetImageMap.get(assetKey);

	let asset = {
		baseID: baseID,
		uuid: _safeString(_getUUID(view)),
		path: path,
		filename: _safeString(view && view.filename),
		mimeType: _safeString(view && view.mimeType),
		hash: _safeString(view && view.hash)
	};
	context.assetImageMap.set(assetKey, asset);
	context.assets.images.push(asset);
	context.stats.imageAssets = context.assets.images.length;
	return asset;
}

function _normalizeExportAssetPath(path) {
	let normalized = _safeString(path).replace(/\\+/g, '/').trim();
	if ( normalized.length === 0 ) return '';
	while ( normalized.startsWith('/') ) normalized = normalized.substring(1);
	if ( normalized.length === 0 ) return '';

	let segments = [];
	for ( let segment of normalized.split('/') ) {
		segment = _safeString(segment).trim();
		if ( segment.length === 0 || segment === '.' ) continue;
		if ( segment === '..' ) return '';
		segments.push(segment);
	}

	return segments.join('/');
}

function _buildHexColor(layer) {
	let red = _clampColorValue(layer && layer.red);
	let green = _clampColorValue(layer && layer.green);
	let blue = _clampColorValue(layer && layer.blue);
	return '#' + _toHexColor(red) + _toHexColor(green) + _toHexColor(blue);
}

function _appendFallbackLightTableTitle(context, lightTableElement, lightTable) {
	let title = _safeString(lightTable && lightTable.title);
	if ( title.length === 0 ) return;
	let titleElement = _createPeTALElement(context, 'title');
	let defaultLanguage = context.project && context.project.defLang ? context.project.defLang.languageId : '';
	if ( defaultLanguage.length > 0 ) _setXMLLang(titleElement, defaultLanguage);
	titleElement.appendChild(context.document.createTextNode(title));
	lightTableElement.appendChild(titleElement);
}

function _roundLightTableFrameAttributes(element) {
	if ( !(element instanceof Element) ) return;
	for ( let attributeName of ['x', 'y', 'width', 'height'] ) {
		let attributeValue = _safeString(element.getAttribute(attributeName));
		if ( attributeValue.length === 0 ) continue;
		let numericValue = parseFloat(attributeValue);
		if ( Number.isNaN(numericValue) ) continue;
		element.setAttribute(attributeName, String(Math.round(numericValue)));
	}
}

function _sortBySortOrder(items, sortOrder, idResolver) {
	let sorted = Array.isArray(items) ? items.slice() : [];
	let orderIDs = _parseSortOrder(sortOrder);
	if ( orderIDs.length === 0 ) return sorted;

	let insertionIndex = 0;
	for ( let orderedID of orderIDs ) {
		let currentIndex = sorted.findIndex((item) => Number(idResolver(item)) === orderedID);
		if ( currentIndex < 0 ) continue;
		if ( currentIndex !== insertionIndex ) {
			let entry = sorted[currentIndex];
			sorted.splice(currentIndex, 1);
			sorted.splice(insertionIndex, 0, entry);
		}
		insertionIndex += 1;
		if ( insertionIndex >= sorted.length ) break;
	}

	return sorted;
}

function _parseSortOrder(sortOrder) {
	let order = [];
	for ( let value of _safeString(sortOrder).split(',') ) {
		let numericValue = parseInt(value, 10);
		if ( !Number.isFinite(numericValue) || numericValue <= 0 || order.indexOf(numericValue) >= 0 ) continue;
		order.push(numericValue);
	}
	return order;
}

function _extractPolygonModels(layer) {
	let polygons = _safeString(layer && layer.polygons);
	if ( polygons.length === 0 ) return [];
	return polygons.split('|').map((polygonModel) => _safeString(polygonModel)).filter((polygonModel) => polygonModel.length > 0);
}

function _getMetadataRecords(base) {
	return Array.isArray(base && base.metadata) ? base.metadata : [];
}

function _normalizeGroupType(group) {
	let type = _safeString(group && group.type).toLowerCase();
	if ( type === 'import' || type === 'tag' || type === 'trash' ) return type;
	return 'regular';
}

function _buildFallbackTagTitle(group) {
	let uuid = _safeString(_getUUID(group));
	if ( uuid.indexOf('-') >= 0 ) return 'Tag (' + uuid.split('-').pop() + ')';
	let displayableID = _getDisplayableID(group);
	return displayableID.length > 0 ? ('Tag (' + displayableID + ')') : 'Tag';
}

function _getRichTextTagName(type) {
	if ( type === 'bold' ) return 'html:b';
	if ( type === 'italic' ) return 'html:i';
	if ( type === 'underline' ) return 'html:u';
	if ( type === 'subscript' ) return 'html:sub';
	if ( type === 'superscript' ) return 'html:sup';
	return '';
}

function _breakdownLines(value) {
	return _safeString(value).replace(/\r\n?/g, '\n').split('\n');
}

function _extractReferenceValue(value) {
	let normalized = _safeString(value).trim();
	if ( normalized.startsWith('#') ) normalized = normalized.substring(1);
	while ( normalized.endsWith('/') ) normalized = normalized.substring(0, normalized.length - 1);
	if ( normalized.indexOf('/') >= 0 ) normalized = normalized.substring(normalized.lastIndexOf('/') + 1);
	return normalized.trim();
}

function _getDisplayableID(base) {
	let uuid = _safeString(_getUUID(base));
	if ( uuid.length > 0 ) return uuid;
	return _getPrefixedID(base);
}

function _getPrefixedID(base) {
	let typeCode = _getTypeCode(base);
	let numericID = _getNumericID(base);
	if ( typeCode.length === 0 || !Number.isFinite(numericID) ) return '';
	return typeCode + numericID;
}

function _getTypeCode(base) {
	let typeName = '';
	if ( base && typeof base.base === 'string' ) typeName = base.base;
	else if ( base && typeof base.type === 'string' ) typeName = base.type;
	else if ( base && base.model && typeof base.model.base === 'string' ) typeName = base.model.base;
	else if ( base && base.model && typeof base.model.type === 'string' ) typeName = base.model.type;

	typeName = _safeString(typeName).toLowerCase();
	if ( typeName.indexOf('group') >= 0 ) return 'G';
	if ( typeName.indexOf('inscription') >= 0 ) return 'I';
	if ( typeName.indexOf('layer') >= 0 ) return 'L';
	if ( typeName.indexOf('lighttable') >= 0 ) return 'X';
	if ( typeName.indexOf('object') >= 0 ) return 'O';
	if ( typeName.indexOf('text') >= 0 ) return 'T';
	if ( typeName.indexOf('url') >= 0 ) return 'U';
	if ( typeName.indexOf('view') >= 0 ) return 'V';
	return '';
}

function _getUUID(base) {
	if ( base && typeof base.uuid === 'string' ) return base.uuid;
	if ( base && base.model && typeof base.model.uuid === 'string' ) return base.model.uuid;
	return '';
}

function _getNumericID(base, fallbackProperty = 'id') {
	if ( base && Number.isFinite(base[fallbackProperty]) ) return base[fallbackProperty];
	if ( fallbackProperty !== 'id' && base && Number.isFinite(base.id) ) return base.id;
	if ( base && base.model && Number.isFinite(base.model[fallbackProperty]) ) return base.model[fallbackProperty];
	if ( fallbackProperty !== 'id' && base && base.model && Number.isFinite(base.model.id) ) return base.model.id;
	return Number.NaN;
}

function _formatUTCTimestamp(timestamp) {
	let numericTimestamp = Number(timestamp);
	if ( !Number.isFinite(numericTimestamp) || numericTimestamp <= 0 ) return '';
	return new Date(numericTimestamp).toISOString();
}

function _setXMLLang(element, language) {
	let normalizedLanguage = _safeString(language);
	if ( normalizedLanguage.length === 0 ) return;
	element.setAttributeNS(XML_XMLNS, 'xml:lang', normalizedLanguage);
}

function _deduplicateBases(values) {
	let deduplicated = [];
	let keys = new Set();
	for ( let value of Array.isArray(values) ? values : [] ) {
		if ( !value ) continue;
		let key = _getDisplayableID(value);
		if ( key.length === 0 ) key = String(_getNumericID(value));
		if ( key.length === 0 || keys.has(key) ) continue;
		keys.add(key);
		deduplicated.push(value);
	}
	return deduplicated;
}

function _pushUniqueID(target, seen, numericID) {
	if ( !Number.isFinite(numericID) || numericID <= 0 || seen.has(numericID) ) return;
	seen.add(numericID);
	target.push(numericID);
}

function _toHexColor(value) {
	let normalized = _clampColorValue(value).toString(16);
	return normalized.length < 2 ? ('0' + normalized) : normalized;
}

function _clampColorValue(value) {
	let numericValue = parseInt(value, 10);
	if ( Number.isNaN(numericValue) ) return 0;
	return Math.max(0, Math.min(255, numericValue));
}

function _getFiniteNumber(value, fallback) {
	let numericValue = Number(value);
	return Number.isFinite(numericValue) ? numericValue : fallback;
}

function _hasXMLParseError(document) {
	if ( !document || typeof document.getElementsByTagName !== 'function' ) return true;
	return document.getElementsByTagName('parsererror').length > 0;
}

function _getFirstElementByName(root, localName) {
	let elements = _getElementsByName(root, localName);
	return elements.length > 0 ? elements[0] : null;
}

function _getElementsByName(root, localName) {
	if ( !(root instanceof Element) && !(root instanceof Document) ) return [];
	if ( localName === '*' ) return Array.from(root.getElementsByTagName('*'));
	let matches = [];
	for ( let element of Array.from(root.getElementsByTagName('*')) ) {
		let elementName = _safeString(element.localName || element.nodeName).toLowerCase();
		if ( elementName.indexOf(':') >= 0 ) elementName = elementName.split(':').pop();
		if ( elementName === _safeString(localName).toLowerCase() ) matches.push(element);
	}
	return matches;
}

function _serializeDocument(document) {
	let serializer = new XMLSerializer();
	return '<?xml version="1.0" encoding="UTF-8"?>\n' + serializer.serializeToString(document);
}

function _safeString(value) {
	if ( value == null ) return '';
	return String(value);
}

async function _reportProgress(callback, message) {
	if ( typeof callback === 'function' ) callback(message);
	await Promise.resolve();
}
