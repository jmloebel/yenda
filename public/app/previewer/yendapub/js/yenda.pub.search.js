// Offline packages supply this same dependency in a Blob worker; HTTP/preview
// workers continue to load the bundled library relative to this script.
if (typeof elasticlunr === 'undefined') importScripts('libs/elasticlunr.min.js');
var data = null;

function getMDValue(record, key, richtext = false, astext = false) {
		var value = null;
		if ( record.contents ) record.contents.forEach(function(md) { if ( md.key && md.key == key ) value = md.value; });
		if ( value && richtext ) {
			if (value == '') return '';
			if ( !astext ) value = value.replace(/(?:\r\n|\r|\n)/g, '<br>');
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
					parsedvalue += '<u>'+chunks.shift()+'<u>';
					break;
				case 'subscript':
					parsedvalue += '<sub>'+chunks.shift()+'<sub>';
					break;
				case 'superscript':
					parsedvalue += '<sup>'+chunks.shift()+'<sup>';
					break;
				case 'literal':
					var literal = chunks.shift();
					// TODO parse literal
					parsedvalue += literal;
					break;
				default:
					var link = chunk.split(':')[1];
//					if ( link.startsWith('#') ) link = link.substring(1);
					var linkelement = '<a href="'+link+'">'+chunks.shift()+'</a>';
					parsedvalue += linkelement;
				}
			}
			value = parsedvalue;
		}
		if ( value != null ) value = value.trim();
		return value;
	}




self.addEventListener("message", function(e) {
	data = e.data;
	
	// setup search index
	data.search = {};
	data.search.en = elasticlunr(function (){});
	data.languages.forEach(function(lang) { data.search[lang] = elasticlunr(function () {
		this.setRef('id');
		this.addField('title');
		this.addField('source');
		this.addField('annotation');
		this.addField('content');
		this.addField('base');
		this.saveDocument(false);
	}); });
	Object.keys(data.templates).forEach(function(templatekey) {
		var template = data.templates[templatekey];
		if ( template.namespacePrefix != 'HIBase' ) template.entries.forEach(function(entry) {
			data.languages.forEach(function(lang) { data.search[lang].addField(template.namespacePrefix+'.'+entry.tagname); });
		});
	});
	
	// setup data index
	Object.keys(data.items).forEach(function(key) {
		var item = data.items[key];
		if ( item.base  == 'YLObject' ) item.views.forEach(function (view) {
			data.items[view.uuid] = view;
			if ( view.base && view.base == "YLView" ) view.layers.forEach(function (layer) { data.items[layer.uuid] = layer; });
		});
	});
	data.groups.forEach(function(group) { data.items[group.uuid] = group; });
	
	// build search index
	Object.keys(data.items).forEach(function(itemkey) {
		var item = data.items[itemkey];
		item.metadata.forEach(function(mditem) {
			if ( !data.search[mditem.language] ) return;
			var titlekey = 'HIBase.title';
			var sourcekey = null;
			var annotationkey = 'HIBase.comment';
			var contentkey = 'HIBase.content';
			switch (item.base) {
				// TODO light tables
				case 'YLText':
					annotationkey = null;
					break;
				case 'YLInscription':
					titlekey = null;
					annotationkey = null;
					break;
				case 'YLGroup':
				case 'YLObject':
				case 'YLLayer':
				case 'YLURL':
					contentkey = null;
					break;
				case 'YLView':
					contentkey = null;
					sourcekey = 'HIBase.source';
					break;
			}
			var doc = {id:item.id};
			if ( item.base == 'YLObject' ) {
				Object.keys(data.templates).forEach(function(templatekey) {
					var template = data.templates[templatekey];
					if ( template.namespacePrefix == 'HIBase' ) return;
					template.entries.forEach(function(entry) {
						var value = getMDValue(mditem, template.namespacePrefix+'.'+entry.tagname , entry.richtext);
						if ( value ) doc[template.namespacePrefix+'.'+entry.tagname] = value;
					});
				});
			}
			if ( titlekey ) doc.title = getMDValue(mditem, titlekey, false);
			// Objects can have several titles; the Title filter finds them by any of these.
			if ( item.base == 'YLObject' ) doc.title = [data.objectTitleKey, 'dc.title', 'HIBase.title'].map(function(key) {
				return key ? getMDValue(mditem, key, false) : null;
			}).filter(function(title, index, titles) { return title && titles.indexOf(title) === index; }).join(' ') || null;
			if ( sourcekey ) doc.source = getMDValue(mditem, sourcekey, false);
			if ( annotationkey ) doc.annotation = getMDValue(mditem, annotationkey, true);
			if ( contentkey ) doc.content = getMDValue(mditem, contentkey, true);
			data.search[mditem.language].addDoc(doc);
		});
	});
	console.log('Yenda::Publication:index created');
	var store = {};
	data.languages.forEach(function(lang) {
		store[lang] = data.search[lang].toJSON();
	});
	self.postMessage({store:store});
	
	
});

/*
var blob = new Blob([YendaPub.findItem.toString()], { type: "text/javascript" })

var blob = new Blob(["var elasticlunr="+elasticlunr.toString()+';var builder='+YendaPub._workerBuildSearchIndex.toString()+';self.addEventListener("message", function(e) {console.log(e.data)});'], { type: "text/javascript" })





var blob = new Blob(['var xx = "lalaxxx";'], { type: "text/javascript" })
*/
