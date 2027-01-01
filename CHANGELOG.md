# Release notes

## 3.87.44 · Build 391 — Community release candidate

This release brings the browser-based Yenda editor, HyperImage legacy-compatible Symfony
service, separate Sysop interface, Docker first-run setup, guarded native
installer, coordinated backup/recovery tools, offline web publications,
multilingual editing, reviewed local research assistance and optional immutable
IIIF publication workflow into one source distribution.

This is the beginning of the public repository history.
Existing installations retain their versioned schema and data compatibility.
See [operations](docs/operations.md) before upgrading.

### Release boundaries

- Default Compose enables neither public IIIF nor account mail/MFA/passkeys.
  These require deliberate operator configuration and, where applicable,
  reviewed additive schema installation.
