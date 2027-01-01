# Architecture and interoperability

The browser client uses ES modules with locally served libraries. Symfony
controllers and services implement the legacy REST contracts plus additive
browser-session, operational, publication and research-assistance capabilities.
Doctrine maps the authoritative HyperImage/Yenda entities; MariaDB/MySQL stores
the research records, and a private media tree stores their bitstreams.

The separate `/sysop/` app shares the service manager and backend authentication.
Project administration is not a system-user directory. Browser session/CSRF
protection, role and Project authorization apply to additive editor APIs;
legacy Basic callers retain their existing contracts. WebSocket notifications
are separately authenticated and scoped to project changes.

## Preservation boundaries

Objects, Views, Layers/polygon strings, rich-text metadata chunks, Groups,
Texts, URLs, Inscriptions, Tags, Light Tables and links remain Yenda records.
PeTAL round-trip behavior is covered by executable tests. A read or projection
must not silently reserialize/normalize stored research. Identity/Publication/
assistance registries are additive, not parallel replacements for those records.

Docker separates bootstrap, database, one-shot migration authority, setup,
web, notification, job, OCR and explicit operations roles. Runtime identities
cannot manage schema. The native CLI initializer has a separate, explicit
empty-database admission check and uses the same initial research seed.

## IIIF and Web Annotation

Live Presentation 3 projections require authenticated research access.
Object → Manifest; image View → Canvas with painting AnnotationPage; Layer →
annotations using Canvas-bounded selectors. Internal links use `linking`:
Object destinations are Manifests, Views are Canvases and Layers are
SpecificResources selecting destination regions. Unsupported destinations are
not invented as IIIF resources. Research concepts that do not fit Presentation
are represented through the separate versioned Yenda research graph where
supported, rather than invented IIIF properties.

Immutable publication builds capture a consistent source and media, materialize
content-addressed artifacts, verify integrity, and require deliberate sealing
and publication. Anonymous access requires both operator opt-in and published
lifecycle state. Artifact bytes stay outside the static web root; withdrawal
is checked at the origin, with revalidation required for public resources.

The implementation includes fixtures, malformed/unsafe-input tests, integrity
tests and a real-viewer harness (`npm run iiif:viewer-harness`). These support
specific interoperability claims, not blanket certification. Direct images are
not IIIF Image API services. Private Yenda authentication is not an implementation
of IIIF Authorization Flow. See the normative
[Presentation 3](https://iiif.io/api/presentation/3.0/),
[Image 3](https://iiif.io/api/image/3.0/) and
[Web Annotation](https://www.w3.org/TR/annotation-model/) specifications.

## Human-reviewed assistance

Browser segmentation uses bundled JavaScript/WASM/model assets. OCR uses a
bounded local Tesseract worker. Metadata extraction is tied to exact existing
evidence. No arbitrary remote model endpoint or runtime script download is
configured. Suggestion review and provenance are additive; authoritative writes
still go through the existing save transaction. Guests cannot adopt suggestions.

## Testing

`npm test` covers editor behavior, legacy contracts, PeTAL, authentication,
publication privacy/integrity and deployment custody using synthetic fixtures.
The community tree excludes internal planning-document/history contracts, not
the executable PeTAL and research/API failure-path tests. Maintainers should
also run disposable MariaDB, HTTP/FPM, Docker lifecycle and browser qualification
appropriate to the change; a unit-test pass is not deployment qualification.
