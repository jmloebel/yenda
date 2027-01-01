import YLLanguage from './YLLanguage.js';
import YLProjectMetadata from './YLProjectMetadata.js';
import YLPreference from './YLPreference.js';
import YLQuickInfo from './YLQuickInfo.js';
import YLFlexMetadataTemplate from './YLFlexMetadataTemplate.js';

/**
 * @author Jens-Martin Loebel
 */
export default class YLProject {
	constructor(model) {
		this.model = model;
		this._defLang = new YLLanguage(model.defLang);
		this._languages = model.languages.map(lang => new YLLanguage(lang));
		this._metadata = model.metadata.map(md => new YLProjectMetadata(md));
		this._preferences = model.preferences.map(pref => new YLPreference(pref));
		this._startObjectInfo = model.startObjectInfo ? new YLQuickInfo(model.startObjectInfo) : null;
		this._templates = model.templates.map(template => new YLFlexMetadataTemplate(template));
	}
	
	get id() {
		return this.model.id;
	}

	get defLang() {
		return this._defLang;
	}
	set defLang(defLang) {
		this._defLang = defLang;
	}
	
	get languages() {
		return this._languages;
	}
	set languages(languages) {
		this._languages = languages;
	}

	get quota() {
		return this.model.quota;
	}
	set quota(quota) {
		this.model.quota = quota;
	}

	get used() {
		return this.model.used;
	}
	set used(used) {
		this.model.used = used;
	}

	get views() {
		return this.model.views;
	}
	set views(views) {
		this.model.views = views;
	}

	get lastChanged() {
		return this.model.lastChanged;
	}
	set lastChanged(lastChanged) {
		this.model.lastChanged = lastChanged;
	}

	get metadata() {
		return this._metadata;
	}
	set metadata(metadata) {
		this._metadata = metadata;
	}

	get preferences() {
		return this._preferences;
	}
	set preferences(preferences) {
		this._preferences = preferences;
	}

	get startObjectInfo() {
		return this._startObjectInfo;
	}
	set startObjectInfo(startObjectInfo) {
		if ( startObjectInfo == null ) {
			this._startObjectInfo = null;
			return;
		}

		this._startObjectInfo = startObjectInfo instanceof YLQuickInfo
			? startObjectInfo
			: new YLQuickInfo(startObjectInfo.model ? startObjectInfo.model : startObjectInfo);
	}

	get templates() {
		return this._templates;
	}
	set templates(templates) {
		this._templates = templates;
	}

}
