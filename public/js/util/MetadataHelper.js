import YLURL from '../model/YLURL.js';
import YLObject from '../model/YLObject.js';
import YLLanguage from '../model/YLLanguage.js';
import YLFlexMetadataTemplate from '../model/YLFlexMetadataTemplate.js';
import YLFlexMetadataSet from '../model/YLFlexMetadataSet.js';
import {t, tp} from './Localization.js';

/**
 * @author Jens-Martin Loebel
 */
export default class MetadataHelper {

	static resolveMetadataRecords(base) {
		let records = [];
		if (!(base instanceof YLURL)) records = base.metadata;
		return records;
	}

	static getDefaultMetadataRecord(base, language) {
		let record = null;
		if (base == null || language == null) return record;
		if ( language instanceof YLLanguage ) language = language.languageId;
		let metadata = (base instanceof Array) ? base : base.metadata;

		record = metadata.find(md => md.language === language);

		return record;
	}

	static findValue(template, key, record, language) {
		if ( template instanceof YLFlexMetadataTemplate ) template = template.namespacePrefix;
		if ( language ) record = record.find(md => md.language === language);
		let value = null;
		if (record == null) return value;

		value = record.contents.find(content => content.key === template+'.'+key);
		if ( value ) return value.value;

		return null;
	}

	static getObjectTitle(project, object, language) {
		let title = null;
		if ( !project || !object || !(object instanceof YLObject) ) return title;
		if ( language instanceof YLLanguage ) language = language.languageId;
		let objTitleField = MetadataHelper.findPreferenceValue(project, "admin.preview.objectTitleField");
		if ( objTitleField == null || objTitleField.length == 0 ) objTitleField = 'dc.title';
		title = MetadataHelper.findValue(objTitleField.split('.')[0], objTitleField.split('.')[1], object.metadata, language );

		return title;
	}

    static getProjectTitle(project, language=null) {
        if ( !project ) return null;
        if ( language instanceof YLLanguage ) language = language.languageId;
        if ( language == null && project.defLang ) language = project.defLang.languageId;

        if ( project.metadata instanceof Array ) {
            if ( language != null ) {
                let localized = project.metadata.find((metadata) => metadata && metadata.lang === language && metadata.title != null && metadata.title.trim().length > 0);
                if ( localized ) return localized.title;
            }
            let fallback = project.metadata.find((metadata) => metadata && metadata.title != null && metadata.title.trim().length > 0);
            if ( fallback ) return fallback.title;
        }

        return 'Unbenanntes Projekt (P'+project.id+')';
    }

    static getDefaultLightTableXML(uuid = '', timestamp = '') {
        let normalizedUUID = MetadataHelper._escapeXMLAttribute(String(uuid || '').trim());
        let normalizedTimestamp = '';
        let numericTimestamp = Number(timestamp);
        if ( (!Number.isFinite(numericTimestamp) || numericTimestamp <= 0) && typeof timestamp === 'string' && timestamp.trim().length > 0 ) {
            numericTimestamp = Date.parse(timestamp);
        }
        if ( Number.isFinite(numericTimestamp) && numericTimestamp > 0 ) {
            let date = new Date(numericTimestamp);
            if ( Number.isFinite(date.getTime()) ) normalizedTimestamp = date.toISOString();
        }

        return '<lita id="' + normalizedUUID + '" timestamp="' + normalizedTimestamp + '"><title xml:lang=""></title></lita>';
    }

    static _escapeXMLAttribute(value) {
        return String(value || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }


	static setValue(template, key, value, record, language) {
		if ( template instanceof YLFlexMetadataTemplate ) template = template.namespacePrefix;
		if ( language ) record = record.find(md => md.language === language);
		for (let kvPair of record.contents ) {
			if (kvPair.key == (template+'.'+key) ) {
				kvPair.value = value;
				return true;
			}
		}
		return false;
	}

	static richTextToHTML(value, asline=false, nolink=false) {
		if ( !value ) value = '';
		if (value == '') return '';
		if ( !asline ) value = value.replace(/(?:\r\n|\r|\n)/g, '<br>');
		value = value.trim();
		while ( value.endsWith('<br>') ) value = value.substring(0,value.length-4);
		var chunks = value.split('{#}');
		var parsedvalue = '';
		while ( chunks.length > 0 ) {
			var chunk = chunks.shift();
			if ( chunk.length == 0 ) continue;
			switch (chunk) {
			case 'regular':
				parsedvalue += chunks.shift();
				break;
			case 'bold':
				parsedvalue += '<b>'+chunks.shift()+'</b>';
				break;
			case 'italic':
				parsedvalue += '<i>'+chunks.shift()+'</i>';
				break;
			case 'underline':
				parsedvalue += '<u>'+chunks.shift()+'</u>';
				break;
			case 'subscript':
				parsedvalue += '<sub>'+chunks.shift()+'</sub>';
				break;
			case 'superscript':
				parsedvalue += '<sup>'+chunks.shift()+'</sup>';
				break;
			case 'literal':
				var literal = chunks.shift();
				parsedvalue += '<pre>'+literal+'</pre>';
				break;
			default:
				var link = chunk.split(':')[1];
				if ( nolink ) link = 'javascript:void(0);';
				var linkelement = ' <a href="'+link+'">'+chunks.shift()+'</a>';
				parsedvalue += linkelement;
			}
		}
		return parsedvalue;
	}

    static getTemplateDisplayName(template, guiLang='de') {
        if ( !template || !(template instanceof YLFlexMetadataTemplate) ) return '';

        let languageID = typeof guiLang === 'string' && guiLang.length > 0 ? guiLang.substring(0, 2).toLowerCase() : 'de';
        let prefix = String(template.namespacePrefix || '').toLowerCase();

        if ( prefix === 'hiinternal' ) return languageID === 'en' ? 'Basic Object Metadata' : 'Stammdaten';
        if ( prefix === 'dc' ) return 'Dublin Core Legacy Set';
        if ( prefix === 'cdwalite' ) return 'CDWA Lite';
        if ( prefix === 'vra4' ) return 'VRA Core 4';
        if ( prefix === 'vra4hdlbg' ) return languageID === 'en' ? 'VRA Core 4 (extended)' : 'VRA Core 4 (erweitert)';
        if ( prefix === 'hiclassic' ) return 'HyperImage Classic';
        if ( prefix === 'custom' ) return languageID === 'en' ? 'Custom Template (editable)' : 'Custom Template (bearbeitbar)';

        return template.namespacePrefix || '';
    }

    static getTemplateKeyDisplayName(template, keySet, guiLang) {
        let displayName = '';
        let languageID = typeof guiLang === 'string' && guiLang.length > 0 ? guiLang.substring(0, 2).toLowerCase() : 'de';
        if ( !template || !(template instanceof YLFlexMetadataTemplate) || !keySet ) return displayName;
        if ( typeof(keySet) === 'string' ) for ( let set of template.entries ) if ( set.tagname == keySet ) keySet = set;
        if ( !(keySet instanceof YLFlexMetadataSet) ) return displayName;

		// if no display name can be found use the tag name
		displayName = keySet.tagname;

		// check known sets if possible
		if ( template.namespacePrefix == 'HIInternal' ) {
            if ( languageID == 'de' ) {
                if ( keySet.tagname == 'catchall' ) displayName = 'Zusatz';
                if ( keySet.tagname == 'note' ) displayName = 'Notiz';
            } else if ( languageID == 'en' ) {
                if ( keySet.tagname == 'catchall' ) displayName = 'Additional Information';
                if ( keySet.tagname == 'note' ) displayName = 'Note';
            }
		} else {
			// search for correct display name
			for (let name of keySet.displayNames ) {
                if (name.language == languageID ) displayName = name.displayName;
			}
		}

		return displayName;
	}

	static findPreference(project, key) {
		return project.preferences.find(pref => pref.key === key);
	}

	static findPreferenceValue(project, key) {
		let pref = project.preferences.find(pref => pref.key === key);
		if ( pref ) return pref.value;
		return null;
	}

    static _createTemplateEntry(tagname, richText, displayNames) {
        return new YLFlexMetadataSet({
            id: null,
            tagname: tagname,
            richText: !!richText,
            displayNames: (displayNames || []).map((entry) => ({
                id: null,
                language: entry.language,
                displayName: entry.displayName
            }))
        });
    }

    static _createTemplateBlueprint(namespacePrefix, namespaceURI, namespaceURL, entries) {
        return new YLFlexMetadataTemplate({
            id: null,
            namespacePrefix: namespacePrefix,
            namespaceURI: namespaceURI,
            namespaceURL: namespaceURL,
            sortOrder: '',
            entries: (entries || []).map((entry) => entry && entry.model ? entry.model : entry)
        });
    }

    static _cloneTemplateBlueprint(template, richTextOverride = null) {
        if ( !(template instanceof YLFlexMetadataTemplate) ) return null;
        return MetadataHelper._createTemplateBlueprint(
            template.namespacePrefix,
            template.namespaceURI,
            template.namespaceURL,
            (template.entries || []).map((entry) => MetadataHelper._createTemplateEntry(
                entry.tagname,
                richTextOverride == null ? !!entry.richText : !!richTextOverride,
                (entry.displayNames || []).map((name) => ({language: name.language, displayName: name.displayName}))
            ))
        );
    }

    static getVRACore4TemplateBlueprint() {
        let entries = [
            {tagname: 'work', labels: {en: 'Work', de: 'Werk'}},
            {tagname: 'agent', labels: {en: 'Agent', de: 'Agent'}},
            {tagname: 'culturalContext', labels: {en: 'Cultural Context', de: 'Kultureller Kontext'}},
            {tagname: 'date', labels: {en: 'Date', de: 'Datum'}},
            {tagname: 'description', labels: {en: 'Description', de: 'Beschreibung'}},
            {tagname: 'location', labels: {en: 'Location', de: 'Ort'}},
            {tagname: 'material', labels: {en: 'Material', de: 'Material'}},
            {tagname: 'measurements', labels: {en: 'Measurements', de: 'Maße'}},
            {tagname: 'relation', labels: {en: 'Relation', de: 'Beziehung'}},
            {tagname: 'rights', labels: {en: 'Rights', de: 'Rechte'}},
            {tagname: 'source', labels: {en: 'Source', de: 'Quelle'}},
            {tagname: 'stateEdition', labels: {en: 'State / Edition', de: 'Zustand / Edition'}},
            {tagname: 'stylePeriod', labels: {en: 'Style / Period', de: 'Stil / Periode'}},
            {tagname: 'subject', labels: {en: 'Subject', de: 'Thema / Gegenstand'}},
            {tagname: 'technique', labels: {en: 'Technique', de: 'Technik / Methode'}},
            {tagname: 'textref', labels: {en: 'Text Ref', de: 'Text Ref'}},
            {tagname: 'title', labels: {en: 'Title', de: 'Titel'}},
            {tagname: 'worktype', labels: {en: 'Work Type', de: 'Werkart'}}
        ].map((entry) => MetadataHelper._createTemplateEntry(entry.tagname, true, [
            {language: 'en', displayName: entry.labels.en},
            {language: 'de', displayName: entry.labels.de}
        ]));

        return MetadataHelper._createTemplateBlueprint('vra4', 'http://www.vraweb.org/vracore4.htm', 'http://www.vraweb.org/vracore4.htm', entries);
    }

    static getVRACore4HdlbgExtTemplateBlueprint() {
        let baseTemplate = MetadataHelper._cloneTemplateBlueprint(MetadataHelper.getVRACore4TemplateBlueprint(), true);
        let entries = baseTemplate ? baseTemplate.entries.slice() : [];
        entries.push(MetadataHelper._createTemplateEntry('extension', true, [
            {language: 'en', displayName: 'Extension'},
            {language: 'de', displayName: 'Erweiterung'}
        ]));
        return MetadataHelper._createTemplateBlueprint('vra4hdlbg', 'http://www.vraweb.org/vracore4.htm', 'http://www.vraweb.org/vracore4.htm', entries);
    }

    static getDCTemplateBlueprint() {
        let entries = [
            ['contributor', 'Mitwirkende / Mitwirkender', 'contributor'],
            ['coverage', 'Geltungsbereich', 'coverage'],
            ['creator', 'Urheberin / Urheber', 'creator'],
            ['date', 'Zeitangabe', 'date'],
            ['description', 'Beschreibung', 'description'],
            ['format', 'Format', 'format'],
            ['identifier', 'Identifikator', 'identifier'],
            ['language', 'Sprache', 'language'],
            ['publisher', 'Verlegerin / Verleger', 'publisher'],
            ['relation', 'Beziehung', 'relation'],
            ['rights', 'Rechte', 'rights'],
            ['source', 'Quelle', 'source'],
            ['subject', 'Thema', 'subject'],
            ['title', 'Titel', 'title'],
            ['type', 'Typ', 'type']
        ].map((entry) => MetadataHelper._createTemplateEntry(entry[0], false, [
            {language: 'de', displayName: entry[1]},
            {language: 'en', displayName: entry[2]}
        ]));

        return MetadataHelper._createTemplateBlueprint('dc', 'http://purl.org/dc/elements/1.1/', 'http://purl.org/dc/elements/1.1/', entries);
    }

    static getCDWALiteTemplateBlueprint() {
        let entries = [
            ['objectWorkType', 'Objekt / Typ', 'Object / Work Type'],
            ['title', 'Titel', 'Title'],
            ['displayCreator', 'Anzeigedaten des Erstellers', 'Display Creator'],
            ['nameCreator', 'Name des Erstellers', 'Name of Creator'],
            ['nationalityCreator', 'Nationalität des Erstellers', 'Nationality Creator'],
            ['vitalDatesCreator', 'Wichtige Vita-Daten des Erstellers', 'Vital Dates Creator'],
            ['roleCreator', 'Rolle des Erstellers', 'Role Creator'],
            ['displayMeasurements', 'Anzeige-Maße', 'Display Measurements'],
            ['displayMaterialsTech', 'Materialien / Methoden', 'Display Materials / Techniques'],
            ['displayCreationDate', 'Anzeige-Erstellungsdatum', 'Display Creation Date'],
            ['earliestDate', 'Anfangsdatum', 'Earliest Date'],
            ['latestDate', 'Enddatum', 'Latest Date'],
            ['locationName', 'Standort / Repository Name', 'Location / Repository Name'],
            ['workID', 'Repository Objekt ID', 'Repository Work Identification Number'],
            ['subjectTerm', 'Beschreibung / Begriffe des Werkinhaltes', 'Indexing Subject Term'],
            ['recordID', 'Lokale Datensatz ID', 'Record ID'],
            ['recordType', 'Datensatz Typ', 'Record Type']
        ].map((entry) => MetadataHelper._createTemplateEntry(entry[0], false, [
            {language: 'de', displayName: entry[1]},
            {language: 'en', displayName: entry[2]}
        ]));

        return MetadataHelper._createTemplateBlueprint('cdwalite', 'http://www.getty.edu/CDWA/CDWALite', 'http://www.getty.edu/CDWA/CDWALite/CDWALite-xsd-public-v1-1.xsd', entries);
    }

    static getCustomTemplateBlueprint() {
        return MetadataHelper._createTemplateBlueprint('custom', '', '', []);
    }

    static getTemplateBlueprintByChoice(choiceKey) {
        switch (choiceKey) {
        case 'dc':
            return MetadataHelper.getDCTemplateBlueprint();
        case 'dcRichText':
            return MetadataHelper._cloneTemplateBlueprint(MetadataHelper.getDCTemplateBlueprint(), true);
        case 'cdwa':
            return MetadataHelper.getCDWALiteTemplateBlueprint();
        case 'cdwaRichText':
            return MetadataHelper._cloneTemplateBlueprint(MetadataHelper.getCDWALiteTemplateBlueprint(), true);
        case 'vra4RichText':
            return MetadataHelper.getVRACore4TemplateBlueprint();
        case 'vra4hdlbgRichText':
            return MetadataHelper.getVRACore4HdlbgExtTemplateBlueprint();
        case 'custom':
            return MetadataHelper.getCustomTemplateBlueprint();
        default:
            return null;
        }
    }


	static getFuzzyDate(timestamp) {
		let fuzzyDate = '';

		let now = Date.now();
		let seconds = Math.floor((now-timestamp)/1000);
		let minutes = Math.floor(seconds/60);
		let hours = Math.floor(minutes/60);
		let days = Math.floor(hours/24);
		let weeks = Math.floor(days / 7);
		let months = Math.floor(days / 30);
		let years = Math.floor(days / 365);

		if ( years > 0 ) fuzzyDate = tp('time.years', years);
		else if ( months > 0 ) fuzzyDate = tp('time.months', months);
		else if ( weeks > 0 ) fuzzyDate = tp('time.weeks', weeks);
		else if ( days > 0 ) fuzzyDate = tp('time.days', days);
		else if ( hours > 0 ) fuzzyDate = tp('time.hours', hours);
		else if ( minutes > 0 ) fuzzyDate = tp('time.minutes', minutes);
		else if ( seconds > 4 ) fuzzyDate = tp('time.seconds', seconds);
		else fuzzyDate = t('notifications.now');

		return fuzzyDate;
	}

	static create_UUIDv4() {
	    let dt = new Date().getTime();
	    let uuid = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
	        var r = (dt + Math.random()*16)%16 | 0;
	        dt = Math.floor(dt/16);
	        return (c=='x' ? r :(r&0x3|0x8)).toString(16);
	    });

	    return uuid;
	}

}
