import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

import {closeDelayedLayerTooltip} from '../../public/js/gui/LayerViewerControl.js';

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));
const viewerSource = readFileSync(repositoryRoot + 'public/js/gui/LayerViewerControl.js', 'utf8');

test('delayed layer tooltips close through the current public Leaflet lifecycle', () => {
	let closeCalls = 0;
	let layer = {
		_tooltip: {options: {interactive: false}},
		closeTooltip() { closeCalls += 1; },
	};

	assert.equal(closeDelayedLayerTooltip(layer, {}), layer);
	assert.equal(closeCalls, 1);
	assert.match(viewerSource, /closeTooltipDelayed: function \(\) \{[\s\S]*return closeDelayedLayerTooltip\(this, L\);/);
	assert.doesNotMatch(viewerSource, /_tooltip\._close\(/);
});

test('every tooltip exit path cancels pending work and schedules cleanup', () => {
	assert.match(viewerSource, /events = \{\s*remove: this\.closeTooltipWithDelay,/);
	assert.match(viewerSource, /events\.mouseout = this\.closeTooltipWithDelay;/);
	assert.match(viewerSource, /events\.click = this\.closeTooltipWithDelay;/);
	assert.match(viewerSource, /closeTooltipWithDelay: function \(\) \{\s*clearTimeout\(this\._timeout\);\s*this\._delay\(this\.closeTooltipDelayed, this, this\.hideDelay\);/);
});

test('interactive tooltip cleanup uses Leaflet public DOM utilities', () => {
	let removedClass = null;
	let removedTarget = null;
	let container = {};
	let layer = {
		_tooltip: {options: {interactive: true}, _container: container},
		closeTooltip() {},
		removeInteractiveTarget(target) { removedTarget = target; },
	};
	let leaflet = {DomUtil: {removeClass(target, className) { removedClass = {target, className}; }}};

	closeDelayedLayerTooltip(layer, leaflet);
	assert.deepEqual(removedClass, {target: container, className: 'leaflet-clickable'});
	assert.equal(removedTarget, container);
	assert.match(viewerSource, /L\.DomUtil\.addClass\(this\._tooltip\._container, 'leaflet-clickable'\);/);
	assert.doesNotMatch(viewerSource, /\n\s*addClass\(this\._tooltip\._container/);
	assert.doesNotMatch(viewerSource, /\n\s*removeClass\(this\._tooltip\._container/);
});
