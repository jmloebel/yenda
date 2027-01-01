import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const viewerRoot = new URL('../../../public/app/previewer/yendapub/js/', import.meta.url);
export const searchLibrary = readFileSync(new URL('libs/elasticlunr.min.js', viewerRoot), 'utf8');
const searchWorker = readFileSync(new URL('yenda.pub.search.js', viewerRoot), 'utf8');

// Runs the shipped search worker and returns its search index per language.
export function runSearchWorker(data) {
	let receive, reply;
	let context = {
		console: {log() {}, warn() {}},
		self: {addEventListener(type, listener) { receive = listener; }, postMessage(message) { reply = message; }}
	};
	runInNewContext(searchLibrary + '\n;\n' + searchWorker, context);
	receive({data: structuredClone(data)});
	return {reply, load: (language) => context.elasticlunr.Index.load(reply.store[language])};
}
