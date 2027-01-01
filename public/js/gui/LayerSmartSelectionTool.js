export default class LayerSmartSelectionTool {
	static SEGMENTER_BUNDLE = '/libs/mediapipe/vision_bundle.mjs';
	static SEGMENTER_WASM_ROOT = '/libs/mediapipe/wasm';
	static SEGMENTER_MODEL = '/models/mediapipe/interactive_segmenter.tflite';
	static SEGMENTER_MODEL_SHA256 = 'e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25';
	static _verifiedModelPromise = null;

	constructor(options = {}) {
		this._getImageWidth = typeof options.getImageWidth === 'function' ? options.getImageWidth : () => 0;
		this._getImageHeight = typeof options.getImageHeight === 'function' ? options.getImageHeight : () => 0;
		this._getImageElement = typeof options.getImageElement === 'function' ? options.getImageElement : () => null;
		this._latLngToImagePoint = typeof options.latLngToImagePoint === 'function' ? options.latLngToImagePoint : null;
		this._imagePointToLatLng = typeof options.imagePointToLatLng === 'function' ? options.imagePointToLatLng : null;
		this._segmenter = null;
		this._segmenterPromise = null;
		this._smartSelectCache = null;
		this._busy = false;
	}

	isBusy() {
		return this._busy;
	}

	clearImageCache() {
		this._smartSelectCache = null;
	}

	dispose() {
		if (this._segmenter && typeof this._segmenter.close === 'function') this._segmenter.close();
		this._segmenter = null;
		this._segmenterPromise = null;
		this._smartSelectCache = null;
		this._busy = false;
	}

	async inferPolygonLatLngs(latlng) {
		let suggestion = await this.inferPolygonSuggestion(latlng);
		return suggestion ? suggestion.latlngs : null;
	}

	async inferPolygonSuggestion(latlng) {
		if (!latlng || this._busy || !this._latLngToImagePoint || !this._imagePointToLatLng) return null;
		this._busy = true;
		try {
			let latlngs = await this._inferPolygonLatLngsWithMediaPipe(latlng);
			let generatorProfile = 'mediapipe-magic-touch-v1';
			if (!latlngs || latlngs.length < 3) {
				latlngs = this._inferPolygonLatLngsFromImageData(latlng);
				generatorProfile = 'yenda-color-region-v1';
			}
			if (!latlngs || latlngs.length < 3) return null;
			return {latlngs, generatorProfile};
		} finally {
			this._busy = false;
		}
	}

	_getModelWidth() {
		return Math.max(0, Number(this._getImageWidth()) || 0);
	}

	_getModelHeight() {
		return Math.max(0, Number(this._getImageHeight()) || 0);
	}

	_getSmartSelectImageElement() {
		return this._getImageElement() || null;
	}

	_getSmartSelectData() {
		let modelWidth = this._getModelWidth();
		let modelHeight = this._getModelHeight();
		if (!modelWidth || !modelHeight) return null;
		let imageElement = this._getSmartSelectImageElement();
		if (!imageElement || !imageElement.complete) return null;
		let src = imageElement.currentSrc || imageElement.src;
		let imgWidth = imageElement.naturalWidth || imageElement.width;
		let imgHeight = imageElement.naturalHeight || imageElement.height;
		if (!src || !imgWidth || !imgHeight) return null;
		let maxDim = 600;
		let scale = Math.min(1, maxDim / Math.max(imgWidth, imgHeight));
		let modelScaleX = modelWidth / imgWidth;
		let modelScaleY = modelHeight / imgHeight;
		let cache = this._smartSelectCache;
		if (cache && cache.src === src && cache.scale === scale && cache.imgWidth === imgWidth && cache.imgHeight === imgHeight) return cache;
		let canvas = document.createElement('canvas');
		canvas.width = Math.max(1, Math.round(imgWidth * scale));
		canvas.height = Math.max(1, Math.round(imgHeight * scale));
		let ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) return null;
		try {
			ctx.drawImage(imageElement, 0, 0, canvas.width, canvas.height);
			let imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
			cache = {
				src: src,
				imgWidth: imgWidth,
				imgHeight: imgHeight,
				scale: scale,
				modelScaleX: modelScaleX,
				modelScaleY: modelScaleY,
				canvas: canvas,
				ctx: ctx,
				width: canvas.width,
				height: canvas.height,
				data: imageData.data
			};
			this._smartSelectCache = cache;
			return cache;
		} catch (err) {
			console.warn('Smart select image data not available (cross-origin?)', err);
			return null;
		}
	}

	async _ensureMediaPipeSegmenter() {
		if (this._segmenter) return this._segmenter;
		if (this._segmenterPromise) return this._segmenterPromise;
		this._segmenterPromise = (async () => {
			try {
				let modelAssetBuffer = await LayerSmartSelectionTool._loadVerifiedModel();
				if (!modelAssetBuffer) return null;
				let module = await import(LayerSmartSelectionTool.SEGMENTER_BUNDLE);
				// MediaPipe 1.x renamed the MagicTouch API; InteractiveSegmenter
				// now expects a different model bundle. Preserve the verified local
				// model and its existing point/region/mask behavior.
				let Segmenter = module?.InteractiveSegmenterLegacy ?? module?.InteractiveSegmenter;
				if (!module?.FilesetResolver || !Segmenter) return null;
				let vision = await module.FilesetResolver.forVisionTasks(LayerSmartSelectionTool.SEGMENTER_WASM_ROOT);
				let segmenter = await Segmenter.createFromOptions(vision, {
					baseOptions: { modelAssetBuffer },
					outputConfidenceMasks: true,
					outputCategoryMask: true,
					runningMode: 'IMAGE'
				});
				this._segmenter = segmenter;
				return segmenter;
			} catch (err) {
				console.warn('MediaPipe Interactive Segmenter unavailable', err);
				return null;
			} finally {
				this._segmenterPromise = null;
			}
		})();
		return this._segmenterPromise;
	}

	static async _loadVerifiedModel() {
		if (LayerSmartSelectionTool._verifiedModelPromise) return LayerSmartSelectionTool._verifiedModelPromise;
		LayerSmartSelectionTool._verifiedModelPromise = (async () => {
			if (typeof window === 'undefined' || !window.location || !globalThis.crypto?.subtle) return null;
			let url = new URL(LayerSmartSelectionTool.SEGMENTER_MODEL, window.location.href);
			if (url.origin !== window.location.origin) return null;
			let response = await fetch(url.href, {credentials: 'same-origin', cache: 'force-cache', redirect: 'error'});
			if (!response.ok) return null;
			let model = await response.arrayBuffer();
			let digest = await globalThis.crypto.subtle.digest('SHA-256', model);
			let actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
			if (actual !== LayerSmartSelectionTool.SEGMENTER_MODEL_SHA256) {
				console.warn('Bundled MediaPipe model integrity check failed');
				return null;
			}
			return new Uint8Array(model);
		})().catch((error) => {
			console.warn('Bundled MediaPipe model unavailable', error);
			return null;
		});
		return LayerSmartSelectionTool._verifiedModelPromise;
	}

	_getConfidenceThreshold(data, width, height, seedX, seedY) {
		let idx = seedY * width + seedX;
		let seed = data[idx];
		if (!Number.isFinite(seed)) seed = 0.5;
		let threshold = seed >= 0.5 ? (seed * 0.7) : (seed + 0.15);
		if (!Number.isFinite(threshold)) threshold = 0.5;
		return Math.max(0.05, Math.min(0.95, threshold));
	}

	_buildBinaryMaskFromCategory(mask, seedX, seedY) {
		if (!mask) return null;
		let width = mask.width;
		let height = mask.height;
		if (!width || !height) return null;
		let data = mask.getAsUint8Array();
		let seedIndex = seedY * width + seedX;
		let seedValue = data[seedIndex];
		let binary = new Uint8Array(width * height);
		let count = 0;
		for (let i = 0; i < data.length; i++) {
			if (data[i] === seedValue) {
				binary[i] = 1;
				count++;
			}
		}
		return {binary: binary, width: width, height: height, area: count};
	}

	_buildBinaryMaskFromConfidence(mask, seedX, seedY) {
		if (!mask) return null;
		let width = mask.width;
		let height = mask.height;
		if (!width || !height) return null;
		let data = mask.getAsFloat32Array();
		let seedIndex = seedY * width + seedX;
		let seed = data[seedIndex];
		if (!Number.isFinite(seed)) seed = 0.5;
		let threshold = this._getConfidenceThreshold(data, width, height, seedX, seedY);
		let useLower = seed < 0.5;
		let binary = new Uint8Array(width * height);
		let count = 0;
		if (useLower) {
			for (let i = 0; i < data.length; i++) {
				if (data[i] <= threshold) {
					binary[i] = 1;
					count++;
				}
			}
		} else {
			for (let i = 0; i < data.length; i++) {
				if (data[i] >= threshold) {
					binary[i] = 1;
					count++;
				}
			}
		}
		return {binary: binary, width: width, height: height, area: count};
	}

	async _inferPolygonLatLngsWithMediaPipe(latlng) {
		let segmenter = await this._ensureMediaPipeSegmenter();
		if (!segmenter) return null;
		let imageElement = this._getSmartSelectImageElement();
		if (!imageElement || !imageElement.complete) return null;
		let modelWidth = this._getModelWidth();
		let modelHeight = this._getModelHeight();
		if (!modelWidth || !modelHeight) return null;
		let modelPoint = this._latLngToImagePoint(latlng);
		let roi = {
			keypoint: {
				x: Math.max(0, Math.min(1, modelPoint.x / modelWidth)),
				y: Math.max(0, Math.min(1, modelPoint.y / modelHeight))
			}
		};
		let result = null;
		try {
			result = segmenter.segment(imageElement, roi);
		} catch (err) {
			console.warn('MediaPipe segmenter failed', err);
			return null;
		}
		if (!result) return null;
		let maskWidth = 0;
		let maskHeight = 0;
		let binary = null;
		let area = 0;
		try {
			let seedX = 0;
			let seedY = 0;
			if (result.categoryMask) {
				maskWidth = result.categoryMask.width;
				maskHeight = result.categoryMask.height;
			} else if (result.confidenceMasks && result.confidenceMasks.length > 0) {
				maskWidth = result.confidenceMasks[0].width;
				maskHeight = result.confidenceMasks[0].height;
			}
			if (maskWidth > 0 && maskHeight > 0) {
				seedX = Math.max(0, Math.min(maskWidth - 1, Math.round(roi.keypoint.x * (maskWidth - 1))));
				seedY = Math.max(0, Math.min(maskHeight - 1, Math.round(roi.keypoint.y * (maskHeight - 1))));
			}
			if (result.categoryMask) {
				let built = this._buildBinaryMaskFromCategory(result.categoryMask, seedX, seedY);
				if (built) {
					binary = built.binary;
					maskWidth = built.width;
					maskHeight = built.height;
					area = built.area;
				}
			}
			if ((!binary || area < 30) && result.confidenceMasks && result.confidenceMasks.length > 0) {
				let built = this._buildBinaryMaskFromConfidence(result.confidenceMasks[0], seedX, seedY);
				if (built) {
					binary = built.binary;
					maskWidth = built.width;
					maskHeight = built.height;
					area = built.area;
				}
			}
		} finally {
			if (result && typeof result.close === 'function') result.close();
		}
		if (!binary || maskWidth < 2 || maskHeight < 2) return null;
		let total = maskWidth * maskHeight;
		if (area < 30 || area > total * 0.7) return null;
		let boundary = this._traceMaskBoundary(binary, maskWidth, maskHeight);
		if (!boundary || boundary.length < 10) return null;
		let latlngs = [];
		let denomX = Math.max(1, maskWidth - 1);
		let denomY = Math.max(1, maskHeight - 1);
		for (let point of boundary) {
			let baseX = (point.x / denomX) * modelWidth;
			let baseY = (point.y / denomY) * modelHeight;
			baseX = Math.max(0, Math.min(modelWidth, baseX));
			baseY = Math.max(0, Math.min(modelHeight, baseY));
			latlngs.push(this._imagePointToLatLng({x: baseX, y: baseY}));
		}
		return latlngs;
	}

	_sampleLocalTolerance(data, width, height, seedX, seedY) {
		let sumR = 0, sumG = 0, sumB = 0, count = 0;
		let distSum = 0;
		for (let dy = -2; dy <= 2; dy++) {
			let y = seedY + dy;
			if (y < 0 || y >= height) continue;
			for (let dx = -2; dx <= 2; dx++) {
				let x = seedX + dx;
				if (x < 0 || x >= width) continue;
				let idx = (y * width + x) * 4;
				let r = data[idx];
				let g = data[idx + 1];
				let b = data[idx + 2];
				sumR += r;
				sumG += g;
				sumB += b;
				count++;
			}
		}
		if (count === 0) return 25;
		let meanR = sumR / count;
		let meanG = sumG / count;
		let meanB = sumB / count;
		for (let dy = -2; dy <= 2; dy++) {
			let y = seedY + dy;
			if (y < 0 || y >= height) continue;
			for (let dx = -2; dx <= 2; dx++) {
				let x = seedX + dx;
				if (x < 0 || x >= width) continue;
				let idx = (y * width + x) * 4;
				let r = data[idx];
				let g = data[idx + 1];
				let b = data[idx + 2];
				let dr = r - meanR;
				let dg = g - meanG;
				let db = b - meanB;
				distSum += Math.sqrt(dr * dr + dg * dg + db * db);
			}
		}
		let meanDist = distSum / count;
		return Math.max(18, Math.min(80, meanDist * 2.5 + 10));
	}

	_growRegionFromSeed(data, width, height, seedX, seedY, tolerance) {
		let total = width * height;
		let maxArea = Math.floor(total * 0.95);
		let minArea = Math.max(30, Math.floor(total * 0.0005));
		let visited = new Uint8Array(total);
		let mask = new Uint8Array(total);
		let queue = new Int32Array(total);
		let head = 0;
		let tail = 0;
		let seedIndex = seedY * width + seedX;
		let seedOffset = seedIndex * 4;
		let meanR = data[seedOffset];
		let meanG = data[seedOffset + 1];
		let meanB = data[seedOffset + 2];
		let count = 1;
		visited[seedIndex] = 1;
		mask[seedIndex] = 1;
		queue[tail++] = seedIndex;
		let tol2 = tolerance * tolerance;
		let tryAdd = (idx) => {
			if (visited[idx]) return;
			visited[idx] = 1;
			let offset = idx * 4;
			let r = data[offset];
			let g = data[offset + 1];
			let b = data[offset + 2];
			let dr = r - meanR;
			let dg = g - meanG;
			let db = b - meanB;
			if ((dr * dr + dg * dg + db * db) > tol2) return;
			mask[idx] = 1;
			queue[tail++] = idx;
			count++;
			meanR += (r - meanR) / count;
			meanG += (g - meanG) / count;
			meanB += (b - meanB) / count;
		};
		while (head < tail) {
			let idx = queue[head++];
			let x = idx % width;
			let y = Math.floor(idx / width);
			if (x > 0) tryAdd(idx - 1);
			if (x < width - 1) tryAdd(idx + 1);
			if (y > 0) tryAdd(idx - width);
			if (y < height - 1) tryAdd(idx + width);
			if (count > maxArea) return null;
		}
		if (count < minArea) return null;
		return { mask: mask, area: count };
	}

	_growRegionFromSeedWithBarrier(data, width, height, seedX, seedY, tolerance, barrier) {
		if (!barrier) return this._growRegionFromSeed(data, width, height, seedX, seedY, tolerance);
		let total = width * height;
		let maxArea = Math.floor(total * 0.8);
		let minArea = Math.max(30, Math.floor(total * 0.0005));
		let visited = new Uint8Array(total);
		let mask = new Uint8Array(total);
		let queue = new Int32Array(total);
		let head = 0;
		let tail = 0;
		let seedIndex = seedY * width + seedX;
		if (barrier[seedIndex]) return null;
		let seedOffset = seedIndex * 4;
		let meanR = data[seedOffset];
		let meanG = data[seedOffset + 1];
		let meanB = data[seedOffset + 2];
		let count = 1;
		visited[seedIndex] = 1;
		mask[seedIndex] = 1;
		queue[tail++] = seedIndex;
		let tol2 = tolerance * tolerance;
		let tryAdd = (idx) => {
			if (visited[idx] || barrier[idx]) return;
			visited[idx] = 1;
			let offset = idx * 4;
			let r = data[offset];
			let g = data[offset + 1];
			let b = data[offset + 2];
			let dr = r - meanR;
			let dg = g - meanG;
			let db = b - meanB;
			if ((dr * dr + dg * dg + db * db) > tol2) return;
			mask[idx] = 1;
			queue[tail++] = idx;
			count++;
			meanR += (r - meanR) / count;
			meanG += (g - meanG) / count;
			meanB += (b - meanB) / count;
		};
		while (head < tail) {
			let idx = queue[head++];
			let x = idx % width;
			let y = Math.floor(idx / width);
			if (x > 0) tryAdd(idx - 1);
			if (x < width - 1) tryAdd(idx + 1);
			if (y > 0) tryAdd(idx - width);
			if (y < height - 1) tryAdd(idx + width);
			if (count > maxArea) return null;
		}
		if (count < minArea) return null;
		return { mask: mask, area: count };
	}

	_dilateMask(mask, width, height, iterations = 1) {
		if (!mask || iterations <= 0) return mask;
		let current = mask;
		for (let iter = 0; iter < iterations; iter++) {
			let next = new Uint8Array(width * height);
			for (let y = 0; y < height; y++) {
				let row = y * width;
				for (let x = 0; x < width; x++) {
					let idx = row + x;
					if (current[idx]) {
						next[idx] = 1;
						continue;
					}
					let hit = false;
					for (let dy = -1; dy <= 1 && !hit; dy++) {
						let ny = y + dy;
						if (ny < 0 || ny >= height) continue;
						let nrow = ny * width;
						for (let dx = -1; dx <= 1; dx++) {
							let nx = x + dx;
							if (nx < 0 || nx >= width) continue;
							if (current[nrow + nx]) { hit = true; break; }
						}
					}
					if (hit) next[idx] = 1;
				}
			}
			current = next;
		}
		return current;
	}

	_buildSmartSelectBarrier(data, width, height, seedX, seedY) {
		let total = width * height;
		let gray = new Float32Array(total);
		let meanGray = 0;
		for (let i = 0, pixel = 0; i < total; i++, pixel += 4) {
			let r = data[pixel];
			let g = data[pixel + 1];
			let b = data[pixel + 2];
			let value = (0.299 * r + 0.587 * g + 0.114 * b);
			gray[i] = value;
			meanGray += value;
		}
		meanGray /= total;
		let seedGray = gray[seedY * width + seedX];
		let barrier = new Uint8Array(total);
		let sumMag = 0;
		let countMag = 0;
		for (let y = 1; y < height - 1; y++) {
			let row = y * width;
			for (let x = 1; x < width - 1; x++) {
				let idx = row + x;
				let a = gray[idx - width - 1];
				let b = gray[idx - width];
				let c = gray[idx - width + 1];
				let d = gray[idx - 1];
				let f = gray[idx + 1];
				let g = gray[idx + width - 1];
				let h = gray[idx + width];
				let i = gray[idx + width + 1];
				let gx = (-a + c) + (-2 * d + 2 * f) + (-g + i);
				let gy = (-a - 2 * b - c) + (g + 2 * h + i);
				let mag = Math.sqrt(gx * gx + gy * gy);
				sumMag += mag;
				countMag++;
			}
		}
		let meanMag = countMag > 0 ? (sumMag / countMag) : 0;
		let edgeThreshold = Math.max(20, meanMag * 2.2);
		for (let y = 1; y < height - 1; y++) {
			let row = y * width;
			for (let x = 1; x < width - 1; x++) {
				let idx = row + x;
				let a = gray[idx - width - 1];
				let b = gray[idx - width];
				let c = gray[idx - width + 1];
				let d = gray[idx - 1];
				let f = gray[idx + 1];
				let g = gray[idx + width - 1];
				let h = gray[idx + width];
				let i = gray[idx + width + 1];
				let gx = (-a + c) + (-2 * d + 2 * f) + (-g + i);
				let gy = (-a - 2 * b - c) + (g + 2 * h + i);
				let mag = Math.sqrt(gx * gx + gy * gy);
				if (mag >= edgeThreshold) barrier[idx] = 1;
			}
		}
		let dilation = 1;
		if (seedGray > 200 && meanGray > 160) {
			for (let i = 0; i < total; i++) {
				if (gray[i] < 120) barrier[i] = 1;
			}
			dilation = 2;
		}
		return this._dilateMask(barrier, width, height, dilation);
	}

	_traceMaskBoundary(mask, width, height) {
		let total = width * height;
		let startX = -1;
		let startY = -1;
		let isBoundary = (x, y) => {
			let idx = y * width + x;
			if (!mask[idx]) return false;
			for (let dy = -1; dy <= 1; dy++) {
				for (let dx = -1; dx <= 1; dx++) {
					if (dx === 0 && dy === 0) continue;
					let nx = x + dx;
					let ny = y + dy;
					if (nx < 0 || ny < 0 || nx >= width || ny >= height) return true;
					if (!mask[ny * width + nx]) return true;
				}
			}
			return false;
		};
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				if (isBoundary(x, y)) {
					startX = x;
					startY = y;
					break;
				}
			}
			if (startX !== -1) break;
		}
		if (startX === -1) return [];
		let dirs = [
			[1, 0], [1, 1], [0, 1], [-1, 1],
			[-1, 0], [-1, -1], [0, -1], [1, -1]
		];
		let boundary = [];
		let x = startX;
		let y = startY;
		let prevDir = 6;
		let safety = total * 2;
		while (safety-- > 0) {
			boundary.push({x: x, y: y});
			let found = false;
			for (let i = 0; i < 8; i++) {
				let dir = (prevDir + 6 + i) % 8;
				let nx = x + dirs[dir][0];
				let ny = y + dirs[dir][1];
				if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
				if (mask[ny * width + nx]) {
					x = nx;
					y = ny;
					prevDir = dir;
					found = true;
					break;
				}
			}
			if (!found) break;
			if (x === startX && y === startY) break;
		}
		return boundary;
	}

	_simplifyRadialDist(points, epsilon) {
		if (!points || points.length === 0) return [];
		let prevPoint = points[0];
		let newPoints = [prevPoint];
		let point = null;
		for (let i = 1; i < points.length; i++) {
			point = points[i];
			let dx = point.x - prevPoint.x;
			let dy = point.y - prevPoint.y;
			if ((dx * dx + dy * dy) > epsilon) {
				newPoints.push(point);
				prevPoint = point;
			}
		}
		if (point && (prevPoint.x !== point.x || prevPoint.y !== point.y)) newPoints.push(point);
		return newPoints;
	}

	_findPerpendicularDistance(point, lineStart, lineEnd) {
		let x = lineStart.x;
		let y = lineStart.y;
		let dx = lineEnd.x - x;
		let dy = lineEnd.y - y;
		if (dx !== 0 || dy !== 0) {
			let t = ((point.x - x) * dx + (point.y - y) * dy) / (dx * dx + dy * dy);
			if (t > 1) {
				x = lineEnd.x;
				y = lineEnd.y;
			} else if (t > 0) {
				x += dx * t;
				y += dy * t;
			}
		}
		dx = point.x - x;
		dy = point.y - y;
		return dx * dx + dy * dy;
	}

	_simplifyPath(points, epsilon) {
		if (!points || points.length < 3) return points || [];
		let firstPoint = points[0];
		let lastPoint = points[points.length - 1];
		let index = -1;
		let dist = 0;
		for (let i = 1; i < points.length - 1; i++) {
			let currentDistance = this._findPerpendicularDistance(points[i], firstPoint, lastPoint);
			if (currentDistance > dist) {
				dist = currentDistance;
				index = i;
			}
		}
		if (dist > epsilon && index >= 0) {
			let left = points.slice(0, index + 1);
			let right = points.slice(index);
			let reducedLeft = this._simplifyPath(left, epsilon);
			let reducedRight = this._simplifyPath(right, epsilon);
			return reducedLeft.slice(0, reducedLeft.length - 1).concat(reducedRight);
		}
		return [firstPoint, lastPoint];
	}

	_inferPolygonLatLngsFromImageData(latlng) {
		let cache = this._getSmartSelectData();
		if (!cache) return null;
		let modelWidth = this._getModelWidth();
		let modelHeight = this._getModelHeight();
		if (!modelWidth || !modelHeight) return null;
		let modelPoint = this._latLngToImagePoint(latlng);
		let imgX = modelPoint.x / cache.modelScaleX;
		let imgY = modelPoint.y / cache.modelScaleY;
		let seedX = Math.round(imgX * cache.scale);
		let seedY = Math.round(imgY * cache.scale);
		seedX = Math.max(0, Math.min(cache.width - 1, seedX));
		seedY = Math.max(0, Math.min(cache.height - 1, seedY));
		let tolerance = this._sampleLocalTolerance(cache.data, cache.width, cache.height, seedX, seedY);
		let barrier = this._buildSmartSelectBarrier(cache.data, cache.width, cache.height, seedX, seedY);
		let region = this._growRegionFromSeedWithBarrier(cache.data, cache.width, cache.height, seedX, seedY, tolerance, barrier);
		if (!region) region = this._growRegionFromSeed(cache.data, cache.width, cache.height, seedX, seedY, tolerance);
		if (!region) return null;
		let boundary = this._traceMaskBoundary(region.mask, cache.width, cache.height);
		if (!boundary || boundary.length < 10) return null;
		let points = [];
		for (let point of boundary) {
			let baseX = (point.x / cache.scale) * cache.modelScaleX;
			let baseY = (point.y / cache.scale) * cache.modelScaleY;
			baseX = Math.max(0, Math.min(modelWidth, baseX));
			baseY = Math.max(0, Math.min(modelHeight, baseY));
			points.push({x: baseX, y: baseY});
		}
		let epsilon = Math.max(4.0, 4.0 / (cache.scale * cache.scale));
		points = this._simplifyRadialDist(points, epsilon);
		points = this._simplifyPath(points, epsilon);
		if (points.length > 400) {
			let step = Math.ceil(points.length / 400);
			let sampled = [];
			for (let i = 0; i < points.length; i += step) sampled.push(points[i]);
			points = sampled;
		}
		if (points.length < 3) return null;
		return points.map((point) => this._imagePointToLatLng(point));
	}
}
