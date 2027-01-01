(function () {
	'use strict';
	var local = window.location.protocol === 'file:';
	// index.html stays small for HTTP hosting. Preserve deep links on local open.
	if (local && /\/index\.html$/i.test(window.location.pathname)) {
		var offline = new URL('offline.html', window.location.href);
		offline.search = window.location.search;
		offline.hash = window.location.hash;
		window.location.replace(offline.href);
		return;
	}

	requirejs.config({
		baseUrl: 'yendapub/js/libs',
		waitSeconds: 40,
		paths: {
			jquery: 'jquery.min', bootstrap: 'bootstrap.bundle.min', leaflet: 'leaflet/leaflet',
			'leaflet-customcontrol': 'leaflet/plugins/custom/Leaflet.Control.Custom',
			'leaflet-sidebar': 'leaflet/plugins/sidebar/js/leaflet-sidebar.min',
			elasticlunr: 'elasticlunr.min', YendaPub: '../yenda.pub.main',
			"dompurify": 'purify.min', "YendaPubSafety": '../yenda.pub.safety'
		},
		shim: {
			'leaflet-customcontrol': {deps: ['leaflet']},
			'leaflet-sidebar': {deps: ['leaflet']}, bootstrap: {deps: ['jquery']}
		}
	});

	var locale = YendaPubLocalization.normalizeLocale(navigator.language);
	var host = document.getElementById('yenda-publication');
	document.documentElement.lang = locale;
	function message(key) { return YendaPubLocalization.t(locale, 'boot.' + key); }
	function failure(key) {
		host.replaceChildren();
		var panel = document.createElement('div');
		panel.setAttribute('role', 'alert');
		panel.style.cssText = 'max-width:42rem;margin:10vh auto;padding:1.5rem;background:#fff3f4;color:#491217;border:1px solid #9d3f47;border-radius:8px;font:16px/1.5 sans-serif';
		var title = document.createElement('strong');
		title.textContent = message('failureTitle');
		var detail = document.createElement('p');
		detail.textContent = message(key);
		panel.append(title, detail);
		host.append(panel);
	}
	function parseObject(json) {
		var value = JSON.parse(json);
		if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid publication JSON');
		return value;
	}
	function embedded(name) {
		var element = document.getElementById('yendapub-embedded-' + name);
		if (!element || element.type !== 'application/json') throw new Error('Missing offline payload');
		var value = parseObject(element.textContent);
		element.remove(); // Release the raw JSON after parsing large projects.
		return value;
	}
	host.textContent = message('loadingData');
	[
		'js/libs/bootstrap.min.css', 'js/libs/fontawesome/css/all.min.css',
		'js/libs/fontawesome/css/v4-shims.min.css', 'js/libs/fontawesome/css/v5-font-face.min.css',
		'js/libs/leaflet/leaflet.css', 'js/libs/leaflet/plugins/sidebar/css/leaflet-sidebar.min.css',
		'css/yenda.pub.css'
	].forEach(function(path) {
		var link = document.createElement('link');
		link.rel = 'stylesheet';
		link.href = 'yendapub/' + path;
		document.head.append(link);
	});

	require(['jquery', 'bootstrap', 'leaflet', 'leaflet-customcontrol', 'leaflet-sidebar',
		'elasticlunr', 'YendaPub', 'domReady'
	], function(jquery, bootstrap, leaflet, custom, sidebar, elasticlunr, yenda, domReady) {
		domReady(function() {
			window.bootstrap = bootstrap;
			window.elasticlunr = elasticlunr;
			function start(settings, data) {
				try {
					yenda.settings = settings;
					yenda.init('#yenda-publication', data, locale);
				} catch (error) { failure('invalidData'); }
			}
			if (local) {
				try { start(embedded('settings'), embedded('projectdata')); }
				catch (error) { failure('offlinePackageFailed'); }
				return;
			}
			// HTTP remains JSON-driven, including hand-edited settings. The shared
			// preview loader keeps large data outside RequireJS's module timeout.
			if (typeof YendaPreviewDataLoader === 'undefined') {
				failure('publicationResourcesFailed');
				return;
			}
			YendaPreviewDataLoader.load('yendapub.settings.json').then(function(text) {
				var settings = parseObject(text);
				var path = settings.datafile || '../../../projectdata.json';
				return YendaPreviewDataLoader.load(requirejs.toUrl(path)).then(function(data) {
					start(settings, parseObject(data));
				});
			}).catch(function() { failure('publicationLoadFailed'); });
		});
	}, function() { failure('publicationResourcesFailed'); });
}());
