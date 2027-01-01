(function(window) {
	'use strict';

	let jquery = window.jQuery;
	if ( !jquery || typeof jquery.now === 'function' ) return;

	// Summernote 0.9.1 still uses the jQuery 3-era timestamp helper while
	// constructing editor and status IDs. jQuery 4 removed that helper; its
	// behavior is exactly the platform's Date.now(). Keep this bridge limited to
	// the one API Summernote needs instead of shipping jQuery Migrate in production.
	jquery.now = Date.now;
})(window);
