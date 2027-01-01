# Third-party acknowledgements

Yenda's Apache-2.0 license applies to Yenda's own code, not to every component
of an operating-system/container image or to user research content.

Locked browser packages and versions are recorded in `package-lock.json` and
the two `vendor-manifest.json` files. PHP packages are recorded in
`composer.lock`. The release includes applicable bundled notices and original
source headers. These must remain in redistributed builds and publication
packages. Font Awesome includes separate code/font/icon licenses.

The [machine-readable dependency license inventory](../THIRD-PARTY-LICENSES.json)
is generated from both lockfiles, includes development dependencies, and is an
inventory rather than a substitute for each upstream license's full terms.

In particular:

- Symfony, Doctrine and the remaining PHP ecosystem retain their package licenses.
- jQuery, Bootstrap, Summernote, RequireJS and other browser dependencies retain
  their MIT/BSD/other package notices, not a substituted Yenda copyright.
- Leaflet and its plugins retain their source/package licenses.
- DOMPurify retains its dual-license notice; Mirador and its merge adapter have
  explicit notice files under `public/libs/`.
- MediaPipe Tasks Vision, the bundled MagicTouch model and associated provenance
  have Apache-2.0 notices under `public/third-party/mediapipe/` and a verified
  artifact contract under `resources/research-assistance/`.
- The separate MariaDB image includes GPL-licensed database components. A
  container label is not a substitute for their redistribution/source obligations.
- The photograph on the title (login) screen, `public/img/login-backdrop.jpg`, is
  [Camera, luggage, Polaroid photos](https://pixabay.com/photos/camera-luggage-polaroid-photos-514992/)
  by [congerdesign](https://pixabay.com/users/congerdesign-509903/) on Pixabay.
  It was published there on 2014-11-04. Pixabay's
  [terms](https://pixabay.com/service/terms/) place content published before
  2019-01-09 under
  [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- The included demo project and the screenshots in the README use the same
  photograph. The demo's rights are recorded beside it in
  `public/app/demo/yenda-demo-v1/NOTICE.md`.

Before publishing binary/container distributions, retain the dependency license
inventory, SPDX SBOM and exact corresponding upstream source references for
that release. Do not advertise third-party models or data as authored by the
Yenda maintainers. Review inherited artwork and historical source attribution
as part of the release's legal approval; automated inventory is not legal clearance.
