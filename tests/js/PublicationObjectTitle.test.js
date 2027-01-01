import assert from 'node:assert/strict';
import test from 'node:test';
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
