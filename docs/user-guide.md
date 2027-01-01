# Researcher quick guide

## Your first session

Sign in, choose a Project, then use the edit perspective. Its Group browser
organizes research content; the Import Group contains newly created/imported
material. Create a regular Group for a research selection and drag items into
it. Regular Groups can be reordered; Import/Trash have their own semantics.

An Object can contain several Views (images or Inscriptions). Open its Object
Editor to manage Views and multilingual metadata. The Layer Editor adds regions
on an image, annotation text, colors and links. Save commits a draft; Cancel or
Reset must not silently save it. Content in Trash cannot be edited/opened as
ordinary active content. Emptying Trash is destructive: verify the selection.

Use the globe to switch the interface between English and German. Metadata
languages are the Project's languages, selected separately in each editor.
Rich-text controls support Yenda's existing formatting and literal chunks;
formatting does not change the authoritative data model.

## Drawing and linking

Draw/select polygons in the Layer Editor. Selected polygons can be moved as
well as edited point by point. Tool help explains the current controls. A link
can target another Object, View or Layer. Following a Layer link highlights
the target; on an already displayed image, it preserves your zoom unless a
zoom-out is needed to reveal the whole region. Annotation windows remain
draggable and accessible within the viewer.

Tags, search and Light Tables help compare and navigate material. The app
silently remembers per-user/per-Project editor windows and selections in this
browser. It does not persist unsaved research edits through that convenience.
Use the component title-bar **?** for help, or replay the general tour from
the sidebar. Fullscreen is available from the sidebar where supported.

## Reviewed assistance

Your operator and Project Admin must enable the relevant assistance tasks.
The polygon suggestion uses a browser-local model. OCR scans an image region
or the image underlying an Inscription; review/correct the transcription before
inserting it. Supported recognized formatting is retained conservatively, not
guessed. Evidence extraction copies a passage you deliberately select from an
existing source into a metadata draft; it does not invent scholarly claims.

Suggestions are not saved research results. Use or discard them deliberately,
then save with the normal editor. Stale or conflicting sources/targets require
review again. A failed assistant must never prevent manual editing.

## Sharing results

The preview perspective shows the legacy web publication using the same viewer
as exported packages. In Project settings, create a publication package for
the intended selection. Download/unzip it, and open **offline.html** for local
drive use; **index.html** is the small HTTP entry. The original
`projectdata.json` remains in the package. Inspect the resulting selection and
included linked media before distributing it; exported files are independent
copies and cannot be recalled by later changing server access.

PeTAL is the legacy-compatible research interchange path. Preserve its media
alongside the project data. IIIF Publications are a distinct reviewed immutable
workflow, not the legacy HTML package: when configured, select content, review
dependencies/rights, build/inspect a revision and publish deliberately. Ask your
operator before distributing a public URL for private research.

Project Admins manage only their Project membership/settings. System-wide
users, projects, recovery and operational diagnostics live in the separate
Sysop interface. Report problems with version/build and synthetic steps;
never attach private research or passwords to a public Issue.
