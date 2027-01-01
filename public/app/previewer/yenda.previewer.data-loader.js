(function (global) {
	'use strict';

	var DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

	function createLoadError(code, status) {
		var error = new Error(code);
		error.code = code;
		error.status = Number.isFinite(status) ? status : 0;
		return error;
	}

	function load(url, options) {
		options = options || {};
		var XMLHttpRequestConstructor = options.XMLHttpRequest || global.XMLHttpRequest;
		var timeout = Number.isFinite(options.timeout) && options.timeout > 0
			? options.timeout
			: DEFAULT_TIMEOUT_MS;

		return new Promise(function (resolve, reject) {
			if (typeof XMLHttpRequestConstructor !== 'function') {
				reject(createLoadError('unsupported'));
				return;
			}

			var request = new XMLHttpRequestConstructor();
			var settled = false;

			function finish(callback, value) {
				if (settled) return;
				settled = true;
				callback(value);
			}

			function fail(code) {
				finish(reject, createLoadError(code, request.status));
			}

			request.open('GET', url, true);
			request.timeout = timeout;
			request.setRequestHeader('Accept', 'application/json');
			request.onprogress = function (event) {
				if (typeof options.onProgress !== 'function') return;
				options.onProgress({
					loaded: Number.isFinite(event.loaded) ? event.loaded : 0,
					total: Number.isFinite(event.total) ? event.total : 0,
					lengthComputable: event.lengthComputable === true
				});
			};
			request.onload = function () {
				if ((request.status >= 200 && request.status < 300) || (request.status === 0 && request.responseText)) {
					finish(resolve, request.responseText);
					return;
				}
				fail('http');
			};
			request.onerror = function () { fail('network'); };
			request.ontimeout = function () { fail('timeout'); };
			request.onabort = function () { fail('aborted'); };

			try {
				request.send();
			} catch (error) {
				fail('network');
			}
		});
	}

	global.YendaPreviewDataLoader = Object.freeze({
		DEFAULT_TIMEOUT_MS: DEFAULT_TIMEOUT_MS,
		load: load
	});
})(typeof window !== 'undefined' ? window : globalThis);
