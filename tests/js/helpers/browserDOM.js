import {
	DOMImplementation,
	DOMParser as XMLDOMParser,
	Document,
	Element,
	Node,
	XMLSerializer
} from '@xmldom/xmldom';
import {parseHTML} from 'linkedom';

function escapeXMLText(value) {
	return String(value || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

export class BrowserDOMParser {
	parseFromString(source, mimeType) {
		try {
			return new XMLDOMParser({onError: () => {}}).parseFromString(source, mimeType);
		} catch (error) {
			return new XMLDOMParser({onError: () => {}}).parseFromString(
				'<parsererror>' + escapeXMLText(error && error.message ? error.message : error) + '</parsererror>',
				'application/xml'
			);
		}
	}
}

export function installBrowserDOMGlobals() {
	let {window, document} = parseHTML('<!doctype html><html><body></body></html>');
	Object.defineProperty(document, 'implementation', {
		configurable: true,
		value: new DOMImplementation()
	});

	globalThis.window = window;
	globalThis.document = document;
	globalThis.DOMParser = BrowserDOMParser;
	globalThis.XMLSerializer = XMLSerializer;
	globalThis.Document = Document;
	globalThis.Element = Element;
	globalThis.Node = Node;

	return {window, document};
}

export function parseXML(source) {
	return new BrowserDOMParser().parseFromString(source, 'application/xml');
}
