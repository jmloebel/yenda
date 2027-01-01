import assert from 'node:assert/strict';
import test from 'node:test';
import {runSearchWorker} from './helpers/publication-search.js';

const formatted = '{#}regular{#}Bronze vessel from {#}bold{#}Corinth{#}regular{#} harbour\nDated {#}italic{#}early{#}regular{#},\r\n'
	+ 'see {#}underline{#}Payne{#}regular{#} and {#}link:0b9a7c1e-1111-4222-8333-444455556666{#}Amphora{#}regular{#}. Mono{#}bold{#}chrome{#}regular{#} '
	+ 'clay{#}superscript{#}2{#}regular{#} {#}literal{#}<spelling>Korinthos</spelling>{#}regular{#} last';
const words = ['bronze', 'vessel', 'corinth', 'harbour', 'dated', 'early', 'payne', 'amphora', 'monochrome', 'clay2', 'korinthos', 'last'];
const markup = ['regular', 'undefined', 'href', 'spelling', '0b9a7c1e'];

function indexOf(base, key, value, templates = {}) {
	return runSearchWorker({
		items: {item: {id: 7, base, views: [], metadata: [{language: 'en', contents: [{key, value}]}]}},
		groups: [], languages: ['en'], templates
	}).load('en');
}

function found(index, terms, options = {}) {
	return terms.filter((term) => index.search(term, options).length > 0);
}

const custom = {custom: {namespacePrefix: 'custom', entries: [{tagname: 'note', richText: true}, {tagname: 'code', richText: false}]}};

test('search finds every word of formatted texts, annotations and object fields, but no formatting', () => {
	for ( let [base, key, templates] of [
		['YLText', 'HIBase.content'], ['YLInscription', 'HIBase.content'], ['YLLayer', 'HIBase.comment'],
		['YLGroup', 'HIBase.comment'], ['YLObject', 'custom.note', custom]
	] ) {
		let index = indexOf(base, key, formatted, templates);
		assert.deepEqual(found(index, words), words, base);
		assert.deepEqual(found(index, markup), [], base);
	}
});

test('search finds text stored without formatting marks and leaves plain fields unchanged', () => {
	assert.deepEqual(found(indexOf('YLText', 'HIBase.content', 'Amphora from\nCorinth'), ['amphora', 'corinth', 'undefined']), ['amphora', 'corinth']);
	assert.deepEqual(found(indexOf('YLObject', 'custom.code', 'Inv. 1910/22', custom), ['1910/22']), ['1910/22']);
});
