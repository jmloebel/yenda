(function () {
	'use strict';

	const status = document.getElementById('viewer-status');
	const statusText = document.getElementById('viewer-status-text');
	const container = document.getElementById('mirador');
	const manifestPattern = /^\/iiif\/3\/publication\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/revision\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/object\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/manifest$/;

	function fail(message) {
		status.classList.add('viewer-error');
		statusText.textContent = message;
		container.hidden = true;
		status.hidden = false;
	}

	try {
		const supplied = new URLSearchParams(window.location.search).get('manifest');
		if (!supplied || typeof window.Mirador?.viewer !== 'function') {
			fail('The immutable IIIF preview could not be opened.');
			return;
		}
		const manifest = new URL(supplied, window.location.origin);
		if (manifest.origin !== window.location.origin || !manifestPattern.test(manifest.pathname) || manifest.search || manifest.hash) {
			fail('This viewer opens only Yenda publication previews from this server.');
			return;
		}

		status.hidden = true;
		container.hidden = false;
		window.Mirador.viewer({
			id: 'mirador',
			language: String(document.documentElement.lang || navigator.language || 'en').split('-')[0],
			manifests: {[manifest.href]: {provider: 'Yenda'}},
			windows: [{manifestId: manifest.href, loadedManifest: manifest.href}],
			workspaceControlPanel: {enabled: false},
			window: {
				allowClose: false,
				allowFullscreen: true,
				allowMaximize: false,
				sideBarOpen: true
			}
		});
	} catch (error) {
		fail('The immutable IIIF preview could not be opened.');
	}
}());
