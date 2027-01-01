import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {publicationDOM} from './helpers/publication-dom.js';

const root = new URL('../../public/app/previewer/', import.meta.url);
const metadata = title => [{language: 'de', contents: [{key: 'HIBase.title', value: title}, {key: 'HIBase.content', value: '{#}regular{#}Research text'}]}];
const textItem = () => ({id: 1, uuid: 'text-one', base: 'YLText', metadata: metadata('Research text')});
function data(start = 0, items = [textItem()]) {
	return {start, items: Object.fromEntries(items.map(item => [item.uuid, item])), groups: [], tags: {}, templates: {}, lang: 'de', languages: ['de', 'en']};
}

// Real viewer initialization and bundled Leaflet/Bootstrap in a DOM. Only the
// browser's worker transport and layout dimensions are supplied by the harness.
function fixture(t, project = data(), {hash = '', locale = 'en'} = {}) {
	const dom = publicationDOM('<div id="yenda-publication"></div>');
	const {window} = dom;
	window.console.log = () => {}; // Suppress the existing ready dump, not errors.
	for (const path of ['yenda.previewer.localization.js', 'yendapub/js/libs/bootstrap.bundle.min.js',
		'yendapub/js/libs/leaflet/leaflet.js', 'yendapub/js/libs/leaflet/plugins/custom/Leaflet.Control.Custom.js',
		'yendapub/js/libs/leaflet/plugins/sidebar/js/leaflet-sidebar.min.js']) {
		window.eval(readFileSync(new URL(path, root), 'utf8'));
	}
	Object.defineProperties(window.HTMLElement.prototype, {
		clientWidth: {get: () => 1024}, clientHeight: {get: () => 768}
	});
	window.L.Browser.svg = true; // jsdom lacks createSVGRect; Leaflet SVG itself works.
	window.Worker = class { postMessage() {} };
	window.history.replaceState(null, '', '/' + hash);
	const pub = window.YendaPub;
	pub.localization = window.YendaPubLocalization;
	pub.settings = {infopanel: 'metadata'};
	const errors = [];
	window.addEventListener('error', event => errors.push(event.error));
	t.after(() => { pub.viewer?.remove(); window.close(); assert.deepEqual(errors, []); });
	pub.init('#yenda-publication', project, locale);
	return {window, pub, document: window.document, project};
}

test('unset, deleted, unknown and malformed start references terminate in a localized usable state', t => {
	for (const start of [0, '0', null, undefined, '', 999, 'deleted-uuid', '__proto__', 'constructor']) {
		const source = data(); source.start = start;
		const {pub, project, document} = fixture(t, source);
		assert.equal(pub.state.item, null);
		assert.equal(pub.state.emptyReason, 'startUnavailable');
		assert.equal(document.querySelector('.yendapub-empty-state h2').textContent, 'No start item available');
		assert.equal(document.querySelector('.yendapub-empty-state').getAttribute('role'), 'status');
		assert.equal(pub.controls.loading.getContainer().style.display, 'none');
		assert.equal(document.querySelector('.yendapub-infopanelwrapper').style.display, 'none');
		assert.equal(project.start, start);
		for (let count = 0; count < 8; count++) document.querySelector('#yendapub-homebutton').click();
		assert.equal(document.querySelectorAll('.yendapub-empty-state').length, 1);
		const buttons = document.querySelectorAll('.yendapub-empty-actions button');
		buttons[0].click();
		assert.ok(document.querySelector('#groups').classList.contains('active'));
		assert.equal(document.activeElement, document.querySelector('#groups .leaflet-sidebar-close'));
		buttons[1].click();
		assert.equal(document.activeElement.id, 'yendapub-sidebar-searchfield');
		pub.setUILanguage('de');
		assert.equal(document.querySelector('.yendapub-empty-state h2').textContent, 'Kein Startelement verfügbar');
		pub.switchLanguage();
		assert.equal(pub.state.lang, 'en');
		assert.equal(document.querySelector('.yendapub-empty-state h2').textContent, 'Kein Startelement verfügbar');
	}
});

test('empty and groups-only projects remain usable without claiming a replacement start item', t => {
	for (const groups of [[], [{id: 5, uuid: 'empty-group', base: 'YLGroup', contents: [], metadata: metadata('Empty')} ]]) {
		const project = data(0, []); project.groups = groups;
		const {pub, document} = fixture(t, project);
		assert.equal(pub.state.emptyReason, 'emptyPublication');
		assert.match(document.querySelector('.yendapub-empty-state').textContent, /No content available yet/);
		assert.equal(document.querySelector('.yendapub-empty-actions'), null);
		document.querySelector('.leaflet-control-zoom-home').click();
		document.querySelector('#yendapub-metadatatab').click();
		assert.equal(project.start, 0);
		assert.equal(pub.state.item, null);
	}
});

test('valid numeric and UUID deep links win over a missing start and unavailable deep links fall back only once', t => {
	for (const hash of ['#1', '#text-one']) {
		const {pub, document, project} = fixture(t, data(), {hash});
		assert.equal(pub.state.item.id, 1);
		assert.equal(document.querySelector('.yendapub-empty-state'), null);
		assert.match(document.querySelector('.yendapub-textcontent').textContent, /Research text/);
		assert.equal(project.start, 0);
		assert.equal(pub.controls.loading.getContainer().style.display, 'none');
	}
	const {pub} = fixture(t, data(1), {hash: '#missing'});
	assert.equal(pub.state.item.id, 1);
	const missing = fixture(t, data(999), {hash: '#missing'});
	assert.equal(missing.pub.state.emptyReason, 'startUnavailable');
});

test('navigation recovers from the empty state and preserves the current item on broken links', t => {
	const project = data();
	project.groups = [{id: 2, uuid: 'group-two', base: 'YLGroup', contents: [1], metadata: metadata('Group')}];
	const {pub, window, document} = fixture(t, project);
	pub.displayItem(2);
	assert.equal(document.querySelector('.yendapub-empty-state'), null);
	assert.equal(pub.state.emptyReason, null);
	assert.equal(document.querySelector('.yendapub-infopanelwrapper').style.display, '');
	assert.ok(!document.querySelector('#yendapub-listview').classList.contains('yendapub-empty-with-info'));
	const textLink = document.querySelector('.yendapub-contentslist a');
	assert.equal(textLink.getAttribute('href'), '#text-one');
	window.history.replaceState(null, '', '/#text-one');
	window.dispatchEvent(new window.HashChangeEvent('hashchange'));
	assert.equal(pub.state.item.id, 1);
	pub.displayItem(null);
	pub.displayItem('unavailable');
	assert.equal(pub.state.item.id, 1);
	assert.equal(window.location.hash, '#text-one');
	assert.equal(project.start, 0);
	assert.match(document.querySelector('.yendapub-textcontent').textContent, /Research text/);
});

test('small projects with a viewless start object finish loading and retain metadata navigation', t => {
	const object = {id: 4, uuid: 'object-four', base: 'YLObject', views: [], sortOrder: '', def: 0, metadata: metadata('New object')};
	const {pub, document, project} = fixture(t, data(4, [object]));
	assert.equal(pub.state.item.id, 4);
	assert.equal(pub.state.emptyReason, 'objectWithoutView');
	assert.match(document.querySelector('.yendapub-empty-state').textContent, /no available image view/);
	assert.equal(pub.controls.loading.getContainer().style.display, 'none');
	assert.equal(document.querySelector('.yendapub-infopanelwrapper').style.display, '');
	assert.equal(project.start, 4);
	assert.equal(object.def, 0);
	assert.ok(document.querySelector('#yendapub-listview').classList.contains('yendapub-empty-with-info'));
	document.querySelector('#yendapub-metadatatab').click();
	assert.ok(!document.querySelector('#yendapub-listview').classList.contains('yendapub-empty-with-info'));
	document.querySelector('.leaflet-control-zoom-home').click();
});

function layeredFixture(t, {multiple = false, start = 6} = {}) {
	const layer = (id, x) => ({id, uuid: 'layer-' + id, base: 'YLLayer', metadata: metadata('Front region ' + id),
		polygons: `R;${x}#0.1;${x + 0.2}#0.1;${x + 0.2}#0.4;${x}#0.4`, red: 240, green: 100, blue: 0, opacity: 0.41234567, link: 0});
	const first = layer(8, 0.1), second = layer(9, 0.6);
	if (multiple) first.polygons += '|R;0.85#0.8;0.95#0.8;0.95#0.95;0.85#0.95';
	const view = {id: 7, uuid: 'front-view', base: 'YLView', width: 640, height: 400, layers: [first, second], sortOrder: '8,9', metadata: metadata('Front')};
	const back = {id: 10, uuid: 'back-view', base: 'YLView', width: 640, height: 400, layers: [], sortOrder: '', metadata: metadata('Back')};
	const object = {id: 6, uuid: 'vessel', base: 'YLObject', views: [view, back], sortOrder: '7,10', def: 7, metadata: metadata('Vessel')};
	const source = data(start, [object, textItem()]);
	const result = fixture(t, source);
	const {pub} = result;
	// Exercise actual Leaflet SVG paths and jQuery animations without image I/O.
	pub.controls.layerGroup.addTo(pub.viewer);
	return {...result, first, second, view, back, object};
}

function highlight(layer, stroke, fill) {
	assert.equal(layer.polygon.options.opacity, stroke);
	assert.equal(layer.polygon.options.fillOpacity, fill);
	const element = layer.polygon.getElement();
	if (element) {
		assert.equal(element.getAttribute('stroke-opacity'), String(stroke));
		assert.equal(element.getAttribute('fill-opacity'), String(fill));
	}
}

test('successive same-image Layer links leave only the new target highlighted, including rapid queued flashes', async t => {
	const {pub, window, first, second} = layeredFixture(t);
	pub.displayItem(first.id);
	highlight(first, 1, first.opacity);
	assert.ok(window.$(first.polygon.getElement()).queue('fx').length > 0);
	pub.displayItem(second.uuid);
	highlight(first, 0, 0);
	highlight(second, 1, second.opacity);
	assert.equal(window.$(first.polygon.getElement()).queue('fx').length, 0);
	assert.equal(first.polygon.getElement().style.opacity, '');
	for (let i = 0; i < 4; i++) {
		pub.displayItem(first.uuid); pub.displayItem(second.uuid);
	}
	await new Promise(resolve => window.setTimeout(resolve, 1650));
	highlight(first, 0, 0);
	highlight(second, 1, second.opacity);
	assert.equal(first.polygon.getElement().style.opacity, '');
});

test('Layer navigation restores show-all outlines without retaining old fills and preserves hover behavior', t => {
	const {pub, first, second, view} = layeredFixture(t);
	pub.state.allLayers = true;
	pub._highlightLayers();
	pub.displayItem(first.id); pub.displayItem(second.id);
	highlight(first, 1, 0);
	highlight(second, 1, second.opacity);
	pub.displayItem(view.uuid);
	highlight(first, 1, 0); highlight(second, 1, 0);
	first.polygon.fire('mouseover'); highlight(first, 1, first.opacity);
	first.polygon.fire('mouseout'); highlight(first, 1, 0);
	pub.state.allLayers = false; pub._highlightLayers();
	first.polygon.fire('mouseover'); highlight(first, 1, first.opacity);
	first.polygon.fire('mouseout'); highlight(first, 0, 0);
});

test('fragment navigation, View/Object links and returning from other content cannot resurrect cached Layer highlights', t => {
	const {pub, window, first, second, view, back, object} = layeredFixture(t);
	const polygons = [first.polygons, second.polygons], opacity = first.opacity;
	pub.displayItem(first.id);
	window.history.replaceState(null, '', '/#' + second.uuid);
	window.dispatchEvent(new window.HashChangeEvent('hashchange'));
	highlight(first, 0, 0); highlight(second, 1, second.opacity);
	pub.displayItem('missing-layer'); // Failed navigation must keep the current focus.
	highlight(second, 1, second.opacity);
	pub.displayItem(object.id); highlight(first, 0, 0); highlight(second, 0, 0);
	for (const destination of [back.id, 1, view.id]) {
		pub.displayItem(first.id);
		pub.displayItem(destination);
		highlight(first, 0, 0);
		pub.displayItem(second.id);
		highlight(first, 0, 0); highlight(second, 1, second.opacity);
	}
	assert.deepEqual([first.polygons, second.polygons], polygons);
	assert.equal(first.opacity, opacity);
});

function focusPanels({pub, document}, {left = 280, right = 260} = {}) {
	const rect = (x, y, width, height) => ({x, y, left: x, top: y, right: x + width, bottom: y + height, width, height});
	pub.viewer.getContainer().getBoundingClientRect = () => rect(0, 40, 1024, 768);
	document.querySelector('.leaflet-sidebar').getBoundingClientRect = () => rect(10, 50, left - 10, 748);
	document.querySelector('.yendapub-infopanelwrapper').getBoundingClientRect = () => rect(1024 - right, 40, right, 768);
	return rect;
}

function layerFits(pub, layer) {
	const area = pub._layerFocusArea(), bounds = layer.polygon.getBounds();
	const nw = pub.viewer.latLngToContainerPoint(bounds.getNorthWest());
	const se = pub.viewer.latLngToContainerPoint(bounds.getSouthEast());
	assert.ok(nw.x >= area.left - 1 && nw.y >= area.top - 1 && se.x <= area.right + 1 && se.y <= area.bottom + 1,
		JSON.stringify({area, nw, se}));
}

test('same-image Layer links and current-fragment clicks preserve an already usable camera', t => {
	const {pub, first, second, document} = layeredFixture(t);
	const zoom = pub.viewer.getZoom(), center = pub.viewer.getCenter();
	pub.displayItem(first.id); pub.displayItem(second.id);
	assert.equal(pub.viewer.getZoom(), zoom);
	assert.ok(pub.viewer.getCenter().equals(center));
	second.polygon.fire('mouseout'); highlight(second, 0, 0);
	const link = document.createElement('a'); link.href = '#' + second.uuid;
	document.querySelector('#yenda-publication').append(link); link.click();
	highlight(second, 1, second.opacity);
	assert.equal(pub.viewer.getZoom(), zoom);
	assert.ok(pub.viewer.getCenter().equals(center));
	const annotation = document.createElement('div'); annotation.className = 'yendapub-layer-tooltip';
	document.body.append(annotation); annotation.append(link);
	second.polygon.fire('mouseout'); link.click();
	highlight(second, 1, second.opacity);
});

test('a Layer can be the first image navigation, including a direct start link and empty-start recovery', t => {
	for (const start of [8, 0, 1]) {
		const {pub, first} = layeredFixture(t, {multiple: true, start});
		pub.displayItem(first.id);
		assert.ok(Number.isFinite(pub.viewer.getZoom()));
		layerFits(pub, first);
	}
});

test('same-image links zoom out only as needed to reveal all polygons outside overlaid panels', t => {
	const state = layeredFixture(t, {multiple: true}), {pub, first, second} = state;
	focusPanels(state);
	const original = first.polygons, zoom = pub.viewer.getZoom();
	pub.displayItem(first.id);
	assert.ok(pub.viewer.getZoom() < zoom);
	layerFits(pub, first);
	const wideZoom = pub.viewer.getZoom();
	pub.displayItem(second.id);
	assert.equal(pub.viewer.getZoom(), wideZoom); // A smaller target must not zoom back in.
	layerFits(pub, second);
	assert.equal(first.polygons, original);
	// An already-current Layer can be recovered after the user pans/zooms away.
	pub.viewer.setView([80, 50], 1, {animate: false});
	pub.displayItem(second.id);
	assert.ok(pub.viewer.getZoom() <= 1);
	layerFits(pub, second);
});

test('cross-image Layer navigation still focuses the complete region; absent geometry is harmless', t => {
	const state = layeredFixture(t, {multiple: true}), {pub, first, second, back, window} = state;
	focusPanels(state);
	pub.displayItem(first.id);
	const wideZoom = pub.viewer.getZoom();
	pub.displayItem(back.id); pub.displayItem(second.id);
	assert.ok(pub.viewer.getZoom() > wideZoom);
	layerFits(pub, second);
	pub.displayItem(back.id); pub.displayItem(first.id);
	layerFits(pub, first);
	first.polygon.setLatLngs([]);
	assert.doesNotThrow(() => pub.displayItem(first.id));
	const zoom = pub.viewer.getZoom();
	window.history.replaceState(null, '', '/#missing');
	window.dispatchEvent(new window.HashChangeEvent('hashchange'));
	assert.equal(pub.viewer.getZoom(), zoom);
});

test('late image/navigator loading refits without zooming in or hiding the lowest polygon', t => {
	const state = layeredFixture(t, {multiple: true}), {pub, first, view, window, document} = state;
	const rect = focusPanels(state);
	const navigator = document.querySelector('.yendapub-navigator');
	navigator.style.display = 'none';
	navigator.getBoundingClientRect = () => rect(850, 620, 164, 104);
	document.querySelector('.leaflet-top.leaflet-left').getBoundingClientRect = () => rect(280, 40, 58, 174);
	pub.displayItem(first.id);
	const zoom = pub.viewer.getZoom();
	const preload = Array.from(document.querySelectorAll('img')).find(image => window.$(image).data('view') === view);
	assert.ok(preload);
	window.$(preload).trigger('load');
	assert.equal(navigator.style.display, '');
	layerFits(pub, first);
	assert.ok(pub.viewer.getZoom() <= zoom);
	assert.ok(pub._layerFocusArea().left >= 350);
	highlight(first, 1, first.opacity);
});

test('Layer annotation uses a bounded two-axis Popper layout and scrollable content without an extra handle', async t => {
	const state = layeredFixture(t), {pub, first, window, document} = state;
	const rect = focusPanels(state);
	const instance = window.bootstrap.Tooltip.getInstance(first.polygon.getElement());
	instance.show();
	await Promise.resolve();
	const tip = document.querySelector('.yendapub-layer-tooltip');
	assert.ok(tip);
	assert.equal(tip.querySelector('button'), null);
	assert.equal(tip.style.getPropertyValue('--yenda-tooltip-height'), '728px');
	assert.equal(tip.querySelector('.tooltip-inner').getAttribute('tabindex'), '0');
	const drag = {position: null};
	const config = pub._layerTooltipPopperConfig({modifiers: []}, drag);
	assert.equal(config.strategy, 'fixed');
	const overflow = config.modifiers.find(m => m.name === 'preventOverflow').options;
	assert.equal(overflow.boundary, pub.viewer.getContainer());
	assert.equal(overflow.altAxis, true); assert.equal(overflow.tether, false);
	const positioner = config.modifiers.find(m => m.name === 'yendaDraggedAnnotation');
	const layout = {rects: {popper: {width: 300, height: 220}}, styles: {popper: {}}};
	for (const point of [{x: -1000, y: -1000}, {x: 5000, y: 5000}]) {
		drag.position = point; positioner.fn({state: layout});
		assert.ok(drag.position.x >= 12 && drag.position.x + 300 <= 1012);
		assert.ok(drag.position.y >= 52 && drag.position.y + 220 <= 796);
	}
	const down = new window.KeyboardEvent('keydown', {key: 'ArrowDown', bubbles: true, cancelable: true});
	tip.querySelector('.tooltip-inner').dispatchEvent(down);
	assert.equal(down.defaultPrevented, false); // Native keyboard scrolling remains available.
	tip.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
	assert.equal(document.querySelector('.yendapub-layer-tooltip'), null);
	const css = readFileSync(new URL('yendapub/css/yenda.pub.css', root), 'utf8');
	assert.match(css, /max-height: min\(250px, var\(--yenda-tooltip-height/);
	assert.match(css, /\.yendapub-tooltip-inner\s*\{\s*cursor: grab/);
});

test('navigation cancels delayed annotations and disposes tooltips when leaving an image', async t => {
	const {pub, first, back, window, document} = layeredFixture(t);
	const element = first.polygon.getElement();
	window.$(element).trigger('mouseenter');
	pub.displayItem(back.id);
	await new Promise(resolve => window.setTimeout(resolve, 550));
	assert.equal(document.querySelector('.yendapub-layer-tooltip'), null);
	assert.equal(window.bootstrap.Tooltip.getInstance(element), null);
});

test('annotation pointer capture, cancellation and viewport resizing preserve reachable placement', t => {
	const {pub, document, window} = layeredFixture(t);
	const tip = document.createElement('div');
	tip.innerHTML = '<div class="tooltip-inner"><span>Content</span><a href="#other">Link</a></div>';
	document.body.append(tip);
	tip.getBoundingClientRect = () => ({left: 100, top: 150, width: 300, height: 200});
	let viewport = {left: 0, top: 40, right: 1024, bottom: 808, width: 1024, height: 768};
	pub.viewer.getContainer().getBoundingClientRect = () => viewport;
	const drag = {position: null, active: false};
	const modifier = pub._layerTooltipPopperConfig({modifiers: []}, drag).modifiers.find(m => m.name === 'yendaDraggedAnnotation');
	const layout = {rects: {popper: {width: 300, height: 200}}, styles: {popper: {}}};
	const instance = {update() { modifier.fn({state: layout}); }};
	pub._bindLayerTooltipDrag(tip, instance, drag);
	let captured = null; tip.setPointerCapture = id => { captured = id; };
	const pointer = (name, x, y, id = 7, target = tip.querySelector('span')) => {
		const event = new window.MouseEvent(name, {clientX: x, clientY: y, button: 0, bubbles: true});
		Object.defineProperty(event, 'pointerId', {value: id}); target.dispatchEvent(event);
	};
	pointer('pointerdown', 110, 160, 7, tip.querySelector('a')); assert.equal(captured, null);
	pointer('pointerdown', 110, 160); assert.equal(captured, 7); assert.equal(drag.active, true);
	pointer('pointermove', 2000, 2000); assert.deepEqual({...drag.position}, {x: 712, y: 596});
	pointer('pointercancel', 2000, 2000); assert.equal(drag.active, false);
	pointer('pointermove', 0, 0); assert.deepEqual({...drag.position}, {x: 712, y: 596});
	viewport = {left: 0, top: 40, right: 450, bottom: 340, width: 450, height: 300};
	pub._sizeLayerTooltip(tip); instance.update();
	assert.equal(tip.style.getPropertyValue('--yenda-tooltip-height'), '260px');
	assert.deepEqual({...drag.position}, {x: 138, y: 128});
});

test('annotation stays open while hovered, then hides after leaving it', async t => {
	const {first, window, document} = layeredFixture(t);
	const element = first.polygon.getElement();
	window.$(element).trigger('mouseenter');
	await new Promise(resolve => window.setTimeout(resolve, 550));
	const tip = document.querySelector('.yendapub-layer-tooltip');
	assert.ok(tip);
	window.$(element).trigger('mouseleave');
	window.$(tip).trigger('mouseenter');
	await new Promise(resolve => window.setTimeout(resolve, 600));
	assert.ok(tip.isConnected);
	window.$(tip).trigger('mouseleave');
	await new Promise(resolve => window.setTimeout(resolve, 550));
	assert.equal(document.querySelector('.yendapub-layer-tooltip'), null);
});
