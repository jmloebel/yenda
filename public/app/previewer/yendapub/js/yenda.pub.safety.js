/* Display-only security boundary. Never write these results back to legacy metadata. */
(function (global, factory) {
	typeof define === 'function' && define.amd ? define(['dompurify'], factory) :
		(global.YendaPubSafety = factory(global.DOMPurify));
}(this, function (purifier) {
	'use strict';
	function escape(value) {
		return String(value == null ? '' : value).replace(/[&<>"']/g, function (character) {
			return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character];
		});
	}
	function safeURL(value) {
		var url = String(value == null ? '' : value).trim();
		// Reject obfuscated schemes, protocol-relative URLs and active/data URLs.
		if (!url || /[\u0000-\u0020\u007f\\]/.test(url) || url.startsWith('//')) return '';
		if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^(https?|mailto):/i.test(url)) return '';
		return url;
	}
	if (purifier && purifier.isSupported) {
		purifier.addHook('uponSanitizeAttribute', function (_node, attribute) {
			if (['href', 'src', 'poster', 'cite', 'background', 'action', 'xlink:href'].includes(attribute.attrName)) {
				if (!safeURL(attribute.attrValue)) attribute.keepAttr = false;
			}
		});
	}
	function html(value) {
		// DOMPurify intentionally passes input through on unsupported DOMs. We must not.
		if (!purifier || !purifier.isSupported) return escape(value);
		return purifier.sanitize(String(value == null ? '' : value), {
			USE_PROFILES: {html: true},
			FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'option', 'video', 'audio', 'source'],
			FORBID_ATTR: ['style', 'id', 'name', 'srcset', 'ping', 'autofocus'],
			ALLOW_DATA_ATTR: false,
			ALLOW_ARIA_ATTR: false
		});
	}
	return {escape: escape, safeURL: safeURL, html: html};
}));
