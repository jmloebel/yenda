import MetadataHelper from './MetadataHelper.js';
import {serializeLegacyRichTextChunks} from './LegacyRichTextCodec.js';
import {inspectXMLImportFile, XML_IMPORT_FORMATS} from './XMLImportInspector.js';
import {t} from './Localization.js';
import {createProjectOperationScope} from './ProjectOperationScope.js';
import {extractLightTableRootMetadata, parseLightTableXML, serializeLightTableXML} from '../lighttable/YLLightTableXML.js';

const DC_1_1_XMLNS = 'http://purl.org/dc/elements/1.1/';
const HIBASE_2_0_XMLNS = 'http://hyperimage.ws/PeTAL/HIBase/2.0';
const XHTML_XMLNS = 'http://www.w3.org/1999/xhtml';
const XLINK_XMLNS = 'http://www.w3.org/1999/xlink';

const SUPPORTED_IMPORT_FORMATS = new Set([
	XML_IMPORT_FORMATS.PETAL_3_0_XML
]);

export async function executePeTALImport({manager, project = null, xmlText = '', xmlFileName = '', companionFiles = [], inspection = null, onProgress = null} = {}) {
	if ( !manager ) throw new Error(t('export.import.error.managerRequired'));
	if ( typeof xmlText !== 'string' || xmlText.trim().length === 0 ) throw new Error(t('export.import.error.xmlRequired'));

	let effectiveInspection = inspection || inspectXMLImportFile({xmlText: xmlText, companionFiles: companionFiles});
	if ( !effectiveInspection.isValid ) throw new Error(t('export.import.error.invalidXML'));
	if ( !SUPPORTED_IMPORT_FORMATS.has(effectiveInspection.detectedFormat) ) throw new Error(t('export.import.error.petal3Only'));
	if ( Array.isArray(effectiveInspection.blockingIssues) && effectiveInspection.blockingIssues.length > 0 ) throw new Error(effectiveInspection.blockingIssues[0]);
	if ( Array.isArray(effectiveInspection.remoteAssetReferences) && effectiveInspection.remoteAssetReferences.length > 0 ) throw new Error(t('export.import.error.remoteAssets'));
	if ( Array.isArray(effectiveInspection.missingLocalAssets) && effectiveInspection.missingLocalAssets.length > 0 ) throw new Error(t('export.import.error.missingAssets'));

	let xmlDocument = _parseXML(xmlText);
	let currentProject = project || (typeof manager.getProject === 'function' ? manager.getProject() : manager._project) || null;
	let scope = createProjectOperationScope(manager, currentProject);
	manager = scope.manager;
	let initialProjectPolygonModels = _getInitialProjectPolygonModels(manager, currentProject);
	let context = {
		manager,
		project: currentProject,
		xmlDocument,
		xmlFileName: xmlFileName || '',
		inspection: effectiveInspection,
		companionLookup: _buildCompanionFileLookup(companionFiles),
		uuidMap: new Map(),
		baseMap: new Map(),
		viewMap: new Map(),
		layerMap: new Map(),
		groupMap: new Map(),
		pendingLayerLinks: [],
		projectPolygonModels: initialProjectPolygonModels.slice(),
		projectPolygonSet: new Set(initialProjectPolygonModels),
		projectPolygonsDirty: false,
		templateFieldMeta: new Map(),
		namespacePrefixMap: new Map(),
		warnings: [],
		skipped: {
			tags: 0,
			layers: 0,
			lightTables: 0,
			viewsWithoutAsset: 0,
			remoteViews: 0
		},
		stats: {
			languagesAdded: 0,
			projectTitlesUpdated: 0,
			templatesAdded: 0,
			customFieldsAdded: 0,
			groupsCreated: 0,
			groupsUpdated: 0,
			tagsCreated: 0,
			tagsUpdated: 0,
			textsCreated: 0,
			textsUpdated: 0,
			urlsCreated: 0,
			urlsUpdated: 0,
			objectsCreated: 0,
			objectsUpdated: 0,
			viewsCreated: 0,
			viewsUpdated: 0,
			layersCreated: 0,
			layersUpdated: 0,
			inscriptionsCreated: 0,
			inscriptionsUpdated: 0,
			lightTablesCreated: 0,
			lightTablesUpdated: 0,
			membershipsAdded: 0,
			groupSortOrdersUpdated: 0,
			objectSortOrdersUpdated: 0,
			viewSortOrdersUpdated: 0,
			defaultViewsSet: 0,
			layerLinksSet: 0,
			projectPolygonsAdded: 0,
			projectStartElementUpdated: 0,
			metadataRecordsUpdated: 0
		}
	};

	_prepareUUIDMap(context);

	await _reportProgress(onProgress, t('export.import.progress.languages'));
	await _importLanguages(context);
	await _refreshProjectContext(context);

	await _reportProgress(onProgress, t('export.import.progress.metadata'));
	await _importProjectMetadata(context);

	await _reportProgress(onProgress, t('export.import.progress.templates'));
	await _ensureTemplates(context);

	await _reportProgress(onProgress, t('export.import.progress.groups'));
	await _importGroups(context);

	await _reportProgress(onProgress, t('export.import.progress.tagGroups'));
	await _importTags(context);

	await _reportProgress(onProgress, t('export.import.progress.texts'));
	await _importTexts(context);

	await _reportProgress(onProgress, t('export.import.progress.urls'));
	await _importURLs(context);

	await _reportProgress(onProgress, t('export.import.progress.objects'));
	await _importObjectsViewsAndInscriptions(context, onProgress);
	await _persistProjectPolygons(context);

	await _reportProgress(onProgress, t('export.import.progress.lightTables'));
	await _importLightTables(context);

	await _reportProgress(onProgress, t('export.import.progress.memberships'));
	await _applyGroupMemberships(context);

	await _reportProgress(onProgress, t('export.import.progress.links'));
	await _applyLayerLinks(context);
	await _applyProjectStartReference(context);

	await _reportProgress(onProgress, t('export.import.progress.refreshingProject'));
	await _refreshProjectContext(context);

	_collectUnsupportedWarnings(context);
	scope.assertCurrent();

	return {
		detectedFormat: effectiveInspection.detectedFormat,
		detectedFormatLabel: effectiveInspection.detectedFormatLabel,
		xmlFileName: xmlFileName || '',
		stats: context.stats,
		skipped: context.skipped,
		warnings: context.warnings
	};
}

function _parseXML(xmlText) {
	let parser = new DOMParser();
	let xmlDocument = parser.parseFromString(xmlText, 'application/xml');
	let parserErrors = xmlDocument.getElementsByTagName('parsererror');
	if ( parserErrors.length > 0 ) throw new Error(t('export.import.issue.syntax'));
	return xmlDocument;
}

async function _importLanguages(context) {
	let languages = [];
	let defaultLanguage = null;
	for ( let languageElement of _getElementsByName(context.xmlDocument, 'language') ) {
		let languageID = _normalizeWhitespace(languageElement.textContent || '');
		if ( languageID.length === 0 || languages.indexOf(languageID) >= 0 ) continue;
		languages.push(languageID);
		if ( String(languageElement.getAttribute('default') || '').toLowerCase() === 'true' ) defaultLanguage = languageID;
	}

	for ( let languageID of languages ) {
		if ( !_projectHasLanguage(context.project, languageID) ) {
			let added = await context.manager.addLanguageToProject(context.project, languageID);
			if ( added ) context.stats.languagesAdded += 1;
		}
	}

	if ( defaultLanguage ) await context.manager.updateProjectDefaultLanguage(context.project, defaultLanguage);
}

async function _importProjectMetadata(context) {
	let projectMetadataElement = _getFirstElementByName(context.xmlDocument.documentElement, 'projectMetadata');
	if ( !(projectMetadataElement instanceof Element) ) return;

	let seenLanguages = new Set();
	for ( let descriptionElement of _getRDFDescriptions(projectMetadataElement) ) {
		let languageID = _getDescriptionLanguage(descriptionElement, context.project);
		if ( !languageID || seenLanguages.has(languageID) ) continue;
		let titleElement = _findFirstChildByNamespaceAndName(descriptionElement, DC_1_1_XMLNS, 'title');
		let title = titleElement ? _normalizeWhitespace(titleElement.textContent || '') : '';
		if ( title.length === 0 ) continue;
		let updated = await context.manager.updateProjectMetadata(context.project, languageID, title);
		if ( updated ) {
			seenLanguages.add(languageID);
			context.stats.projectTitlesUpdated += 1;
		}
	}
}

async function _ensureTemplates(context) {
	let templateElements = _getElementsByName(context.xmlDocument, 'template');
	for ( let templateElement of templateElements ) {
		let namespacePrefix = String(templateElement.getAttribute('nsPrefix') || '').trim();
		if ( namespacePrefix.length === 0 || namespacePrefix === 'HIBase' ) continue;

		let existingTemplate = _findProjectTemplate(context.project, namespacePrefix, templateElement.getAttribute('schema') || '');
		if ( !existingTemplate ) {
			let payload = _serializeTemplateElement(templateElement);
			let added = await context.manager.addTemplateToProject(payload, context.project);
			if ( added ) context.stats.templatesAdded += 1;
			await _refreshProjectContext(context);
			existingTemplate = _findProjectTemplate(context.project, namespacePrefix, templateElement.getAttribute('schema') || '');
		}

		if ( existingTemplate && namespacePrefix === 'custom' ) {
			let changed = await _ensureCustomTemplateFields(context, existingTemplate, templateElement);
			if ( changed ) await _refreshProjectContext(context);
		}
	}

	_rebuildTemplateFieldIndex(context);
}

async function _ensureCustomTemplateFields(context, template, templateElement) {
	let changed = false;
	for ( let keyElement of _getDirectChildrenByName(templateElement, 'key') ) {
		let tagName = String(keyElement.getAttribute('tagName') || '').trim();
		if ( tagName.length === 0 ) continue;
		let existingField = (template.entries || []).find((entry) => entry && entry.tagname === tagName);
		if ( existingField ) continue;

		let richText = String(keyElement.getAttribute('richText') || '').toLowerCase() === 'true';
		let added = await context.manager.addSetToTemplate(template.id, tagName, richText);
		if ( !added ) continue;
		changed = true;
		context.stats.customFieldsAdded += 1;
		await _refreshProjectContext(context);
		template = _findProjectTemplate(context.project, String(template.namespacePrefix || ''), String(template.namespaceURI || ''));
		let refreshedField = template && Array.isArray(template.entries) ? template.entries.find((entry) => entry && entry.tagname === tagName) : null;
		if ( !refreshedField ) continue;

		for ( let displayNameElement of _getDirectChildrenByName(keyElement, 'displayName') ) {
			let languageID = String(displayNameElement.getAttribute('xml:lang') || '').trim();
			let displayName = _normalizeWhitespace(displayNameElement.textContent || '');
			if ( languageID.length === 0 || displayName.length === 0 ) continue;
			await context.manager.createSetDisplayName(refreshedField.id, languageID, displayName);
		}
	}

	return changed;
}

async function _importGroups(context) {
	let createdGroupIDs = [];
	for ( let groupElement of _getElementsByName(context.xmlDocument, 'group') ) {
		let groupType = String(groupElement.getAttribute('type') || 'regular').toLowerCase();
		let sourceId = _getElementSourceId(groupElement);
		if ( sourceId.length === 0 ) continue;

		if ( groupType === 'import' ) {
			let importGroup = await context.manager.getImportGroup();
			context.baseMap.set(sourceId, importGroup);
			context.groupMap.set(sourceId, importGroup);
			continue;
		}
		if ( groupType === 'tag' ) continue;
		if ( groupType === 'trash' ) {
			let trashGroup = await context.manager.getTrashGroup();
			context.baseMap.set(sourceId, trashGroup);
			context.groupMap.set(sourceId, trashGroup);
			continue;
		}

		let group = await _loadExistingBase(context, sourceId, 'YLGroup');
		let created = false;
		if ( !group ) {
			group = await context.manager.createGroup(_getImportUUID(context, sourceId));
			created = true;
			context.stats.groupsCreated += 1;
			createdGroupIDs.push(group.id);
		} else {
			context.stats.groupsUpdated += 1;
		}

		context.baseMap.set(sourceId, group);
		context.groupMap.set(sourceId, group);

		await _applyHIBaseMetadata(context, group, _getRDFDescriptions(groupElement), {
			title: 'title',
			annotation: 'comment'
		});
	}

	let groupSortOrder = _appendIDsToSortOrder(_getProjectGroupSortOrder(context.project), createdGroupIDs);
	if ( groupSortOrder.changed ) {
		await context.manager.updateProjectGroupSortOrder(groupSortOrder.value);
		context.stats.groupSortOrdersUpdated += 1;
	}
}

async function _importTags(context) {
	for ( let tagElement of _getElementsByName(context.xmlDocument, 'group') ) {
		let groupType = String(tagElement.getAttribute('type') || '').toLowerCase();
		if ( groupType !== 'tag' ) continue;

		let sourceId = _getElementSourceId(tagElement);
		if ( sourceId.length === 0 ) continue;

		let tagGroup = await _loadExistingBase(context, sourceId, 'YLGroup');
		if ( !tagGroup ) {
			tagGroup = await context.manager.createTagGroup(_getImportUUID(context, sourceId));
			context.stats.tagsCreated += 1;
		} else {
			context.stats.tagsUpdated += 1;
		}

		context.baseMap.set(sourceId, tagGroup);
		context.groupMap.set(sourceId, tagGroup);

		await _applyHIBaseMetadata(context, tagGroup, _getRDFDescriptions(tagElement), {
			title: 'title',
			annotation: 'comment'
		});
	}
}

async function _importTexts(context) {
	for ( let textElement of _getElementsByName(context.xmlDocument, 'text') ) {
		let sourceId = _getElementSourceId(textElement);
		if ( sourceId.length === 0 ) continue;

		let text = await _loadExistingBase(context, sourceId, 'YLText');
		let created = false;
		if ( !text ) {
			text = await context.manager.createText(_getImportUUID(context, sourceId));
			created = true;
			context.stats.textsCreated += 1;
		} else {
			context.stats.textsUpdated += 1;
		}

		context.baseMap.set(sourceId, text);

		await _applyHIBaseMetadata(context, text, _getRDFDescriptions(textElement), {
			title: 'title',
			content: 'content'
		});
	}
}

async function _importURLs(context) {
	for ( let urlElement of _getElementsByName(context.xmlDocument, 'url') ) {
		let sourceId = _getElementSourceId(urlElement);
		if ( sourceId.length === 0 ) continue;

		let url = await _loadExistingBase(context, sourceId, 'YLURL');
		let urlValue = String(urlElement.getAttributeNS(XLINK_XMLNS, 'href') || urlElement.getAttribute('xlink:href') || '').trim();
		let title = _getElementDirectText(urlElement);
		let annotationElement = _getFirstElementByName(urlElement, 'annotation');
		let lastAccess = annotationElement ? _convertRichTextXMLField(annotationElement, context.baseMap, context.uuidMap) : '';

		if ( !url ) {
			url = await context.manager.createURL(urlValue, title, lastAccess, _getImportUUID(context, sourceId));
			context.stats.urlsCreated += 1;
		} else {
			url.url = urlValue;
			url.title = title;
			url.lastAccess = lastAccess;
			await context.manager.updateURL(url);
			context.stats.urlsUpdated += 1;
		}

		context.baseMap.set(sourceId, url);
	}
}

async function _importObjectsViewsAndInscriptions(context, onProgress) {
	let objectElements = _getElementsByName(context.xmlDocument, 'object');
	for ( let index = 0; index < objectElements.length; index++ ) {
		let objectElement = objectElements[index];
		let sourceId = _getElementSourceId(objectElement);
		if ( sourceId.length === 0 ) continue;

		await _reportProgress(onProgress, t('export.import.progress.object', {current: index + 1, total: objectElements.length}));

		let object = await _loadExistingBase(context, sourceId, 'YLObject');
		let created = false;
		if ( !object ) {
			object = await context.manager.createObject(_getImportUUID(context, sourceId));
			created = true;
			context.stats.objectsCreated += 1;
		} else {
			context.stats.objectsUpdated += 1;
		}

		context.baseMap.set(sourceId, object);

		// HyperImage and Yenda write one metadata element per language.
		let descriptions = _getDirectChildrenByName(objectElement, 'metadata').flatMap(_getRDFDescriptions);
		if ( descriptions.length > 0 ) await _applyTemplateMetadata(context, object, descriptions);

		let createdContentIDs = [];
		let defaultViewSourceId = null;
		for ( let childElement of _getDirectElementChildren(objectElement) ) {
			let nodeName = _getNodeName(childElement);
			if ( nodeName === 'view' ) {
				let result = await _importView(context, object, childElement);
				if ( result && result.created && result.view ) createdContentIDs.push(result.view.id);
				continue;
			}
			if ( nodeName === 'inscription' ) {
				let result = await _importInscription(context, object, childElement);
				if ( result && result.created && result.inscription ) createdContentIDs.push(result.inscription.id);
				continue;
			}
			if ( nodeName === 'defaultview' || nodeName === 'standardview' ) {
				defaultViewSourceId = _extractReferenceValue(childElement.getAttributeNS(XLINK_XMLNS, 'href') || childElement.getAttribute('xlink:href') || childElement.getAttribute('ref') || '');
				continue;
			}
		}

		let contentSortOrder = _appendIDsToSortOrder(object.sortOrder, createdContentIDs);
		if ( contentSortOrder.changed ) {
			await context.manager.updateObjectSortOrder(object.id, contentSortOrder.value);
			object.sortOrder = contentSortOrder.value;
			context.stats.objectSortOrdersUpdated += 1;
		}

		if ( defaultViewSourceId ) {
			let defaultView = context.viewMap.get(defaultViewSourceId) || context.baseMap.get(defaultViewSourceId);
			if ( defaultView && Number.isFinite(defaultView.id) ) {
				let success = await context.manager.setDefaultView(object.id, defaultView.id);
				if ( success ) context.stats.defaultViewsSet += 1;
			}
		}
	}
}

async function _importView(context, object, viewElement) {
	let sourceId = _getElementSourceId(viewElement);
	if ( sourceId.length === 0 ) return null;

	let view = await _loadExistingBase(context, sourceId, 'YLView');
	let created = false;
	if ( !view ) {
		let imageElement = _getFirstElementByName(viewElement, 'img');
		let originalElement = _getFirstElementByName(viewElement, 'original');
		let imageSource = imageElement ? String(imageElement.getAttribute('src') || '').trim() : '';
		if ( /^https?:\/\//i.test(imageSource) ) {
			context.skipped.remoteViews += 1;
			context.warnings.push(t('export.import.warning.remoteView', {id: sourceId}));
			return null;
		}
		let file = _resolveCompanionFile(context.companionLookup, imageSource, sourceId);
		if ( !(file instanceof File) ) {
			context.skipped.viewsWithoutAsset += 1;
			context.warnings.push(t('export.import.warning.missingViewAsset', {id: sourceId}));
			return null;
		}

		let filename = originalElement ? String(originalElement.getAttribute('filename') || file.name || sourceId) : (file.name || sourceId);
		let repositoryID = '[PeTAL XML Import] ' + (file.webkitRelativePath || file.name || filename);
		view = await context.manager.createView(object.id, filename, repositoryID, file, _getImportUUID(context, sourceId));
		created = true;
		context.stats.viewsCreated += 1;
	} else {
		context.stats.viewsUpdated += 1;
		await context.manager.updateContentOwner(object.id, view.id).catch(() => false);
	}

	context.baseMap.set(sourceId, view);
	context.viewMap.set(sourceId, view);

	let rdfContainer = _getFirstElementByName(viewElement, 'rdf');
	let descriptions = rdfContainer ? _getRDFDescriptions(rdfContainer) : _getRDFDescriptions(viewElement);
	await _applyHIBaseMetadata(context, view, descriptions, {
		title: 'title',
		source: 'source',
		annotation: 'comment'
	});

	await _importViewLayers(context, view, viewElement);

	return {view, created};
}

async function _importInscription(context, object, inscriptionElement) {
	let sourceId = _getElementSourceId(inscriptionElement);
	if ( sourceId.length === 0 ) return null;

	let inscription = await _loadExistingBase(context, sourceId, 'YLInscription');
	let created = false;
	if ( !inscription ) {
		inscription = await context.manager.createInscription(object.id, _getImportUUID(context, sourceId));
		created = true;
		context.stats.inscriptionsCreated += 1;
	} else {
		context.stats.inscriptionsUpdated += 1;
		await context.manager.updateContentOwner(object.id, inscription.id).catch(() => false);
	}

	context.baseMap.set(sourceId, inscription);
	await _applyHIBaseMetadata(context, inscription, _getRDFDescriptions(inscriptionElement), {
		content: 'content'
	});
	return {inscription, created};
}

async function _applyGroupMemberships(context) {
	for ( let groupElement of _getElementsByName(context.xmlDocument, 'group') ) {
		let groupType = String(groupElement.getAttribute('type') || 'regular').toLowerCase();
		if ( groupType !== 'regular' && groupType !== 'tag' ) continue;

		let group = context.groupMap.get(_getElementSourceId(groupElement));
		if ( !group || !Number.isFinite(group.id) ) continue;

		let contents = await context.manager.getGroupContents(group.id).catch(() => []);
		let contentIDs = new Set((Array.isArray(contents) ? contents : []).filter((info) => info && Number.isFinite(info.baseID)).map((info) => info.baseID));
		let createdMemberIDs = [];

		for ( let memberElement of _getElementsByName(groupElement, 'member') ) {
			let ref = _extractReferenceValue(memberElement.getAttributeNS(XLINK_XMLNS, 'href') || memberElement.getAttribute('xlink:href') || memberElement.getAttribute('ref') || '');
			if ( ref.length === 0 ) continue;
			let base = context.baseMap.get(ref) || await _loadExistingAnyBase(context, ref);
			if ( !base || !Number.isFinite(base.id) ) continue;
			if ( !contentIDs.has(base.id) ) {
				let copied = await context.manager.copyToGroup(base.id, group.id);
				if ( copied ) {
					contentIDs.add(base.id);
					createdMemberIDs.push(base.id);
					context.stats.membershipsAdded += 1;
				}
			}
		}

		if ( groupType === 'regular' ) {
			let contentSortOrder = _appendIDsToSortOrder(group.sortOrder, createdMemberIDs);
			if ( contentSortOrder.changed ) {
				await context.manager.updateGroupContentSortOrder(group.id, contentSortOrder.value);
				group.sortOrder = contentSortOrder.value;
				context.stats.groupSortOrdersUpdated += 1;
			}
		}
	}
}

async function _importViewLayers(context, view, viewElement) {
	let layerElements = _sortLayerElementsByOrder(_getDirectChildrenByName(viewElement, 'layer'));
	let createdLayerIDs = [];
	for ( let layerElement of layerElements ) {
		let result = await _importLayer(context, view, layerElement);
		if ( result && result.created && result.layer ) createdLayerIDs.push(result.layer.id);
	}

	let layerSortOrder = _appendIDsToSortOrder(view.sortOrder, createdLayerIDs);
	if ( layerSortOrder.changed ) {
		await context.manager.updateViewSortOrder(view.id, layerSortOrder.value);
		view.sortOrder = layerSortOrder.value;
		context.stats.viewSortOrdersUpdated += 1;
	}
}

async function _importLayer(context, view, layerElement) {
	let sourceId = _getElementSourceId(layerElement);
	if ( sourceId.length === 0 ) return null;

	let presentation = _extractLayerPresentation(layerElement);
	if ( !presentation ) {
		context.skipped.layers += 1;
		context.warnings.push(t('export.import.warning.invalidLayer', {id: sourceId}));
		return null;
	}

	let layer = await _loadExistingBase(context, sourceId, 'YLLayer');
	let created = false;
	if ( !layer ) {
		layer = await context.manager.createLayer(view.id, presentation.red, presentation.green, presentation.blue, presentation.opacity, _getImportUUID(context, sourceId));
		created = true;
		context.stats.layersCreated += 1;
	} else {
		context.stats.layersUpdated += 1;
	}

	context.baseMap.set(sourceId, layer);
	context.layerMap.set(sourceId, layer);
	if ( !Array.isArray(view.layers) ) view.layers = [];
	if ( !view.layers.some((existingLayer) => existingLayer && existingLayer.id === layer.id) ) view.layers.push(layer);

	layer.red = presentation.red;
	layer.green = presentation.green;
	layer.blue = presentation.blue;
	layer.opacity = presentation.opacity;
	layer.polygons = presentation.polygons;
	await context.manager.updateLayerProperties(layer.id, presentation.red, presentation.green, presentation.blue, presentation.opacity, presentation.polygons);

	for ( let polygonModel of presentation.customPolygons ) _registerProjectPolygonModel(context, polygonModel);

	await _applyHIBaseMetadata(context, layer, _getRDFDescriptions(layerElement), {
		title: 'title',
		annotation: 'comment'
	});

	let linkReference = _extractReferenceValue(layerElement.getAttributeNS(XLINK_XMLNS, 'href') || layerElement.getAttribute('xlink:href') || layerElement.getAttribute('href') || '');
	if ( linkReference.length > 0 ) {
		context.pendingLayerLinks.push({
			layerSourceId: sourceId,
			targetSourceId: linkReference
		});
	}

	return {layer, created};
}

async function _importLightTables(context) {
	for ( let lightTableElement of _getElementsByName(context.xmlDocument, 'lita') ) {
		let sourceId = _getElementSourceId(lightTableElement);
		if ( sourceId.length === 0 ) continue;

		let lightTable = await _loadExistingBase(context, sourceId, 'YLLightTable');
		let title = _extractLightTableTitle(lightTableElement, context.project);
		let xml = _serializeImportedLightTableXML(context, lightTableElement);
		let rootMetadata = extractLightTableRootMetadata(xml);

		if ( !lightTable ) {
			lightTable = await context.manager.createLightTable(title, xml, _getImportUUID(context, sourceId));
			context.stats.lightTablesCreated += 1;
		} else {
			lightTable.title = title;
			lightTable.xml = xml;
			if ( Number.isFinite(rootMetadata.timestampValue) && rootMetadata.timestampValue > 0 ) lightTable.timestamp = rootMetadata.timestampValue;
			await context.manager.updateLightTable(lightTable);
			context.stats.lightTablesUpdated += 1;
		}

		context.baseMap.set(sourceId, lightTable);
	}
}

async function _applyLayerLinks(context) {
	for ( let pendingLink of context.pendingLayerLinks ) {
		let layer = context.layerMap.get(pendingLink.layerSourceId) || context.baseMap.get(pendingLink.layerSourceId);
		if ( !layer || !Number.isFinite(layer.id) ) continue;

		let target = context.baseMap.get(pendingLink.targetSourceId) || await _loadExistingAnyBase(context, pendingLink.targetSourceId);
		if ( !target || !Number.isFinite(target.id) ) continue;

		let linked = await context.manager.setLayerLink(layer.id, target.id).catch(() => false);
		if ( linked ) context.stats.layerLinksSet += 1;
	}
}

async function _applyProjectStartReference(context) {
	let rootElement = context.xmlDocument ? context.xmlDocument.documentElement : null;
	let startReference = _extractReferenceValue(rootElement ? rootElement.getAttribute('startRef') || '' : '');
	if ( startReference.length === 0 ) return;

	let startBase = context.baseMap.get(startReference) || await _loadExistingAnyBase(context, startReference);
	if ( !startBase || !Number.isFinite(startBase.id) ) return;

	let updated = await context.manager.updateProjectStartElement(context.project, startBase.id).catch(() => false);
	if ( updated ) context.stats.projectStartElementUpdated += 1;
}

async function _persistProjectPolygons(context) {
	if ( !context.projectPolygonsDirty ) return;
	await context.manager.persistProjectPolygons(context.projectPolygonModels);
	context.projectPolygonsDirty = false;
	if ( context.project && typeof context.project === 'object' ) {
		let pref = MetadataHelper.findPreference(context.project, 'polygons');
		if ( pref ) pref.value = context.projectPolygonModels.join('|');
	}
}

async function _applyHIBaseMetadata(context, base, descriptionElements, mapping) {
	let records = await _ensureMetadataRecords(context, base);
	let changedRecords = [];
	for ( let descriptionElement of descriptionElements ) {
		let languageID = _getDescriptionLanguage(descriptionElement, context.project);
		let record = MetadataHelper.getDefaultMetadataRecord(records, languageID);
		if ( !record ) continue;

		for ( let [sourceKey, targetKey] of Object.entries(mapping) ) {
			let value = null;
			if ( sourceKey === 'annotation' ) value = _getMultiLineTextContent(descriptionElement, HIBASE_2_0_XMLNS, 'annotation', context.baseMap, context.uuidMap);
			else if ( sourceKey === 'content' ) value = _getMultiLineTextContent(descriptionElement, HIBASE_2_0_XMLNS, 'content', context.baseMap, context.uuidMap);
			else if ( sourceKey === 'title' ) value = _getSingleLineTextContent(descriptionElement, DC_1_1_XMLNS, 'title');
			else if ( sourceKey === 'source' ) value = _getSingleLineTextContent(descriptionElement, DC_1_1_XMLNS, 'source');

			if ( value == null ) continue;
			if ( MetadataHelper.setValue('HIBase', targetKey, value, record) ) changedRecords.push(record);
		}
	}

	await _persistMetadataRecords(context, changedRecords);
}

async function _applyTemplateMetadata(context, base, descriptionElements) {
	let records = await _ensureMetadataRecords(context, base);
	let changedRecords = [];
	for ( let descriptionElement of descriptionElements ) {
		let languageID = _getDescriptionLanguage(descriptionElement, context.project);
		let record = MetadataHelper.getDefaultMetadataRecord(records, languageID);
		if ( !record ) continue;

		for ( let childElement of _getDirectElementChildren(descriptionElement) ) {
			let target = _resolveMetadataTarget(record, context, childElement);
			if ( !target ) continue;

			let fieldMeta = context.templateFieldMeta.get(target.templatePrefix + '.' + target.key);
			let value = (fieldMeta && fieldMeta.richText) || _elementContainsMarkup(childElement)
				? _convertRichTextXMLField(childElement, context.baseMap, context.uuidMap)
				: _normalizeWhitespace(childElement.textContent || '');
			if ( MetadataHelper.setValue(target.templatePrefix, target.key, value, record) ) changedRecords.push(record);
		}
	}

	await _persistMetadataRecords(context, changedRecords);
}

async function _persistMetadataRecords(context, records) {
	let uniqueRecords = Array.from(new Set((records || []).filter(Boolean)));
	if ( uniqueRecords.length === 0 ) return;
	await context.manager.updateFlexMetadataRecords(uniqueRecords);
	context.stats.metadataRecordsUpdated += uniqueRecords.length;
}

async function _ensureMetadataRecords(context, base) {
	if ( base && Array.isArray(base.metadata) && base.metadata.length > 0 ) return base.metadata;
	let records = await context.manager.getFlexMetadataRecords(base.id);
		if ( base ) base.metadata = records;
	return records;
}

function _resolveMetadataTarget(record, context, childElement) {
	let localName = String(childElement && (childElement.localName || childElement.nodeName || '') || '');
	if ( localName.indexOf(':') >= 0 ) localName = localName.split(':').pop();
	let candidateKeys = _getMetadataCandidateKeys(localName);
	let candidatePrefixes = [];
	if ( childElement.prefix ) candidatePrefixes.push(childElement.prefix);
	if ( childElement.namespaceURI && context.namespacePrefixMap.has(childElement.namespaceURI) ) candidatePrefixes.push(context.namespacePrefixMap.get(childElement.namespaceURI));
	if ( childElement.namespaceURI === HIBASE_2_0_XMLNS ) candidatePrefixes.push('HIBase');
	if ( childElement.namespaceURI === DC_1_1_XMLNS ) candidatePrefixes.push('dc');

	for ( let prefix of candidatePrefixes ) {
		for ( let key of candidateKeys ) {
			if ( record.contents.some((entry) => entry && entry.key === prefix + '.' + key) ) return {templatePrefix: prefix, key: key};
		}
	}

	for ( let key of candidateKeys ) {
		let entry = record.contents.find((content) => content && typeof content.key === 'string' && content.key.endsWith('.' + key));
		if ( entry ) return {templatePrefix: entry.key.split('.')[0], key: key};
	}

	return null;
}

function _getMetadataCandidateKeys(localName) {
	let original = String(localName || '').trim();
	let normalized = original.toLowerCase();
	if ( normalized === 'annotation' ) return ['comment', 'annotation', 'note', 'catchall'];
	return Array.from(new Set([original, normalized].filter((value) => value.length > 0)));
}

async function _loadExistingBase(context, sourceId, expectedBaseClass) {
	if ( context.baseMap.has(sourceId) ) return context.baseMap.get(sourceId);
	if ( !_isUUID(sourceId) ) return null;
	let base = await context.manager.getBaseElement(sourceId).catch(() => null);
	if ( !base ) return null;
	if ( expectedBaseClass && String(base.base || '').toLowerCase() !== expectedBaseClass.toLowerCase() ) return null;
	context.baseMap.set(sourceId, base);
	if ( expectedBaseClass === 'YLGroup' ) context.groupMap.set(sourceId, base);
	if ( expectedBaseClass === 'YLView' ) context.viewMap.set(sourceId, base);
	return base;
}

async function _loadExistingAnyBase(context, sourceId) {
	if ( context.baseMap.has(sourceId) ) return context.baseMap.get(sourceId);
	if ( !_isUUID(sourceId) ) return null;
	let base = await context.manager.getBaseElement(sourceId).catch(() => null);
	if ( base ) context.baseMap.set(sourceId, base);
	return base;
}

function _prepareUUIDMap(context) {
	for ( let element of Array.from(context.xmlDocument.getElementsByTagName('*')) ) {
		let sourceId = _getElementSourceId(element);
		if ( sourceId.length === 0 || context.uuidMap.has(sourceId) ) continue;
		context.uuidMap.set(sourceId, _isUUID(sourceId) ? sourceId : MetadataHelper.create_UUIDv4());
	}
}

function _getImportUUID(context, sourceId) {
	if ( !sourceId || sourceId.length === 0 ) return MetadataHelper.create_UUIDv4();
	if ( !context.uuidMap.has(sourceId) ) context.uuidMap.set(sourceId, _isUUID(sourceId) ? sourceId : MetadataHelper.create_UUIDv4());
	return context.uuidMap.get(sourceId);
}

function _findProjectTemplate(project, namespacePrefix, namespaceURI) {
	if ( !project || !Array.isArray(project.templates) ) return null;
	let normalizedPrefix = String(namespacePrefix || '').toLowerCase();
	let normalizedURI = String(namespaceURI || '');
	return project.templates.find((template) => {
		if ( !template ) return false;
		if ( String(template.namespacePrefix || '').toLowerCase() === normalizedPrefix ) return true;
		return normalizedURI.length > 0 && String(template.namespaceURI || '') === normalizedURI;
	}) || null;
}

function _serializeTemplateElement(templateElement) {
	return {
		namespacePrefix: String(templateElement.getAttribute('nsPrefix') || '').trim(),
		namespaceURI: String(templateElement.getAttribute('schema') || '').trim(),
		namespaceURL: String(templateElement.getAttribute('schemaLocation') || '').trim(),
		entries: _getDirectChildrenByName(templateElement, 'key').map((keyElement) => ({
			tagname: String(keyElement.getAttribute('tagName') || '').trim(),
			richText: String(keyElement.getAttribute('richText') || '').toLowerCase() === 'true',
			displayNames: _getDirectChildrenByName(keyElement, 'displayName').map((displayNameElement) => ({
				language: String(displayNameElement.getAttribute('xml:lang') || '').trim(),
				displayName: _normalizeWhitespace(displayNameElement.textContent || '')
			}))
		}))
	};
}

function _rebuildTemplateFieldIndex(context) {
	context.namespacePrefixMap.clear();
	context.templateFieldMeta.clear();
	if ( !context.project || !Array.isArray(context.project.templates) ) return;
	for ( let template of context.project.templates ) {
		if ( !template ) continue;
		if ( template.namespaceURI ) context.namespacePrefixMap.set(template.namespaceURI, template.namespacePrefix);
		for ( let entry of (template.entries || []) ) {
			if ( !entry || !entry.tagname ) continue;
			context.templateFieldMeta.set(template.namespacePrefix + '.' + entry.tagname, {richText: !!entry.richText});
		}
	}
	context.namespacePrefixMap.set(DC_1_1_XMLNS, 'dc');
	context.namespacePrefixMap.set(HIBASE_2_0_XMLNS, 'HIBase');
}

function _getProjectGroupSortOrder(project) {
	return MetadataHelper.findPreferenceValue(project, 'groupSortOrder') || '';
}

function _parseSortOrderIDs(sortOrder) {
	return Array.from(new Set(String(sortOrder || '')
		.split(',')
		.map((value) => Number(String(value || '').trim()))
		.filter((value) => Number.isFinite(value) && value > 0)));
}

function _appendIDsToSortOrder(existingSortOrder, idsToAppend) {
	let mergedIDs = _parseSortOrderIDs(existingSortOrder);
	let changed = false;
	for ( let id of idsToAppend || [] ) {
		id = Number(id);
		if ( !Number.isFinite(id) || id <= 0 || mergedIDs.indexOf(id) >= 0 ) continue;
		mergedIDs.push(id);
		changed = true;
	}
	return {
		value: mergedIDs.join(','),
		changed: changed
	};
}

function _getInitialProjectPolygonModels(manager, project = null) {
	let projectPolygons = [];
	if ( manager && typeof manager.getProjectPolygons === 'function' ) projectPolygons = manager.getProjectPolygons() || [];
	if ( (!Array.isArray(projectPolygons) || projectPolygons.length === 0) && project ) {
		projectPolygons = _parseProjectPolygonPreference(MetadataHelper.findPreferenceValue(project, 'polygons'));
	}
	return Array.from(new Set((Array.isArray(projectPolygons) ? projectPolygons : [])
		.map((polygonModel) => _normalizeProjectPolygonModel(polygonModel))
		.filter((polygonModel) => typeof polygonModel === 'string' && polygonModel.length > 0)));
}

function _parseProjectPolygonPreference(value) {
	let polygons = [];
	for ( let polygonModel of String(value || '').split('|') ) {
		let normalized = _normalizeProjectPolygonModel(polygonModel);
		if ( normalized && polygons.indexOf(normalized) < 0 ) polygons.push(normalized);
	}
	return polygons;
}

function _registerProjectPolygonModel(context, polygonModel) {
	let normalized = _normalizeProjectPolygonModel(polygonModel);
	if ( !normalized || context.projectPolygonSet.has(normalized) ) return false;
	context.projectPolygonSet.add(normalized);
	context.projectPolygonModels.push(normalized);
	context.projectPolygonsDirty = true;
	context.stats.projectPolygonsAdded += 1;
	return true;
}

function _normalizeProjectPolygonModel(polygonModel) {
	if ( typeof polygonModel !== 'string' ) return null;
	let normalized = polygonModel.trim();
	if ( normalized.length === 0 ) return null;
	if ( normalized.length === 1 ) return 'U';
	return 'U' + normalized.substring(1);
}

function _sortLayerElementsByOrder(layerElements) {
	return (Array.isArray(layerElements) ? layerElements : []).slice().sort((left, right) => {
		return _parseFiniteNumber(left ? left.getAttribute('order') : null, 0) - _parseFiniteNumber(right ? right.getAttribute('order') : null, 0);
	});
}

function _extractLayerPresentation(layerElement) {
	let svgGroup = _getLayerSVGGroup(layerElement);
	if ( !(svgGroup instanceof Element) ) return null;

	let fillColor = _parseHexColor(String(svgGroup.getAttribute('fill') || '').trim()) || {red: 0, green: 0, blue: 0};
	let opacity = _parseFiniteNumber(svgGroup.getAttribute('opacity') || svgGroup.getAttribute('fill-opacity'), 1);
	let polygonModels = [];
	let customPolygons = [];

	for ( let shapeElement of Array.from(svgGroup.getElementsByTagName('*')) ) {
		let shapeName = _getNodeName(shapeElement);
		if ( shapeName === 'polygon' ) {
			let polygonModel = _serializeSVGPolygonElement(shapeElement);
			if ( !polygonModel ) continue;
			polygonModels.push(polygonModel);
			if ( polygonModel.startsWith('U;') ) customPolygons.push(polygonModel);
			continue;
		}
		if ( shapeName === 'rect' ) {
			let polygonModel = _serializeSVGRectElement(shapeElement);
			if ( polygonModel ) polygonModels.push(polygonModel);
			continue;
		}
		if ( shapeName === 'path' ) {
			for ( let polygonModel of _extractPathPolygonModels(shapeElement.getAttribute('d') || '') ) {
				polygonModels.push(polygonModel);
			}
		}
	}

	return {
		red: fillColor.red,
		green: fillColor.green,
		blue: fillColor.blue,
		opacity: opacity,
		polygons: polygonModels.join('|'),
		customPolygons: customPolygons
	};
}

function _getLayerSVGGroup(layerElement) {
	let groups = _getElementsByName(layerElement, 'g');
	return groups.length > 0 ? groups[0] : null;
}

function _serializeSVGPolygonElement(polygonElement) {
	let pointPairs = _extractCoordinatePairs(polygonElement ? polygonElement.getAttribute('points') || '' : '');
	if ( pointPairs.length < 3 ) return null;
	let polygonType = String(polygonElement.getAttribute('type') || '').toLowerCase() === 'custom' ? 'U' : 'F';
	return _serializeLayerPointPairs(polygonType, pointPairs);
}

function _serializeSVGRectElement(rectElement) {
	let x = _parseFiniteNumber(rectElement ? rectElement.getAttribute('x') : null, NaN);
	let y = _parseFiniteNumber(rectElement ? rectElement.getAttribute('y') : null, NaN);
	let width = _parseFiniteNumber(rectElement ? rectElement.getAttribute('width') : null, NaN);
	let height = _parseFiniteNumber(rectElement ? rectElement.getAttribute('height') : null, NaN);
	if ( !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) ) return null;
	if ( width <= 0 || height <= 0 ) return null;
	return _serializeLayerPointPairs('R', [
		{x: x, y: y},
		{x: x + width, y: y},
		{x: x + width, y: y + height},
		{x: x, y: y + height}
	]);
}

function _extractPathPolygonModels(pathData) {
	let models = [];
	let segments = String(pathData || '').replace(/[zZ]/g, ' ').match(/[Mm][^Mm]*/g) || [];
	if ( segments.length === 0 && String(pathData || '').trim().length > 0 ) segments = ['M ' + pathData];
	for ( let segment of segments ) {
		let pointPairs = _extractCoordinatePairs(segment);
		let polygonModel = _serializeLayerPointPairs('F', pointPairs);
		if ( polygonModel ) models.push(polygonModel);
	}
	return models;
}

function _extractCoordinatePairs(serializedCoordinates) {
	let pairs = [];
	let numbers = String(serializedCoordinates || '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || [];
	for ( let index = 0; index + 1 < numbers.length; index += 2 ) {
		let x = Number(numbers[index]);
		let y = Number(numbers[index + 1]);
		if ( !Number.isFinite(x) || !Number.isFinite(y) ) continue;
		pairs.push({x: x, y: y});
	}
	return pairs;
}

function _serializeLayerPointPairs(prefix, pointPairs) {
	let serializedPairs = [];
	for ( let pointPair of pointPairs || [] ) {
		let x = _parseFiniteNumber(pointPair && pointPair.x, NaN);
		let y = _parseFiniteNumber(pointPair && pointPair.y, NaN);
		if ( !Number.isFinite(x) || !Number.isFinite(y) ) continue;
		serializedPairs.push(_formatLayerCoordinate(x) + '#' + _formatLayerCoordinate(y));
	}
	if ( serializedPairs.length < 3 ) return null;
	return prefix + ';' + serializedPairs.join(';');
}

function _formatLayerCoordinate(value) {
	let numericValue = Number(value);
	if ( !Number.isFinite(numericValue) ) return '0';
	return String(parseFloat(numericValue.toFixed(6)));
}

function _parseHexColor(colorValue) {
	let normalized = String(colorValue || '').trim();
	if ( normalized.length === 0 ) return null;
	let rgbMatch = normalized.match(/^rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
	if ( rgbMatch ) {
		return {
			red: Number(rgbMatch[1]),
			green: Number(rgbMatch[2]),
			blue: Number(rgbMatch[3])
		};
	}
	if ( normalized.startsWith('#') ) normalized = normalized.substring(1);
	if ( !/^[0-9a-f]{6}$/i.test(normalized) ) return null;
	return {
		red: parseInt(normalized.substring(0, 2), 16),
		green: parseInt(normalized.substring(2, 4), 16),
		blue: parseInt(normalized.substring(4, 6), 16)
	};
}

function _parseFiniteNumber(value, fallback = 0) {
	let numericValue = Number(value);
	return Number.isFinite(numericValue) ? numericValue : fallback;
}

function _extractLightTableTitle(lightTableElement, project) {
	let defaultLanguage = project && project.defLang ? project.defLang.languageId : '';
	let fallbackTitle = '-';
	for ( let titleElement of _getElementsByName(lightTableElement, 'title') ) {
		let title = _normalizeWhitespace(titleElement.textContent || '');
		if ( title.length === 0 ) continue;
		let languageID = String(titleElement.getAttribute('xml:lang') || '').trim();
		if ( defaultLanguage.length > 0 && languageID === defaultLanguage ) return title;
		if ( fallbackTitle === '-' ) fallbackTitle = title;
	}
	return fallbackTitle;
}

function _serializeImportedLightTableXML(context, lightTableElement) {
	let clonedLightTable = lightTableElement ? lightTableElement.cloneNode(true) : null;
	if ( !(clonedLightTable instanceof Element) ) return MetadataHelper.getDefaultLightTableXML();
	let rootName = String(clonedLightTable.localName || clonedLightTable.nodeName || '').toLowerCase();
	if ( rootName.indexOf(':') >= 0 ) rootName = rootName.substring(rootName.indexOf(':') + 1);
	if ( rootName !== 'lita' ) return MetadataHelper.getDefaultLightTableXML();

	let sourceId = _getElementSourceId(lightTableElement);
	if ( sourceId.length > 0 ) clonedLightTable.setAttribute('id', _getImportUUID(context, sourceId));

	let allElements = [clonedLightTable].concat(Array.from(clonedLightTable.getElementsByTagName('*')));
	for ( let element of allElements ) {
		if ( element.hasAttribute('ref') ) {
			let remappedReference = _remapLightTableReferenceValue(element.getAttribute('ref'), context.baseMap, context.uuidMap);
			if ( remappedReference !== element.getAttribute('ref') ) element.setAttribute('ref', remappedReference);
		}

		let xlinkHref = element.getAttributeNS(XLINK_XMLNS, 'href') || element.getAttribute('xlink:href') || '';
		if ( xlinkHref.length > 0 ) {
			let remappedXLinkHref = _remapLightTableHrefValue(xlinkHref, context.baseMap, context.uuidMap);
			if ( remappedXLinkHref !== xlinkHref ) element.setAttributeNS(XLINK_XMLNS, 'xlink:href', remappedXLinkHref);
		}

		let href = element.getAttribute('href') || '';
		if ( href.length > 0 ) {
			let remappedHref = _remapLightTableHrefValue(href, context.baseMap, context.uuidMap);
			if ( remappedHref !== href ) element.setAttribute('href', remappedHref);
		}
	}

	let serializer = new XMLSerializer();
	let serializedXML = serializer.serializeToString(clonedLightTable);
	if ( !serializedXML || serializedXML.trim().length === 0 ) return MetadataHelper.getDefaultLightTableXML();

	let defaultLanguage = context.project && context.project.defLang ? context.project.defLang.languageId : '';
	let fallbackTitle = _extractLightTableTitle(lightTableElement, context.project);
	let normalizedState = parseLightTableXML(serializedXML, {
		defaultLanguage: defaultLanguage,
		fallbackTitle: fallbackTitle
	});
	let recoveredAnnotation = Object.values((normalizedState.frameAnnotation && normalizedState.frameAnnotation.annotationMap) || {}).some((value) => String(value || '').trim().length > 0);
	let recoveredTitle = Object.values(normalizedState.titleMap || {}).some((value) => String(value || '').trim().length > 0);
	let recoveredContent = normalizedState.frames.length > 0
		|| recoveredAnnotation
		|| recoveredTitle
		|| (normalizedState.preservedExtraChildrenXML || []).length > 0;
	if ( !recoveredContent && serializedXML.indexOf('<frame') >= 0 ) return serializedXML;
	return serializeLightTableXML(normalizedState, {
		languages: context.project && Array.isArray(context.project.languages) ? context.project.languages : [],
		defaultLanguage: defaultLanguage,
		fallbackTitle: fallbackTitle
	});
}

function _remapLightTableReferenceValue(value, baseMap, uuidMap = null) {
	let reference = _extractReferenceValue(value);
	if ( reference.length === 0 ) return value || '';
	let base = baseMap.get(reference);
	if ( base && base.uuid ) return base.uuid;
	if ( uuidMap && uuidMap.has(reference) ) return uuidMap.get(reference);
	return value || '';
}

function _remapLightTableHrefValue(value, baseMap, uuidMap = null) {
	let normalized = String(value || '').trim();
	if ( !normalized.startsWith('#') ) return normalized;
	let reference = _extractReferenceValue(normalized);
	if ( reference.length === 0 ) return normalized;
	let base = baseMap.get(reference);
	if ( base && base.uuid ) return '#' + base.uuid;
	if ( uuidMap && uuidMap.has(reference) ) return '#' + uuidMap.get(reference);
	return normalized;
}

function _projectHasLanguage(project, languageID) {
	return !!(project && Array.isArray(project.languages) && project.languages.some((language) => language && language.languageId === languageID));
}

async function _refreshProjectContext(context) {
	let refreshedProject = await context.manager.refreshCurrentProject().catch(() => null);
	context.project = refreshedProject || (typeof context.manager.getProject === 'function' ? context.manager.getProject() : context.manager._project) || context.project;
	_rebuildTemplateFieldIndex(context);
}

function _collectUnsupportedWarnings(context) {
	if ( context.skipped.tags > 0 ) context.warnings.push(t('export.import.warning.skippedTags', {count: context.skipped.tags}));
	if ( context.skipped.layers > 0 ) context.warnings.push(t('export.import.warning.skippedLayers', {count: context.skipped.layers}));
	if ( context.skipped.lightTables > 0 ) context.warnings.push(t('export.import.warning.skippedLightTables', {count: context.skipped.lightTables}));
	if ( context.skipped.viewsWithoutAsset > 0 ) context.warnings.push(t('export.import.warning.skippedViewsWithoutAsset', {count: context.skipped.viewsWithoutAsset}));
	if ( context.skipped.remoteViews > 0 ) context.warnings.push(t('export.import.warning.skippedRemoteViews', {count: context.skipped.remoteViews}));
}

function _buildCompanionFileLookup(files) {
	let lookup = new Map();
	for ( let file of (Array.isArray(files) ? files : []) ) {
		if ( !(file instanceof File) ) continue;
		for ( let key of _buildFileLookupKeys(file.webkitRelativePath || file.name || '') ) {
			if ( !lookup.has(key) ) lookup.set(key, file);
		}
	}
	return lookup;
}

function _resolveCompanionFile(lookup, requestedPath, sourceId) {
	for ( let candidate of _buildAssetLookupCandidates(requestedPath, sourceId) ) {
		if ( lookup.has(candidate) ) return lookup.get(candidate);
	}
	return null;
}

function _buildAssetLookupCandidates(requestedPath, sourceId) {
	let candidates = _buildFileLookupKeys(requestedPath);
	let baseName = _getBaseName(requestedPath);
	if ( sourceId ) {
		candidates = candidates.concat(_buildFileLookupKeys('data/img/' + sourceId + '.jpg'));
		candidates = candidates.concat(_buildFileLookupKeys('img/' + sourceId + '.jpg'));
	}
	if ( baseName.length > 0 ) candidates.push(baseName.toLowerCase());
	return Array.from(new Set(candidates.filter((candidate) => candidate.length > 0)));
}

function _buildFileLookupKeys(path) {
	let normalized = _normalizePath(path);
	if ( normalized.length === 0 ) return [];
	let segments = normalized.split('/').filter((segment) => segment.length > 0);
	let keys = [normalized.toLowerCase()];
	for ( let index = 1; index < segments.length; index++ ) keys.push(segments.slice(index).join('/').toLowerCase());
	keys.push(segments[segments.length - 1].toLowerCase());
	return Array.from(new Set(keys));
}

function _getElementsByName(root, nodeName) {
	let matches = [];
	if ( !root ) return matches;
	let documentRoot = root instanceof Document ? root : root.ownerDocument;
	let scope = root instanceof Document ? root : root;
	for ( let element of Array.from(scope.getElementsByTagName('*')) ) {
		if ( _getNodeName(element) === String(nodeName || '').toLowerCase() ) matches.push(element);
	}
	if ( root instanceof Element && _getNodeName(root) === String(nodeName || '').toLowerCase() ) matches.unshift(root);
	return matches;
}

function _getDirectChildrenByName(element, nodeName) {
	return _getDirectElementChildren(element).filter((child) => _getNodeName(child) === String(nodeName || '').toLowerCase());
}

function _getDirectElementChildren(element) {
	return Array.from((element && element.childNodes) || []).filter((child) => child && child.nodeType === Node.ELEMENT_NODE);
}

function _getFirstElementByName(element, nodeName) {
	let matches = _getElementsByName(element, nodeName);
	return matches.length > 0 ? matches[0] : null;
}

function _getRDFDescriptions(element) {
	return _getElementsByName(element, 'description');
}

function _findFirstChildByNamespaceAndName(element, namespaceURI, localName) {
	for ( let child of _getDirectElementChildren(element) ) {
		if ( child.namespaceURI === namespaceURI && _getNodeName(child) === String(localName || '').toLowerCase() ) return child;
	}
	return null;
}

function _getDescriptionLanguage(descriptionElement, project) {
	let languageID = String(descriptionElement.getAttribute('xml:lang') || '').trim();
	if ( languageID.length > 0 ) return languageID;
	return project && project.defLang ? project.defLang.languageId : 'de';
}

function _getSingleLineTextContent(element, namespaceURI, tagName) {
	let child = _findFirstDescendantByNamespaceAndName(element, namespaceURI, tagName);
	if ( !child ) return '';
	return _normalizeWhitespace(child.textContent || '');
}

function _getMultiLineTextContent(element, namespaceURI, tagName, baseMap, uuidMap = null) {
	let child = _findFirstDescendantByNamespaceAndName(element, namespaceURI, tagName);
	if ( !child ) return '';
	return _convertRichTextXMLField(child, baseMap, uuidMap);
}

function _findFirstDescendantByNamespaceAndName(element, namespaceURI, localName) {
	for ( let child of _getElementsByName(element, localName) ) {
		if ( child.namespaceURI === namespaceURI || !namespaceURI ) return child;
	}
	return null;
}

function _getElementDirectText(element) {
	let textContent = '';
	for ( let node of Array.from((element && element.childNodes) || []) ) {
		if ( node.nodeType === Node.TEXT_NODE ) textContent += _normalizeTextNode(node.textContent || '');
		if ( node.nodeType === Node.ELEMENT_NODE && node.namespaceURI === XHTML_XMLNS && _getNodeName(node) === 'br' ) textContent += '\n';
	}
	return textContent.trim();
}

function _convertRichTextXMLField(richTextElement, baseMap, uuidMap = null) {
	let chunks = [];
	let nodes = Array.from((richTextElement && richTextElement.childNodes) || []);
	for ( let index = 0; index < nodes.length; index++ ) {
		let node = nodes[index];
		if ( node.nodeType === Node.TEXT_NODE ) {
			let text = _normalizeTextNode(node.textContent || '');
			while ( index + 1 < nodes.length ) {
				let nextNode = nodes[index + 1];
				if ( nextNode.nodeType === Node.TEXT_NODE ) {
					text += _normalizeTextNode(nextNode.textContent || '');
					index += 1;
					continue;
				}
				if ( nextNode.nodeType === Node.ELEMENT_NODE && nextNode.namespaceURI === XHTML_XMLNS && _getNodeName(nextNode) === 'br' ) {
					text += '\n';
					index += 1;
					continue;
				}
				break;
			}
			if ( text.length > 0 ) chunks.push({mode: 'regular', text: text});
			continue;
		}

		if ( node.nodeType === Node.CDATA_SECTION_NODE ) {
			chunks.push({mode: 'literal', text: node.nodeValue || ''});
			continue;
		}

		if ( node.nodeType !== Node.ELEMENT_NODE ) continue;
		let nodeName = _getNodeName(node);
		if ( node.namespaceURI === XHTML_XMLNS && nodeName === 'b' ) chunks.push({mode: 'bold', text: _getElementDirectText(node)});
		else if ( node.namespaceURI === XHTML_XMLNS && nodeName === 'i' ) chunks.push({mode: 'italic', text: _getElementDirectText(node)});
		else if ( node.namespaceURI === XHTML_XMLNS && nodeName === 'u' ) chunks.push({mode: 'underline', text: _getElementDirectText(node)});
		else if ( node.namespaceURI === XHTML_XMLNS && nodeName === 'sup' ) chunks.push({mode: 'superscript', text: _getElementDirectText(node)});
		else if ( node.namespaceURI === XHTML_XMLNS && nodeName === 'sub' ) chunks.push({mode: 'subscript', text: _getElementDirectText(node)});
		else if ( node.namespaceURI === XHTML_XMLNS && nodeName === 'br' ) chunks.push({mode: 'regular', text: '\n'});
		else if ( node.namespaceURI !== XHTML_XMLNS && nodeName === 'link' ) {
			let href = _remapReferenceHref(node.getAttributeNS(XLINK_XMLNS, 'href') || node.getAttribute('xlink:href') || '', baseMap, uuidMap);
			chunks.push({mode: 'link', ref: href, text: _getElementDirectText(node)});
		} else {
			let serializer = new XMLSerializer();
			chunks.push({mode: 'literal', text: serializer.serializeToString(node)});
		}
	}

	return serializeLegacyRichTextChunks(chunks.filter((chunk) => chunk && typeof chunk.text === 'string' && chunk.text.length > 0));
}

function _remapReferenceHref(href, baseMap, uuidMap = null) {
	let reference = _extractReferenceValue(href);
	if ( reference.length === 0 ) return href || '';
	let base = baseMap.get(reference);
	if ( base && base.uuid ) return '#' + base.uuid;
	if ( uuidMap && uuidMap.has(reference) ) return '#' + uuidMap.get(reference);
	return href || '';
}

function _extractReferenceValue(value) {
	let normalized = String(value || '').trim();
	if ( normalized.startsWith('#') ) normalized = normalized.substring(1);
	while ( normalized.endsWith('/') ) normalized = normalized.substring(0, normalized.length - 1);
	if ( normalized.indexOf('/') >= 0 ) normalized = normalized.substring(normalized.lastIndexOf('/') + 1);
	return normalized.trim();
}

function _getElementSourceId(element) {
	return String(element && element.getAttribute ? element.getAttribute('id') : '').trim();
}

function _getNodeName(node) {
	let nodeName = node && (node.localName || node.nodeName || '') || '';
	if ( nodeName.indexOf(':') >= 0 ) nodeName = nodeName.split(':').pop();
	return nodeName.toLowerCase();
}

function _isUUID(value) {
	return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || '').trim());
}

function _normalizeWhitespace(value) {
	return String(value || '').replace(/\s+/g, ' ').trim();
}

function _normalizeTextNode(value) {
	let text = String(value || '');
	text = text.replace(/[ ]*[\t\n]+[\t\n ]*$/g, '');
	text = text.replace(/[ ]*[\t\n]+[\t\n ]*/g, ' ');
	return text;
}

function _normalizePath(path) {
	return String(path || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\//, '').trim();
}

function _getBaseName(path) {
	let normalized = _normalizePath(path);
	if ( normalized.length === 0 ) return '';
	let segments = normalized.split('/');
	return segments[segments.length - 1] || '';
}

function _elementContainsMarkup(element) {
	return _getDirectElementChildren(element).length > 0 || Array.from((element && element.childNodes) || []).some((node) => node.nodeType === Node.CDATA_SECTION_NODE);
}

async function _reportProgress(callback, message) {
	if ( typeof callback === 'function' ) callback(message);
	await Promise.resolve();
}
