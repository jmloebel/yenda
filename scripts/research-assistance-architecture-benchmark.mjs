#!/usr/bin/env node

import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';

const root = fileURLToPath(new URL('../', import.meta.url));
const contract = JSON.parse(readFileSync(root + 'tests/fixtures/research-assistance/contract-v1.json', 'utf8'));
const limits = contract.limits;

function measure(name, bytes, operation) {
	let started = performance.now();
	let digest = operation();
	return {
		name,
		bytes,
		elapsedMs: Number((performance.now() - started).toFixed(3)),
		sha256: digest
	};
}

let localBytes = limits.localPolygonRasterMaxEdge * limits.localPolygonRasterMaxEdge * 4;
let localRaster = Buffer.alloc(localBytes, 0x5a);

let ocrBytes = limits.ocrMaxPixels;
let ocrRaster = Buffer.alloc(ocrBytes, 0xa5);

let transcription = 'Ägypten\n'.repeat(Math.ceil(limits.transcriptionMaxScalars / 8)).slice(0, limits.transcriptionMaxScalars);
let transcriptionBytes = Buffer.from(transcription, 'utf8');

let polygon = Array.from({length: limits.polygonMaxVertices}, (_, index) => ({
	x: Number(((index % 20) / 19).toFixed(8)),
	y: Number((Math.floor(index / 20) / 19).toFixed(8))
}));
let polygonBytes = Buffer.from(JSON.stringify(polygon), 'utf8');

let samples = [
	measure('local-polygon-rgba', localRaster.byteLength, () => createHash('sha256').update(localRaster).digest('hex')),
	measure('ocr-upper-grayscale', ocrRaster.byteLength, () => createHash('sha256').update(ocrRaster).digest('hex')),
	measure('maximum-transcription-utf8', transcriptionBytes.byteLength, () => createHash('sha256').update(transcriptionBytes).digest('hex')),
	measure('maximum-polygon-json', polygonBytes.byteLength, () => createHash('sha256').update(polygonBytes).digest('hex'))
];

let result = {
	profile: 'yenda-assistance-synthetic-boundary-benchmark-v1',
	node: process.version,
	architecture: process.arch,
	platform: process.platform,
	samples
};

process.stdout.write(JSON.stringify(result, null, 2) + '\n');
