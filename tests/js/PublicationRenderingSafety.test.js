import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {publicationDOM} from './helpers/publication-dom.js';

function fixture(t) {
	const dom = publicationDOM('<div id="yendapub-listview"></div><div id="yendapub-metadatapanel"></div><div id="yendapub-annotationpanel"></div>');
	t.after(() => dom.window.close());
	const pub = dom.window.YendaPub;
	pub.data = {templates: {}, items: {}};
	pub.settings = {objectannotation: 'HIInternal.note'};
	pub.state.lang = 'de';
	return {dom, pub, document: dom.window.document};
}

test('literal HTML remains HTML; regular chunks are text; storage is unchanged', t => {
	const {pub, document} = fixture(t);
	const stored = '{#}literal{#}<h3>Finds</h3><p><strong>Bold <em>and italic</em></strong> <u>underlined</u> H<sub>2</sub>O x<sup>2</sup></p><table><tr><td>Catalogue</td></tr></table><a href="https://example.org/item">Source</a>{#}regular{#}<not markup>\nnext';
	const record = {contents: [{key: 'HIBase.comment', value: stored}]};
	document.body.innerHTML = pub._getMDHTML(record, 'HIBase.comment', true);
	assert.equal(document.querySelector('strong em').textContent, 'and italic');
	assert.equal(document.querySelector('td').textContent, 'Catalogue');
	assert.equal(document.querySelector('a').href, 'https://example.org/item');
	assert.match(document.body.textContent, /<not markup>/);
	assert.equal(document.querySelectorAll('br').length, 1);
	assert.equal(record.contents[0].value, stored);
	assert.equal(pub._decodeRichtext('{#}literal{#}<strong>{#}italic{#}combined{#}literal{#}</strong>'), '<strong><i>combined</i></strong>');
});

test('literal HTML blocks script, event, DOM clobbering, form and active URL payloads', t => {
	const {pub, document} = fixture(t);
	const payloads = [
		'<script>alert(1)</script><img src="x" onerror="alert(1)">',
		'<svg><a xlink:href="javascript:alert(1)">x</a></svg>',
		'<math><mtext><table><mglyph><style><!--</style><img title="--><img src=x onerror=alert(1)>">',
		'<a href="java&#x09;script:alert(1)" onclick="alert(1)">link</a>',
		'<iframe srcdoc="<script>alert(1)</script>"></iframe>',
		'<form id="location"><input name="cookie" autofocus></form>',
		'<img src="data:image/svg+xml,<svg onload=alert(1)>"><p style="position:fixed;inset:0" id="yendapub-listview">text</p>',
		'<a href="javascript:alert(1)">x</a><a href="vbscript:x">x</a><img srcset="https://tracker.example/a 1x">'
	];
	for (const payload of payloads) {
		document.body.innerHTML = pub._decodeRichtext('{#}literal{#}' + payload);
		assert.equal(document.querySelector('script,svg,math,iframe,form,input,style,[id],[name],[style],[srcset]'), null, payload);
		for (const element of document.querySelectorAll('*')) for (const attribute of element.attributes) {
			assert.doesNotMatch(attribute.name, /^on/i);
			if (['href', 'src'].includes(attribute.name)) assert.doesNotMatch(attribute.value, /^(javascript|vbscript|data):/i);
		}
	}
});

test('legacy links preserve HTTPS/mailto/UUID targets and reject unsafe and incomplete chunks', t => {
	const {pub, document} = fixture(t);
	for (const target of ['https://example.org/a:b', 'mailto:research@example.org', '#31000000-0000-4000-8000-000000000001']) {
		document.body.innerHTML = pub._decodeRichtext('{#}link:' + target + '{#}<label>');
		assert.equal(document.querySelector('a').getAttribute('href'), target);
		assert.equal(document.querySelector('a').textContent, '<label>');
	}
	for (const target of ['javascript:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', '//example.org/x']) {
		assert.equal(pub._decodeRichtext('{#}link:' + target + '{#}label'), 'label');
	}
	assert.equal(pub._decodeRichtext('plain <text>'), 'plain &lt;text&gt;');
	assert.equal(pub._decodeRichtext('{#}bold'), '<b></b>');
});

test('group/sidebar, URL and template metadata sinks display hostile plain text safely', t => {
	const {pub, document} = fixture(t);
	const hostile = '<img src=x onerror="alert(1)">';
	const md = {language: 'de" onmouseover="alert(1)', contents: [{key: 'HIBase.title', value: hostile}, {key: 'HIBase.comment', value: '{#}bold{#}Befund'}]};
	document.body.append(pub._getSidebarItem(md, 'HIBase.comment', 'fas fa-folder')[0]);
	assert.equal(document.querySelector('.yendapub-sidebaritem-header').textContent, hostile);
	assert.equal(document.querySelector('img,[onmouseover]'), null);
	assert.equal(document.querySelector('.yendapub-sidebaritem-details b').textContent, 'Befund');
	pub.state.item = {base: 'YLURL', title: hostile, url: 'javascript:alert(1)', lastAccess: hostile};
	pub.setURLContent();
	assert.equal(document.querySelector('#yendapub-listview img'), null);
	assert.equal(document.querySelector('#yendapub-listview a').getAttribute('href'), '');
	pub.state.item = {base: 'YLObject', metadata: [{language: 'de', contents: [{key: 'dc.title', value: hostile}]}]};
	pub.data.templates = {dc: {namespacePrefix: 'dc', entries: [{tagname: 'title', richText: false}]}};
	pub._getDisplayName = () => hostile;
	pub.setMetadata();
	assert.equal(document.querySelector('#yendapub-metadatapanel img'), null);
	assert.equal(document.querySelector('.yendapub-mdvalue').textContent, hostile);
});

test('missing or unsupported sanitizer fails closed rather than passing HTML through', () => {
	for (const DOMPurify of [undefined, {isSupported: false, sanitize: value => value}]) {
		const context = {DOMPurify};
		runInNewContext(readFileSync(new URL('../../public/app/previewer/yendapub/js/yenda.pub.safety.js', import.meta.url), 'utf8'), context);
		assert.equal(context.YendaPubSafety.html('<b onclick="x">hello</b>'), '&lt;b onclick=&quot;x&quot;&gt;hello&lt;/b&gt;');
	}
});

test('both preview and offline publication entry points require the bundled sanitizer', () => {
	for (const entry of ['yenda.previewer.init.js', 'yendapub/js/yenda.pub.init.js']) {
		const source = readFileSync(new URL('../../public/app/previewer/' + entry, import.meta.url), 'utf8');
		assert.match(source, /"dompurify": 'purify.min'/);
		assert.match(source, /"YendaPubSafety": '..\/yenda.pub.safety'/);
	}
});
