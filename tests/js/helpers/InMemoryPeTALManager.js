const HIBASE_FIELDS = ['title', 'comment', 'content', 'source'];

function resolveID(value) {
	if ( Number.isFinite(value) ) return value;
	if ( value && Number.isFinite(value.baseID) ) return value.baseID;
	if ( value && Number.isFinite(value.id) ) return value.id;
	return Number(value);
}

function getTypePrefix(base) {
	return {
		YLGroup: 'G',
		YLText: 'T',
		YLObject: 'O',
		YLView: 'V',
		YLInscription: 'I',
		YLLayer: 'L',
		YLLightTable: 'X',
		YLURL: 'U'
	}[base && base.base] || '';
}

async function getFileSHA256(file) {
	if ( !file || typeof file.arrayBuffer !== 'function' ) return '';
	let digest = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer());
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Stateful service double used to prove that the public PeTAL importer writes a
 * project shape which the public exporter can consume again. It intentionally
 * models the legacy service boundary instead of importing application models.
 */
export default class InMemoryPeTALManager {
	constructor({projectID = 91, serverURL = 'https://roundtrip.example/api/legacy/'} = {}) {
		this._serverURL = serverURL;
		this._nextBaseID = 1000;
		this._nextLanguageID = 1;
		this._nextTemplateID = 2;
		this._nextSetID = 200;
		this._nextDisplayNameID = 300;
		this._nextMetadataID = 400;
		this._bases = new Map();
		this._uuidIndex = new Map();
		this._groups = [];
		this._tagGroups = [];
		this._memberships = new Map();
		this._projectPolygons = [];
		this._project = {
			id: projectID,
			defLang: null,
			languages: [],
			metadata: [],
			templates: [{
				id: 1,
				namespacePrefix: 'HIBase',
				namespaceURI: 'http://hyperimage.ws/PeTAL/HIBase/2.0',
				namespaceURL: '',
				entries: []
			}],
			preferences: [
				{id: 1, key: 'groupSortOrder', value: ''},
				{id: 2, key: 'polygons', value: ''}
			],
			startObjectInfo: null
		};
	}

	_buildLegacyUrl() {
		return this._serverURL;
	}

	getLegacyAPIBaseURL() {
		return this._buildLegacyUrl();
	}

	getProject() {
		return this._project;
	}

	async refreshCurrentProject() {
		return this._project;
	}

	async addLanguageToProject(project, languageID) {
		if ( this._project.languages.some((language) => language.languageId === languageID) ) return false;
		let language = {id: this._nextLanguageID++, languageId: languageID};
		this._project.languages.push(language);
		this._project.metadata.push({lang: languageID, title: ''});
		if ( !this._project.defLang ) this._project.defLang = language;
		for ( let base of this._bases.values() ) this._ensureMetadata(base);
		return true;
	}

	async updateProjectDefaultLanguage(project, languageID) {
		let language = this._project.languages.find((entry) => entry.languageId === languageID) || null;
		if ( !language ) return false;
		this._project.defLang = language;
		return true;
	}

	async updateProjectMetadata(project, languageID, title) {
		let metadata = this._project.metadata.find((entry) => entry.lang === languageID);
		if ( !metadata ) {
			metadata = {lang: languageID, title: ''};
			this._project.metadata.push(metadata);
		}
		metadata.title = title;
		return true;
	}

	async addTemplateToProject(template) {
		if ( this._project.templates.some((entry) => entry.namespacePrefix === template.namespacePrefix) ) return false;
		let created = {
			id: this._nextTemplateID++,
			namespacePrefix: template.namespacePrefix || '',
			namespaceURI: template.namespaceURI || '',
			namespaceURL: template.namespaceURL || '',
			entries: (template.entries || []).map((entry) => this._createTemplateSet(entry))
		};
		this._project.templates.push(created);
		for ( let base of this._bases.values() ) this._ensureMetadata(base);
		return this._project;
	}

	async addSetToTemplate(templateID, tagname, richText) {
		let template = this._project.templates.find((entry) => entry.id === Number(templateID));
		if ( !template || template.entries.some((entry) => entry.tagname === tagname) ) return false;
		template.entries.push(this._createTemplateSet({tagname, richText, displayNames: []}));
		for ( let base of this._bases.values() ) this._ensureMetadata(base);
		return this._project;
	}

	async createSetDisplayName(setID, language, displayName) {
		let set = this._findTemplateSet(setID);
		if ( !set ) return false;
		set.displayNames.push({id: this._nextDisplayNameID++, language, displayName});
		return this._project;
	}

	async createGroup(uuid) {
		let group = this._registerBase({base: 'YLGroup', type: 'regular', uuid, sortOrder: ''});
		this._groups.push(group);
		this._memberships.set(group.id, []);
		return group;
	}

	async createTagGroup(uuid) {
		let group = this._registerBase({base: 'YLGroup', type: 'tag', uuid, sortOrder: ''});
		this._tagGroups.push(group);
		this._memberships.set(group.id, []);
		return group;
	}

	async getImportGroup() {
		return null;
	}

	async getTrashGroup() {
		return null;
	}

	async getGroups() {
		return this._groups;
	}

	async getTagGroups() {
		return this._tagGroups;
	}

	async createText(uuid) {
		return this._registerBase({base: 'YLText', uuid});
	}

	async createURL(url, title, lastAccess, uuid) {
		return this._registerBase({base: 'YLURL', uuid, url, title, lastAccess});
	}

	async updateURL(url) {
		return !!this._bases.get(resolveID(url));
	}

	async createObject(uuid) {
		return this._registerBase({base: 'YLObject', uuid, views: [], sortOrder: '', defaultView: null});
	}

	async createView(objectID, filename, repositoryID, file, uuid) {
		let object = this._bases.get(resolveID(objectID));
		if ( !object ) return null;
		let hash = await getFileSHA256(file);
		let view = this._registerBase({
			base: 'YLView',
			uuid,
			filename,
			repositoryID,
			mimeType: file && file.type || '',
			hash,
			width: Number(file && file.testWidth) || 0,
			height: Number(file && file.testHeight) || 0,
			layers: [],
			sortOrder: ''
		});
		object.views.push(view);
		return view;
	}

	async createInscription(objectID, uuid) {
		let object = this._bases.get(resolveID(objectID));
		if ( !object ) return null;
		let inscription = this._registerBase({base: 'YLInscription', uuid});
		object.views.push(inscription);
		return inscription;
	}

	async createLayer(viewID, red, green, blue, opacity, uuid) {
		let view = this._bases.get(resolveID(viewID));
		if ( !view ) return null;
		let layer = this._registerBase({base: 'YLLayer', uuid, red, green, blue, opacity, polygons: '', linkInfo: null});
		view.layers.push(layer);
		return layer;
	}

	async createLightTable(title, xml, uuid) {
		let timestampMatch = String(xml || '').match(/\btimestamp=["']([^"']+)["']/i);
		let timestamp = timestampMatch ? Date.parse(timestampMatch[1]) : NaN;
		return this._registerBase({
			base: 'YLLightTable',
			uuid,
			title,
			xml,
			timestamp: Number.isFinite(timestamp) ? timestamp : undefined
		});
	}

	async updateLightTable(lightTable) {
		return !!this._bases.get(resolveID(lightTable));
	}

	async getBaseElement(identifier) {
		let base = this._bases.get(resolveID(identifier));
		if ( !base && typeof identifier === 'string' ) base = this._uuidIndex.get(identifier) || null;
		if ( !base ) throw new Error('Unknown in-memory base ' + identifier);
		return base;
	}

	async getFlexMetadataRecords(baseID) {
		let base = this._bases.get(resolveID(baseID));
		return base ? this._ensureMetadata(base) : [];
	}

	async updateFlexMetadataRecords() {
		return true;
	}

	async updateContentOwner(objectID, contentID) {
		let object = this._bases.get(resolveID(objectID));
		let content = this._bases.get(resolveID(contentID));
		if ( !object || !content ) return false;
		for ( let candidate of this._bases.values() ) {
			if ( candidate.base === 'YLObject' && Array.isArray(candidate.views) ) {
				candidate.views = candidate.views.filter((entry) => entry.id !== content.id);
			}
		}
		object.views.push(content);
		return true;
	}

	async updateLayerProperties(layerID, red, green, blue, opacity, polygons) {
		let layer = this._bases.get(resolveID(layerID));
		if ( !layer ) return false;
		Object.assign(layer, {red, green, blue, opacity, polygons});
		return true;
	}

	async setDefaultView(objectID, viewID) {
		let object = this._bases.get(resolveID(objectID));
		let view = this._bases.get(resolveID(viewID));
		if ( !object || !view ) return false;
		object.defaultView = this._quickInfo(view);
		return true;
	}

	async setLayerLink(layerID, targetID) {
		let layer = this._bases.get(resolveID(layerID));
		let target = this._bases.get(resolveID(targetID));
		if ( !layer || !target ) return false;
		layer.linkInfo = this._quickInfo(target);
		return true;
	}

	async updateProjectStartElement(project, baseID) {
		let base = this._bases.get(resolveID(baseID));
		if ( !base ) return false;
		this._project.startObjectInfo = this._quickInfo(base);
		return true;
	}

	async copyToGroup(baseID, groupID) {
		let base = this._bases.get(resolveID(baseID));
		let memberships = this._memberships.get(resolveID(groupID));
		if ( !base || !memberships ) return false;
		if ( memberships.indexOf(base.id) < 0 ) memberships.push(base.id);
		return true;
	}

	async getGroupContents(groupID) {
		return (this._memberships.get(resolveID(groupID)) || [])
			.map((baseID) => this._bases.get(baseID))
			.filter(Boolean)
			.map((base) => this._quickInfo(base));
	}

	async updateProjectGroupSortOrder(sortOrder) {
		this._setPreference('groupSortOrder', sortOrder);
		return true;
	}

	async updateGroupContentSortOrder(groupID, sortOrder) {
		let group = this._bases.get(resolveID(groupID));
		if ( !group ) return false;
		group.sortOrder = sortOrder;
		return true;
	}

	async updateObjectSortOrder(objectID, sortOrder) {
		let object = this._bases.get(resolveID(objectID));
		if ( !object ) return false;
		object.sortOrder = sortOrder;
		return true;
	}

	async updateViewSortOrder(viewID, sortOrder) {
		let view = this._bases.get(resolveID(viewID));
		if ( !view ) return false;
		view.sortOrder = sortOrder;
		return true;
	}

	getProjectPolygons() {
		return this._projectPolygons.slice();
	}

	async persistProjectPolygons(polygons = this._projectPolygons) {
		this._projectPolygons = Array.from(polygons || []);
		this._setPreference('polygons', this._projectPolygons.join('|'));
		return true;
	}

	_createTemplateSet(entry) {
		return {
			id: this._nextSetID++,
			tagname: entry.tagname || '',
			richText: !!entry.richText,
			displayNames: (entry.displayNames || []).map((name) => ({
				id: this._nextDisplayNameID++,
				language: name.language || '',
				displayName: name.displayName || ''
			}))
		};
	}

	_findTemplateSet(setID) {
		for ( let template of this._project.templates ) {
			let set = (template.entries || []).find((entry) => entry.id === Number(setID));
			if ( set ) return set;
		}
		return null;
	}

	_registerBase(data) {
		let base = Object.assign({id: this._nextBaseID++, metadata: []}, data);
		this._ensureMetadata(base);
		this._bases.set(base.id, base);
		if ( base.uuid ) this._uuidIndex.set(base.uuid, base);
		return base;
	}

	_ensureMetadata(base) {
		if ( !Array.isArray(base.metadata) ) base.metadata = [];
		let metadataKeys = HIBASE_FIELDS.map((field) => 'HIBase.' + field);
		for ( let template of this._project.templates ) {
			if ( template.namespacePrefix === 'HIBase' ) continue;
			for ( let entry of (template.entries || []) ) metadataKeys.push(template.namespacePrefix + '.' + entry.tagname);
		}

		for ( let language of this._project.languages ) {
			let record = base.metadata.find((entry) => entry.language === language.languageId);
			if ( !record ) {
				record = {id: this._nextMetadataID++, language: language.languageId, contents: []};
				base.metadata.push(record);
			}
			for ( let key of metadataKeys ) {
				if ( !record.contents.some((entry) => entry.key === key) ) record.contents.push({key, value: ''});
			}
		}
		return base.metadata;
	}

	_quickInfo(base) {
		return {
			id: base.id,
			baseID: base.id,
			base: base.base,
			uuid: base.uuid,
			type: base.type,
			prefix: getTypePrefix(base)
		};
	}

	_setPreference(key, value) {
		let preference = this._project.preferences.find((entry) => entry.key === key);
		if ( preference ) preference.value = value;
		else this._project.preferences.push({id: this._project.preferences.length + 1, key, value});
	}
}
