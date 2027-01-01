import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';

// A real DOM parser, not string stubs. No resource loading or embedded script execution.
export function publicationDOM(markup = '') {
	const dom = new JSDOM('<!doctype html><html><body>' + markup + '</body></html>', {
		url: 'https://publication.example.test/', runScripts: 'outside-only'
	});
	for (const file of [
		'libs/jquery.min.js', 'libs/purify.min.js', 'yenda.pub.safety.js', 'yenda.pub.main.js'
	]) {
		dom.window.eval(readFileSync(new URL('../../../public/app/previewer/yendapub/js/' + file, import.meta.url), 'utf8'));
	}
	return dom;
}
