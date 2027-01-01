import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import {
	editorDOMToLegacyRichTextModel,
	editorHTMLToLegacyRichTextModel,
	getLegacyRichTextModeAtNode,
	getLegacyRichTextRangeMode,
	legacyRichTextModelToEditorHTML,
	parseLegacyRichTextModel,
	serializeLegacyRichTextChunks
} from '../../public/js/util/LegacyRichTextCodec.js';

const fixtures = JSON.parse(await readFile(new URL('../fixtures/legacy-rich-text.json', import.meta.url), 'utf8'));

function text(value) {
	return {nodeType: 3, nodeValue: value, textContent: value};
}

function element(tagName, children=[], attributes={}) {
	let node = {
		nodeType: 1,
		tagName: tagName.toUpperCase(),
		childNodes: children,
		getAttribute(name) {
			return Object.hasOwn(attributes, name) ? attributes[name] : null;
		}
	};
	for ( let child of children ) child.parentNode = node;
	return node;
}

function fragment(children=[]) {
	return {nodeType: 11, childNodes: children};
}

test('golden legacy models parse and serialize without data loss', () => {
	for ( let fixture of fixtures ) {
		assert.deepEqual(parseLegacyRichTextModel(fixture.model), fixture.chunks, fixture.name);
		assert.equal(serializeLegacyRichTextChunks(fixture.chunks), fixture.model, fixture.name);
	}
});

test('editor HTML safely represents every persisted mode', () => {
	let fixture = fixtures.find((entry) => entry.name === 'all legacy presentation modes');
	let html = legacyRichTextModelToEditorHTML(fixture.model);

	assert.match(html, /<b>fett<\/b>/);
	assert.match(html, /<i>kursiv<\/i>/);
	assert.match(html, /<u>unterstrichen<\/u>/);
	assert.match(html, /<sub>tief<\/sub>/);
	assert.match(html, /<sup>hoch<\/sup>/);
	assert.match(html, /data-yenda-richtext-mode="literal"/);
	assert.match(html, /&lt;xml&gt;&amp;literal&lt;\/xml&gt;/);
	assert.doesNotMatch(html, /<xml>/);
});

test('adjacent Java presentation chunks remain siblings rather than combinations', () => {
	let html = legacyRichTextModelToEditorHTML(
		'{#}bold{#}A{#}italic{#}B{#}underline{#}C'
	);

	assert.equal(html, '<p><b>A</b><i>B</i><u>C</u></p>');
	assert.doesNotMatch(html, /<b><i>|<i><u>/);
});

test('editor HTML keeps link identity separate from its safe editor href', () => {
	let fixture = fixtures.find((entry) => entry.name === 'internal UUID link');
	let html = legacyRichTextModelToEditorHTML(fixture.model);

	assert.match(html, /href="PeTAL:\/\/123e4567-e89b-12d3-a456-426614174000"/);
	assert.match(html, /data-yenda-link-target="123e4567-e89b-12d3-a456-426614174000"/);
});

test('editor HTML escapes link attributes without changing the persisted target', () => {
	let model = '{#}link:target" onclick="alert(1){#}Link';
	let html = legacyRichTextModelToEditorHTML(model);

	assert.doesNotMatch(html, /" onclick=/);
	assert.match(html, /data-yenda-link-target="target&quot; onclick=&quot;alert\(1\)"/);
	assert.equal(serializeLegacyRichTextChunks(parseLegacyRichTextModel(model)), model);
});

test('DOM traversal preserves styles, links, literals, block newlines and delimiter escaping', () => {
	let root = fragment([
		element('p', [
			text('Ein '),
			element('strong', [text('fetter')]),
			text(' und '),
			element('a', [text('verlinkter')], {'href': 'PeTAL://target-uuid'}),
			text(' Text mit '),
			element('code', [text('{#}')])
		]),
		element('p', [
			element('span', [text('zweiter Zeile')], {'style': 'font-style: italic'})
		])
	]);

	assert.equal(
		editorDOMToLegacyRichTextModel(root),
		'{#}regular{#}Ein {#}bold{#}fetter{#}regular{#} und '
			+ '{#}link:target-uuid{#}verlinkter{#}regular{#} Text mit '
			+ '{#}literal{#}{\\#}\n{#}italic{#}zweiter Zeile'
	);
});

test('link mode takes precedence over nested presentation markup', () => {
	let root = fragment([
		element('p', [
			element('a', [element('b', [text('Linktext')])], {'data-yenda-link-target': 'V42'})
		])
	]);

	assert.equal(editorDOMToLegacyRichTextModel(root), '{#}link:V42{#}Linktext');
});

test('effective mode resolution follows the same closest-style and link precedence as serialization', () => {
	let italicText = text('styled');
	let nested = element('b', [element('i', [italicText])]);
	assert.equal(getLegacyRichTextModeAtNode(italicText, nested).mode, 'italic');

	let linkText = text('linked');
	let link = element('a', [element('b', [linkText])], {'data-yenda-link-target': 'target'});
	assert.deepEqual(getLegacyRichTextModeAtNode(linkText, link), {mode: 'link', ref: 'target'});
});

test('selection mode reports the shared Java mode and rejects mixed selections', () => {
	let boldTextA = text('A');
	let boldTextB = text('B');
	let italicText = text('C');
	let root = element('div', [
		element('b', [boldTextA]),
		element('b', [boldTextB]),
		element('i', [italicText])
	]);
	let selected = [boldTextA, boldTextB];
	root.ownerDocument = {
		createTreeWalker() {
			let index = 0;
			let nodes = [boldTextA, boldTextB, italicText];
			return {nextNode() { return nodes[index++] || null; }};
		}
	};
	let range = {
		collapsed: false,
		startContainer: boldTextA,
		intersectsNode(node) { return selected.includes(node); }
	};

	assert.equal(getLegacyRichTextRangeMode(root, range), 'bold');
	selected = [boldTextA, italicText];
	assert.equal(getLegacyRichTextRangeMode(root, range), null);
});

test('editor placeholders do not leak into literal persisted content', () => {
	let root = fragment([
		element('span', [text('\u200b\ufeff<em>literal</em>')], {
			'data-yenda-richtext-mode': 'literal',
			'data-yenda-richtext-placeholder': 'true'
		})
	]);

	assert.equal(editorDOMToLegacyRichTextModel(root), '{#}literal{#}<em>literal</em>');
});

test('browser HTML wrapper delegates through the supplied document fragment', () => {
	let root = fragment([element('p', [text('Browsertext')])]);
	let assignedHTML = null;
	let documentRef = {
		createElement(tagName) {
			assert.equal(tagName, 'template');
			return {
				content: root,
				set innerHTML(value) { assignedHTML = value; }
			};
		}
	};

	assert.equal(editorHTMLToLegacyRichTextModel('<p>Browsertext</p>', documentRef), '{#}regular{#}Browsertext');
	assert.equal(assignedHTML, '<p>Browsertext</p>');
});

test('unknown legacy chunk keys follow the Java fallback to regular text', () => {
	assert.deepEqual(parseLegacyRichTextModel('{#}future-style{#}Inhalt'), [
		{mode: 'regular', text: 'Inhalt', ref: ''}
	]);
});
