import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

import FullscreenController, {
	getFullscreenElement,
	isFullscreenSupported
} from '../../public/js/gui/FullscreenController.js';

function standardFullscreenDocument({rejectEntry=false}={}) {
	let documentObject = new EventTarget();
	let target = {};
	documentObject.documentElement = target;
	documentObject.fullscreenEnabled = true;
	documentObject.fullscreenElement = null;
	target.requestFullscreen = async () => {
		if ( rejectEntry ) throw new Error('denied');
		documentObject.fullscreenElement = target;
		documentObject.dispatchEvent(new Event('fullscreenchange'));
	};
	documentObject.exitFullscreen = async () => {
		documentObject.fullscreenElement = null;
		documentObject.dispatchEvent(new Event('fullscreenchange'));
	};
	return {documentObject, target};
}

test('fullscreen controller enters, exits and follows browser-initiated Escape state', async () => {
	let {documentObject, target} = standardFullscreenDocument();
	let states = [];
	let controller = new FullscreenController({
		documentObject,
		targetElement: target,
		onChange: (state) => states.push(state)
	});

	assert.equal(controller.supported, true);
	assert.equal(controller.active, false);
	assert.equal(await controller.toggle(), true);
	assert.equal(getFullscreenElement(documentObject), target);
	assert.deepEqual(states.at(-1), {supported: true, active: true});
	assert.equal(await controller.toggle(), true);
	assert.equal(controller.active, false);

	documentObject.fullscreenElement = target;
	documentObject.dispatchEvent(new Event('fullscreenchange'));
	documentObject.fullscreenElement = null;
	documentObject.dispatchEvent(new Event('fullscreenchange'));
	assert.deepEqual(states.at(-1), {supported: true, active: false});
	controller.destroy();
});

test('fullscreen controller preserves the prefixed Safari contract and tolerates rejection', async () => {
	let webkitDocument = new EventTarget();
	let webkitTarget = {};
	webkitDocument.documentElement = webkitTarget;
	webkitDocument.webkitFullscreenEnabled = true;
	webkitDocument.webkitFullscreenElement = null;
	webkitTarget.webkitRequestFullscreen = async () => {
		webkitDocument.webkitFullscreenElement = webkitTarget;
		webkitDocument.dispatchEvent(new Event('webkitfullscreenchange'));
	};
	webkitDocument.webkitExitFullscreen = async () => {
		webkitDocument.webkitFullscreenElement = null;
		webkitDocument.dispatchEvent(new Event('webkitfullscreenchange'));
	};
	let wrongExitCalled = false;
	webkitDocument.exitFullscreen = async () => { wrongExitCalled = true; };
	let safariController = new FullscreenController({documentObject: webkitDocument});
	assert.equal(isFullscreenSupported(webkitDocument, webkitTarget), true);
	assert.equal(await safariController.toggle(), true);
	assert.equal(safariController.active, true);
	assert.equal(await safariController.toggle(), true);
	assert.equal(safariController.active, false);
	assert.equal(wrongExitCalled, false);
	safariController.destroy();

	let rejected = standardFullscreenDocument({rejectEntry: true});
	let rejectedController = new FullscreenController({documentObject: rejected.documentObject});
	assert.equal(await rejectedController.toggle(), false);
	assert.equal(rejectedController.active, false);
	rejectedController.destroy();

	let unsupportedDocument = new EventTarget();
	unsupportedDocument.documentElement = {};
	let unsupportedController = new FullscreenController({documentObject: unsupportedDocument});
	assert.equal(unsupportedController.supported, false);
	assert.equal(await unsupportedController.toggle(), false);
	unsupportedController.destroy();
});

test('editor shell exposes a localized, stateful fullscreen utility above onboarding help', async () => {
	let gui = await readFile(new URL('../../public/js/gui/YLEditorGUI.js', import.meta.url), 'utf8');
	let localization = await readFile(new URL('../../public/js/util/Localization.js', import.meta.url), 'utf8');
	let stylesheet = await readFile(new URL('../../public/css/yleditor.css', import.meta.url), 'utf8');

	assert.match(gui, /import FullscreenController/);
	assert.match(gui, /class="yenda-shell-utility yenda-fullscreen-trigger" aria-pressed="false"/);
	assert.match(gui, /helppane\.append\(this\._ui\.fullscreenButton, this\._ui\.helpButton\)/);
	assert.match(gui, /'aria-pressed': String\(active\)/);
	assert.match(gui, /toggleClass\('fa-expand', !active\).*toggleClass\('fa-compress', active\)/);
	assert.match(gui, /shell\.fullscreen\.unsupported/);
	assert.match(stylesheet, /\.yenda-fullscreen-trigger\[aria-pressed="true"\]/);
	assert.match(stylesheet, /\.yleditor .*\.yendaui-tablist \{\s*bottom: 170px/s);

	for ( let key of [
		'shell.utilities',
		'shell.fullscreen.enter',
		'shell.fullscreen.exit',
		'shell.fullscreen.unsupported'
	] ) assert.equal(localization.split(`'${key}'`).length - 1, 2, `${key} has DE/EN parity`);
});
