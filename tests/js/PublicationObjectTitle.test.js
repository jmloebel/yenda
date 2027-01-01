import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {publicationDOM} from './helpers/publication-dom.js';

function objectWith(contents) {
	return {
		id: 20, uuid: 'object-20', base: 'YLObject', views: [], refs: [],
		metadata: Object.entries(contents).map(([language, values]) => ({
			language, contents: Object.entries(values).map(([key, value]) => ({key, value}))
		}))
	};
}

function openPublication(t, object, objectTitleKey) {
	let dom = publicationDOM('<div id="yendapub-titlebar"></div><div id="yendapub-searchresults"><ul></ul></div>');
	t.after(() => dom.window.close());
	let {YendaPub} = dom.window;
	YendaPub.t = (key) => key;
	YendaPub.tp = (key) => key;
	let search = {search: () => [{ref: object.uuid}]};
	YendaPub.data = {objectTitleKey, items: {[object.uuid]: object}, search: {en: search}};
	YendaPub.settings = Object.assign({}, YendaPub.defsettings);
	YendaPub.state = Object.assign(YendaPub.state || {}, {lang: 'en', filtersearch: false, item: object});
	return {
		window: dom.window,
		titleBar() {
			YendaPub.setTitleBar();
			return titles(dom, '#yendapub-titlebar > .yendapub-lang', 'span');
		},
		groupList() {
			dom.window.document.body.insertAdjacentHTML('beforeend', '<ul id="group">' + YendaPub.getContentsListItem(object) + '</ul>');
			return titles(dom, '#group .yendapub-lang');
		},
		searchResults() {
			YendaPub.performSearch('case');
			return titles(dom, '#yendapub-searchresults .yendapub-lang', '.yendapub-sidebaritem-header');
		}
	};
}

function titles(dom, selector, child) {
	return Array.from(dom.window.document.querySelectorAll(selector), (element) =>
		(child ? element.querySelector(child) : element).textContent.trim());
}

function assertTitles(publication, expected) {
	for ( let place of ['titleBar', 'groupList', 'searchResults'] ) assert.deepEqual(publication[place](), expected, place);
}

test('objects show their Dublin Core title when the project has no title field setting', (t) => {
	let object = objectWith({de: {'dc.title': 'Reisekoffer'}, en: {'dc.title': 'Travelling <case>'}});
	assertTitles(openPublication(t, object, null), ['Reisekoffer', 'Travelling <case>']);
});

test('the title field chosen for the project comes first and falls back per language', (t) => {
	let object = objectWith({
		de: {'dc.title': 'Reisekoffer', 'custom.name': 'Koffer 7'},
		en: {'dc.title': 'Travelling case', 'custom.name': ' '},
		fr: {'HIBase.title': 'Valise'}
	});
	assertTitles(openPublication(t, object, 'custom.name'), ['Koffer 7', 'Travelling case', 'Valise']);
});

test('objects without any title stay marked as untitled', (t) => {
	let publication = openPublication(t, objectWith({en: {'dc.type': 'Suitcase'}}), null);
	assert.deepEqual(publication.titleBar(), ['content.unnamed']);
	assert.deepEqual(publication.searchResults(), ['content.unnamed']);
});

test('other content keeps using its own title', (t) => {
	let text = Object.assign(objectWith({en: {'dc.title': 'Wrong', 'HIBase.title': 'Essay'}}), {base: 'YLText'});
	let publication = openPublication(t, text, 'dc.title');
	assert.deepEqual(publication.titleBar(), ['Essay']);
	assert.deepEqual(publication.searchResults(), ['Essay']);
});

const viewerRoot = new URL('../../public/app/previewer/yendapub/js/', import.meta.url);
const searchLibrary = readFileSync(new URL('libs/elasticlunr.min.js', viewerRoot), 'utf8');
const searchWorker = readFileSync(new URL('yenda.pub.search.js', viewerRoot), 'utf8');

// Runs the shipped search worker on exactly what the viewer posts to it.
class SearchWorker {
	postMessage(data) {
		let receive;
		runInNewContext(searchLibrary + '\n;\n' + searchWorker, {
			console: {log() {}, warn() {}},
			self: {addEventListener(type, listener) { receive = listener; }, postMessage: (reply) => this.onmessage({data: reply})}
		});
		receive({data: structuredClone(data)});
	}
	terminate() {}
}

test('the Title filter finds objects by any of their titles and nothing else', (t) => {
	let named = objectWith({en: {'custom.name': 'Koffer', 'dc.title': 'Travelling case', 'HIBase.title': 'Valise', 'dc.type': 'Luggage'}});
	let plain = Object.assign(objectWith({en: {'dc.title': 'Camera', 'dc.type': 'Valise'}}), {id: 21, uuid: 'object-21'});
	for ( let titleField of ['custom.name', null] ) {
		let {window} = openPublication(t, named, titleField);
		let {YendaPub} = window;
		window.eval(searchLibrary);
		window.Worker = SearchWorker;
		Object.assign(YendaPub.data, {
			items: {[named.uuid]: named, [plain.uuid]: plain}, groups: [], languages: ['en'], search: null,
			templates: {
				dc: {namespacePrefix: 'dc', entries: [{tagname: 'title'}, {tagname: 'type'}]},
				custom: {namespacePrefix: 'custom', entries: [{tagname: 'name'}]}
			}
		});
		YendaPub._startSearchWorker();
		YendaPub.state.filtersearch = true;
		let find = (term, field) => {
			YendaPub.performSearch(term, field);
			return Array.from(window.document.querySelectorAll('#yendapub-searchresults .yendapub-sidebaritem-header'), (element) => element.textContent);
		};
		let shown = titleField ? 'Koffer' : 'Travelling case';
		for ( let term of ['travelling', 'valise'] ) assert.deepEqual(find(term, 'title'), [shown], term);
		if ( titleField ) assert.deepEqual(find('koffer', 'title'), [shown]);
		assert.deepEqual(find('camera', 'title'), ['Camera']);
		assert.deepEqual(find('luggage', 'title'), []);
		assert.deepEqual(find('luggage', 'dc.type'), [shown]);
	}
});
