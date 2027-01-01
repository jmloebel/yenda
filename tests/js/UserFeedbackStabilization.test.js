import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {parseHTML} from 'linkedom';
import {publicationDOM} from './helpers/publication-dom.js';

import LayerPolygonEditorView from '../../public/js/gui/views/LayerPolygonEditorView.js';
import {legacyRichTextClipboardToEditorHTML} from '../../public/js/util/LegacyRichTextCodec.js';
import {setUILocale} from '../../public/js/util/Localization.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function text(value) {
	return {nodeType: 3, nodeValue: value, textContent: value};
}

function element(tagName, children=[], attributes={}) {
	let node = {
		nodeType: 1,
		tagName: tagName.toUpperCase(),
		childNodes: children,
		getAttribute(name) { return Object.hasOwn(attributes, name) ? attributes[name] : null; }
	};
	for ( let child of children ) child.parentNode = node;
	return node;
}

function clipboard(values) {
	return {getData(type) { return values[type] || ''; }};
}

test('publication Layer tooltip content includes safe titles and decoded annotations', (t) => {
	let dom = publicationDOM();
	t.after(() => dom.window.close());
	let context = dom.window;
	let content = context.YendaPub._getLayerTooltipContent({metadata: [{
		language: 'de',
		contents: [
			{key: 'HIBase.title', value: '<Ebene>'},
			{key: 'HIBase.comment', value: '{#}bold{#}Befund{#}regular{#}\nZeile zwei'}
		]
	}]}, 'de');

	assert.equal(content, '&lt;Ebene&gt;<br><b>Befund</b><br>Zeile zwei');
	assert.equal(context.YendaPub._getLayerTooltipContent({metadata: []}, 'de'), '');
	assert.equal(context.YendaPub._getLayerTooltipContent({metadata: [{language: 'en', contents: []}]}, 'de'), '');
	assert.equal(
		context.YendaPub._normalizeLayerTooltipRichText('<spelling>sichtbar</spelling><script>verboten</script>'),
		'sichtbar'
	);

	let source = readFileSync(repositoryRoot + 'public/app/previewer/yendapub/js/yenda.pub.main.js', 'utf8');
	assert.match(source, /title: content/);
	assert.match(source, /existingTooltip\.dispose\(\)/);
	assert.match(source, /customClass: 'yendapub-layer-tooltip/);
	assert.doesNotMatch(source, /title: ' '\s*,\s*trigger: 'manual'/);
});

test('rich-text paste preserves paragraphs and only admits legacy formatting', () => {
	let root = {
		nodeType: 11,
		childNodes: [
			element('p', [text('Erster Absatz')]),
			element('p', [element('strong', [text('Zweiter Absatz')])]),
			element('script', [text('alert(1)')])
		]
	};
	let documentRef = {
		createElement() {
			return {content: root, set innerHTML(_value) {}};
		}
	};
	let html = legacyRichTextClipboardToEditorHTML(
		clipboard({'text/html': '<p>ignored by test parser</p>', 'text/plain': 'fallback'}),
		documentRef
	);
	assert.equal(html, '<p>Erster Absatz<br data-yenda-richtext-mode="regular"><b>Zweiter Absatz</b></p>');
	assert.doesNotMatch(html, /script|alert/);

	let plain = legacyRichTextClipboardToEditorHTML(clipboard({'text/plain': 'Absatz 1\r\n\r\nAbsatz 2'}), null);
	assert.equal(
		plain,
		'<p>Absatz 1<br data-yenda-richtext-mode="regular"><br data-yenda-richtext-mode="regular">Absatz 2</p>'
	);

	let controlSource = readFileSync(repositoryRoot + 'public/js/gui/YLRichTextFieldControl.js', 'utf8');
	let codecSource = readFileSync(repositoryRoot + 'public/js/util/LegacyRichTextCodec.js', 'utf8');
	assert.match(codecSource, /getData\('text\/html'\)/);
	assert.match(controlSource, /legacyRichTextClipboardToEditorHTML\(clipboardData, documentRef\)/);
	assert.match(controlSource, /event\.preventDefault\(\);\s*if \( !safeHTML \) return;/);
	assert.match(controlSource, /context\.invoke\('editor\.pasteHTML', safeHTML\)/);
});

test('every displayed editor polygon opts into direct path dragging', (context) => {
	let previousL = globalThis.L;
	context.after(() => {
		if ( previousL === undefined ) delete globalThis.L;
		else globalThis.L = previousL;
	});
	let captured = null;
	globalThis.L = {
		polygon(points, options) {
			captured = {points, options};
			return {points, options};
		}
	};
	let editor = Object.create(LayerPolygonEditorView.prototype);
	editor._registerPolygon = (polygon) => polygon;
	let layer = {red: 20, green: 40, blue: 60, opacity: 0.5};

	editor._createPolygonLayer([[1, 2], [3, 4], [5, 6]], layer, 'F');
	assert.equal(captured.options.draggable, true);
	assert.equal(captured.options.fillOpacity, 0.5);
});

test('the annotation panel heading follows the interface language', (context) => {
	context.after(() => setUILocale('de', {persist: false}));
	let button = () => ({ui: {attr() {}}});
	let editor = Object.create(LayerPolygonEditorView.prototype);
	editor._ui = {buttons: Object.fromEntries(
		['freeform', 'freehand', 'smart', 'rectangle', 'circle', 'arrow', 'isolation'].map((name) => [name, button()])
	)};
	editor._renderSmartReview = () => {};
	let headings = [];
	Object.defineProperty(editor, 'title', {set(title) { headings.push(title); }});

	for ( let locale of ['en', 'de'] ) {
		setUILocale(locale, {persist: false});
		editor.updateLanguage();
	}
	assert.deepEqual(headings, ['Annotate regions', 'Bereiche annotieren']);
});

test('selected polygons can be nudged without normalizing untouched models', () => {
	let editor = Object.create(LayerPolygonEditorView.prototype);
	editor._latLngToImagePoint = (point) => ({x: point.lng, y: point.lat});
	editor._imagePointToLatLng = (point) => ({lat: point.y, lng: point.x});
	editor._clampPolygonToImageBounds = () => {};
	let reset = 0;
	let polygon = {
		getLatLngs: () => [{lat: 10, lng: 20}, {lat: 30, lng: 40}],
		setLatLngs(value) { this.value = value; },
		redraw() {},
		editor: {reset() { reset++; }}
	};

	assert.equal(editor._movePolygonBy(polygon, 5, -2), true);
	assert.deepEqual(polygon.value, [{lat: 8, lng: 25}, {lat: 28, lng: 45}]);
	assert.equal(reset, 1);
});

test('editor maps never capture typing or caret navigation from adjacent fields', () => {
	let viewerSource = readFileSync(repositoryRoot + 'public/js/gui/LayerViewerControl.js', 'utf8');
	let polygonSource = readFileSync(repositoryRoot + 'public/js/gui/views/LayerPolygonEditorView.js', 'utf8');

	assert.match(viewerSource, /L\.map\([\s\S]*?keyboard: false,[\s\S]*?zoomControl: false,/);
	assert.match(polygonSource, /L\.map\([\s\S]*?editable: true,[\s\S]*?keyboard: false,[\s\S]*?zoomControl: false,/);
	assert.match(polygonSource, /if \(this\._isTextInputFocused\(e\)\) return;/);
	assert.match(polygonSource, /if \(target\.isContentEditable\) return true;/);
	assert.match(polygonSource, /ArrowLeft: \[-1, 0\]/);
	assert.match(polygonSource, /ArrowRight: \[1, 0\]/);

	let editor = Object.create(LayerPolygonEditorView.prototype);
	editor._ui = {panel: {is: () => true}};
	editor._hasFocus = true;
	editor._selectedPolygon = {};
	let moves = [];
	editor._canEdit = () => true;
	editor._movePolygonBy = (_polygon, x, y) => { moves.push([x, y]); return true; };
	editor._markLayerDirty = () => {};
	editor._updateSelectionOverlay = () => {};

	let prevented = 0;
	editor._handleKeyDown({
		key: 'ArrowLeft',
		target: {tagName: 'INPUT', isContentEditable: false},
		preventDefault() { prevented++; }
	});
	editor._handleKeyDown({
		key: 'ArrowRight',
		target: {tagName: 'DIV', isContentEditable: true},
		preventDefault() { prevented++; }
	});
	assert.deepEqual(moves, []);
	assert.equal(prevented, 0);

	editor._selectedPolygon = {_ylLayer: {}};
	editor._handleKeyDown({
		key: 'ArrowRight',
		target: {tagName: 'DIV', isContentEditable: false},
		shiftKey: false,
		preventDefault() { prevented++; }
	});
	assert.deepEqual(moves, [[1, 0]]);
	assert.equal(prevented, 1);
});

test('Layer properties use an accessible compact disclosure and annotation-first flex layout', () => {
	let viewSource = readFileSync(repositoryRoot + 'public/js/gui/views/LayerPropertyEditorView.js', 'utf8');
	let stylesheet = readFileSync(repositoryRoot + 'public/css/yleditor.css', 'utf8');
	let localization = readFileSync(repositoryRoot + 'public/js/util/Localization.js', 'utf8');

	assert.match(viewSource, /<details class="yllayereditor-advanced-properties">/);
	assert.match(viewSource, /<summary class="yllayereditor-advanced-summary" aria-expanded="false">/);
	assert.match(viewSource, /layers\.detailsCollapse/);
	assert.match(viewSource, /layers\.detailsExpand/);
	assert.match(stylesheet, /\.yllayereditor-metadata > \.ylmetadatacontrol > \.yltextfield-rich \{[^}]*flex: 1 1 auto;/s);
	assert.match(stylesheet, /\.yllayereditor-metadata[^}]*min-height: 0;/s);
	assert.equal((localization.match(/'layers\.presentationAndLink'/g) || []).length, 2);
});
