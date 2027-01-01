(function () {
    'use strict';

    const evidence = window.__YENDA_INTEROP_EVIDENCE = {
        schemaVersion: 1,
        viewer: null,
        browserUserAgent: navigator.userAgent,
        startedAt: new Date().toISOString(),
        viewerRequestOffset: null,
        viewerInitialized: false,
        viewerReloadedAfterSeal: false,
		viewerReloadedAfterPublish: false,
        authenticated: false,
        anonymousManifestStatus: null,
		anonymousPublishedManifestStatus: null,
		sessionClearedBeforePublicViewer: false,
        revisionPhases: [],
        requests: [],
        resources: [],
        console: [],
        errors: []
    };
    const originalFetch = window.fetch.bind(window);
    const OriginalXHR = window.XMLHttpRequest;
    const originalConsole = {error: console.error.bind(console), warn: console.warn.bind(console)};

    const evidenceNode = document.createElement('script');
    evidenceNode.id = 'yenda-interop-evidence';
    evidenceNode.type = 'application/json';
    document.head.appendChild(evidenceNode);
    function syncEvidence() {
        evidenceNode.textContent = JSON.stringify(evidence);
    }
    syncEvidence();
    function syncResources() {
        evidence.resources = performance.getEntriesByType('resource')
            .filter((entry) => entry.name.startsWith(location.origin + '/api/') || entry.name.startsWith(location.origin + '/iiif/'))
            .map((entry) => ({
                url: entry.name,
                initiatorType: entry.initiatorType,
                responseStatus: Number.isFinite(entry.responseStatus) ? entry.responseStatus : null,
                transferSize: entry.transferSize,
                duration: Math.round(entry.duration)
            }));
        syncEvidence();
    }
    window.setInterval(syncResources, 1000);

    function absoluteUrl(value) {
        try { return new URL(typeof value === 'string' ? value : value.url, location.href).href; }
        catch (_error) { return String(value); }
    }

    window.fetch = async function (input, init) {
        const entry = {transport: 'fetch', method: (init && init.method) || 'GET', url: absoluteUrl(input), status: null, contentType: null};
        evidence.requests.push(entry);
        try {
            const response = await originalFetch(input, init);
            entry.status = response.status;
            entry.contentType = response.headers.get('content-type');
            syncEvidence();
            return response;
        } catch (error) {
            entry.error = String(error && error.message || error);
            syncEvidence();
            throw error;
        }
    };

    window.XMLHttpRequest = function () {
        const xhr = new OriginalXHR();
        const entry = {transport: 'xhr', method: 'GET', url: '', status: null, contentType: null};
        const open = xhr.open;
        xhr.open = function (method, url) {
            entry.method = method;
            entry.url = absoluteUrl(url);
            return open.apply(xhr, arguments);
        };
        xhr.addEventListener('loadend', function () {
            entry.status = xhr.status;
            entry.contentType = xhr.getResponseHeader('content-type');
            syncEvidence();
        });
        evidence.requests.push(entry);
        return xhr;
    };
    window.XMLHttpRequest.prototype = OriginalXHR.prototype;

    for (const level of ['warn', 'error']) {
        console[level] = function () {
            evidence.console.push({level, message: Array.from(arguments).map(String).join(' ')});
            syncEvidence();
            originalConsole[level].apply(console, arguments);
        };
    }
    window.addEventListener('error', function (event) {
        evidence.errors.push({type: 'error', message: event.message, source: event.filename, line: event.lineno});
        syncEvidence();
    });
    window.addEventListener('unhandledrejection', function (event) {
        evidence.errors.push({type: 'unhandledrejection', message: String(event.reason && event.reason.message || event.reason)});
        syncEvidence();
    });

    async function json(response) {
        const value = await response.json();
        if (!response.ok) throw new Error(`${response.url} returned HTTP ${response.status}: ${JSON.stringify(value)}`);
        return value;
    }

    async function immutableBytes(url, accept = 'application/ld+json;profile="http://iiif.io/api/presentation/3/context.json"') {
        const response = await window.fetch(url, {
            credentials: 'same-origin',
            headers: {Accept: accept},
            cache: 'no-store'
        });
        if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}.`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
            .map((value) => value.toString(16).padStart(2, '0')).join('');
        return {bytes, digest, byteLength: bytes.byteLength, contentType: response.headers.get('content-type')};
    }

    async function immutableResourceSet(fixture) {
        const entries = new Map();
        for (const url of fixture.allJsonResourceIds) entries.set(url, await immutableBytes(url));
        for (const url of fixture.allImageResourceIds) entries.set(url, await immutableBytes(url, 'image/jpeg'));
        return entries;
    }

    function resourceSetsEqual(first, second) {
        if (first.size !== second.size) return false;
        for (const [url, before] of first) {
            const after = second.get(url);
            if (!after || before.digest !== after.digest || !exactBytesEqual(before.bytes, after.bytes)) return false;
        }
        return true;
    }

    function exactBytesEqual(first, second) {
        if (first.byteLength !== second.byteLength) return false;
        for (let index = 0; index < first.byteLength; index += 1) {
            if (first[index] !== second[index]) return false;
        }
        return true;
    }

    async function waitForRequests(urls, requestOffset, resourceOffset, timeout = 15000) {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            const completed = evidence.requests.slice(requestOffset).filter((entry) => entry.status === 200).map((entry) => entry.url);
            completed.push(...performance.getEntriesByType('resource').slice(resourceOffset)
                .filter((entry) => entry.responseStatus === 200 || entry.responseStatus === undefined)
                .map((entry) => entry.name));
            if (urls.every((url) => completed.includes(url))) return;
            await new Promise((resolve) => window.setTimeout(resolve, 100));
        }
        throw new Error(`Viewer did not dereference required immutable resources: ${urls.join(', ')}`);
    }

    function revisionViewerMount(phase) {
		document.querySelectorAll('.viewer').forEach((viewer) => { viewer.hidden = true; });
		const previous = Array.from(document.querySelectorAll('.viewer')).at(-1);
        const replacement = document.createElement('main');
		replacement.id = `viewer-${phase}`;
        replacement.className = 'viewer';
		replacement.setAttribute('aria-label', `Mirador ${phase} Revision interoperability test`);
		previous.insertAdjacentElement('afterend', replacement);
        return replacement.id;
    }

    window.YendaInterop = {
        async run(viewerName, initialize) {
            const status = document.getElementById('status');
            evidence.viewer = viewerName;
            try {
                const fixture = await json(await window.fetch('/interop/runtime.json', {cache: 'no-store'}));
                const credentials = fixture.credentials;
                delete fixture.credentials;
                evidence.loginCredentialShape = {
                    username: credentials && credentials.username,
                    passwordLength: credentials && typeof credentials.password === 'string' ? credentials.password.length : -1
                };
                syncEvidence();

                const existingSession = await json(await window.fetch('/api/browser/session', {cache: 'no-store'}));
                if (existingSession.authenticated) {
                    const logout = await window.fetch('/api/browser/session', {
                        method: 'DELETE',
                        credentials: 'same-origin',
                        headers: {'X-Yenda-CSRF-Token': existingSession.csrfToken}
                    });
                    if (!logout.ok) throw new Error(`Could not clear the pre-existing test session (${logout.status}).`);
                    evidence.preexistingSessionCleared = true;
                } else {
                    evidence.preexistingSessionCleared = false;
                }

                const anonymous = await window.fetch(fixture.manifestId, {
					credentials: 'omit', headers: {Accept: 'application/ld+json'}, cache: 'no-store'
                });
                evidence.anonymousManifestStatus = anonymous.status;
				if (anonymous.status !== 404) throw new Error(`Private Manifest did not fail closed anonymously (${anonymous.status}).`);

                const bootstrap = await json(await window.fetch('/api/browser/session', {cache: 'no-store'}));
                const login = await json(await window.fetch('/api/browser/session', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {'Content-Type': 'application/json', 'X-Yenda-CSRF-Token': bootstrap.csrfToken},
                    body: JSON.stringify(credentials)
                }));
                credentials.password = '';
                if (!login.authenticated) throw new Error('Temporary browser session login did not authenticate.');
                evidence.authenticated = true;

                const candidate = await json(await window.fetch(fixture.candidateSummaryPath, {
                    credentials: 'same-origin', cache: 'no-store'
                }));
                if (candidate.state !== fixture.expectedInitialState || candidate.revisionDigest !== fixture.revisionDigest) {
                    throw new Error('Fixture summary did not expose the expected verified VALIDATED Revision.');
                }
                const beforeResources = await immutableResourceSet(fixture);
                const before = beforeResources.get(fixture.manifestId);
                if (!before) throw new Error('Materialized Manifest was absent from the complete Revision resource inventory.');
                if (!/^[0-9a-f]{64}$/.test(candidate.revisionDigest) || !/^[0-9a-f]{64}$/.test(before.digest)) {
                    throw new Error('Fixture returned malformed Revision integrity evidence.');
                }
                evidence.revisionPhases.push({
                    phase: 'VALIDATED', state: candidate.state, revisionDigest: candidate.revisionDigest,
                    manifestDigest: before.digest, manifestBytes: before.byteLength, manifestId: fixture.manifestId,
                    dereferencedResourceCount: beforeResources.size
                });
                evidence.viewerRequestOffset = evidence.requests.length;
                status.textContent = 'Authenticated; loading exact VALIDATED Manifest…';
                const firstViewerOffset = evidence.requests.length;
                const firstViewerResourceOffset = performance.getEntriesByType('resource').length;
                await initialize(fixture, 'viewer');
                await waitForRequests(
                    viewerName === 'mirador'
                        ? [fixture.manifestId, fixture.imageIds[0], fixture.annotationPageIds[0]]
                        : [fixture.manifestId, fixture.imageIds[0]],
                    firstViewerOffset,
                    firstViewerResourceOffset
                );
                evidence.viewerInitialized = true;

                const seal = await json(await window.fetch(fixture.sealPath, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {'Content-Type': 'application/json', 'X-Yenda-CSRF-Token': login.csrfToken},
                    body: JSON.stringify({expectedRevisionDigest: fixture.revisionDigest})
                }));
                if (!seal.revision || seal.revision.state !== 'SEALED' || seal.revision.revisionDigest !== fixture.revisionDigest) {
                    throw new Error('Deliberate test sealing did not return the expected immutable Revision.');
                }
                const sealedSummary = await json(await window.fetch(fixture.candidateSummaryPath, {
                    credentials: 'same-origin', cache: 'no-store'
                }));
                const afterResources = await immutableResourceSet(fixture);
                const after = afterResources.get(fixture.manifestId);
                const byteIdentical = after && before.digest === after.digest && exactBytesEqual(before.bytes, after.bytes);
                const allResourcesIdentical = resourceSetsEqual(beforeResources, afterResources);
                if (sealedSummary.state !== 'SEALED' || sealedSummary.revisionDigest !== candidate.revisionDigest || !byteIdentical || !allResourcesIdentical) {
                    throw new Error('VALIDATED and SEALED immutable Manifest bytes/identity differ.');
                }
                evidence.revisionPhases.push({
                    phase: 'SEALED', state: sealedSummary.state, revisionDigest: sealedSummary.revisionDigest,
                    manifestDigest: after.digest, manifestBytes: after.byteLength, manifestId: fixture.manifestId,
                    exactBytesEqualToValidated: byteIdentical,
                    allResourceBytesEqualToValidated: allResourcesIdentical,
                    dereferencedResourceCount: afterResources.size
                });

                if (viewerName === 'mirador') {
                    status.textContent = 'Sealed; loading the same URI and bytes in Mirador again…';
					const mountId = revisionViewerMount('sealed');
                    const sealedViewerOffset = evidence.requests.length;
                    const sealedViewerResourceOffset = performance.getEntriesByType('resource').length;
                    await initialize(fixture, mountId);
                    await waitForRequests([fixture.manifestId, fixture.imageIds[0], fixture.annotationPageIds[0]], sealedViewerOffset, sealedViewerResourceOffset);
                    evidence.viewerReloadedAfterSeal = true;
                }

				const publish = await json(await window.fetch(fixture.publishPath, {
					method: 'POST',
					credentials: 'same-origin',
					headers: {'Content-Type': 'application/json', 'X-Yenda-CSRF-Token': login.csrfToken},
					body: JSON.stringify({expectedRevisionDigest: fixture.revisionDigest})
				}));
				if (!publish.revision || publish.revision.state !== 'PUBLISHED' || publish.revision.revisionDigest !== fixture.revisionDigest) {
					throw new Error('Deliberate test publication did not return the exact previewed Revision.');
				}
				const publishedSummary = await json(await window.fetch(fixture.candidateSummaryPath, {
					credentials: 'same-origin', cache: 'no-store'
				}));
				if (publishedSummary.state !== 'PUBLISHED' || publishedSummary.revisionDigest !== fixture.revisionDigest || !publishedSummary.publiclyAvailable) {
					throw new Error('Published summary did not expose the expected public immutable Revision.');
				}

				const logout = await window.fetch('/api/browser/session', {
					method: 'DELETE',
					credentials: 'same-origin',
					headers: {'X-Yenda-CSRF-Token': login.csrfToken}
				});
				if (!logout.ok) throw new Error(`Could not clear the test session before public viewer proof (${logout.status}).`);
				evidence.authenticated = false;
				evidence.sessionClearedBeforePublicViewer = true;

				const publicResponse = await window.fetch(fixture.manifestId, {
					credentials: 'omit', headers: {Accept: 'application/ld+json'}, cache: 'no-store'
				});
				evidence.anonymousPublishedManifestStatus = publicResponse.status;
				const publicCache = publicResponse.headers.get('cache-control') || '';
				evidence.anonymousPublishedCacheControl = publicCache;
				if (!publicResponse.ok || publicResponse.headers.get('access-control-allow-origin') !== '*'
					|| !/\bpublic\b/.test(publicCache) || !/\bno-cache\b/.test(publicCache)
					|| !/\bmax-age=0\b/.test(publicCache) || !/\bmust-revalidate\b/.test(publicCache)
					|| /\bimmutable\b/.test(publicCache)) {
					throw new Error('Published Manifest did not expose the required anonymous cache/CORS contract.');
				}
				const publicBytes = new Uint8Array(await publicResponse.arrayBuffer());
				const publicDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', publicBytes)))
					.map((value) => value.toString(16).padStart(2, '0')).join('');
				const publicResources = await immutableResourceSet(fixture);
				const publishedByteIdentical = publicDigest === before.digest && exactBytesEqual(publicBytes, before.bytes);
				const allPublishedResourcesIdentical = resourceSetsEqual(beforeResources, publicResources);
				if (!publishedByteIdentical || !allPublishedResourcesIdentical) {
					throw new Error('Publishing changed immutable Revision resource bytes.');
				}
				evidence.revisionPhases.push({
					phase: 'PUBLISHED', state: publishedSummary.state, revisionDigest: publishedSummary.revisionDigest,
					manifestDigest: publicDigest, manifestBytes: publicBytes.byteLength, manifestId: fixture.manifestId,
					exactBytesEqualToValidated: publishedByteIdentical,
					allResourceBytesEqualToValidated: allPublishedResourcesIdentical,
					dereferencedResourceCount: publicResources.size,
					anonymous: true
				});

				if (viewerName === 'mirador') {
					status.textContent = 'Published; loading anonymously in Mirador…';
					const mountId = revisionViewerMount('published');
					const publicViewerOffset = evidence.requests.length;
					const publicViewerResourceOffset = performance.getEntriesByType('resource').length;
					await initialize(fixture, mountId);
					await waitForRequests([fixture.manifestId, fixture.imageIds[0], fixture.annotationPageIds[0]], publicViewerOffset, publicViewerResourceOffset);
					evidence.viewerReloadedAfterPublish = true;
				}
                evidence.fixture = fixture;
                syncResources();
                syncEvidence();
                status.textContent = viewerName === 'mirador'
					? 'Mirador loaded the exact previewed Revision anonymously after publication.'
					: 'Viewer loaded the immutable Revision; publication preserved its URI and exact bytes.';
            } catch (error) {
                evidence.errors.push({type: 'harness', message: String(error && error.stack || error)});
                syncEvidence();
                status.textContent = `Harness failed: ${error.message || error}`;
                status.classList.add('error');
                originalConsole.error(error);
            }
        }
    };
}());
