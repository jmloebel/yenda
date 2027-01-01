# Contributing to Yenda

Please discuss substantial changes in an Issue first. Send focused pull
requests with a description of the user workflow, tests and failure behavior.
Do not include real research data, credentials, database dumps or local logs.

## Development setup

Use PHP 8.4.1+, Composer 2 and a supported Node runtime (see `package.json`).
PHP needs ctype, iconv, OpenSSL, pcntl, PDO MySQL/SQLite, mbstring, intl, zip,
DOM/XML and Imagick. MariaDB is needed for database integration tests.

```sh
composer install --no-scripts
npm ci --ignore-scripts
mkdir -p var/cache var/log var/sessions
npm run vendor:check
npm test
php bin/console lint:container
```

The default suite uses synthetic fixtures and temporary SQLite databases.
Integration tests own disposable MariaDB instances and must run as a non-root
developer, never against an existing database:

```sh
npm run test:native-installation
npm run test:docker-first-run-mariadb
```

For image/runtime lifecycle checks use `tests/docker/first-run-setup.sh` and
`tests/docker/lifecycle.sh` on a disposable host with the supported Docker
plugins. These build/run containers and require sufficient disk space. Browser
workflows can be exercised with `npm run test:editor-browser`; read the harness
output and do not use a real research installation as its fixture.

## Compatibility and safety rules

- The legacy HyperImage data model and existing `/api/legacy` contracts remain authoritative.
  Preserve permissions, PeTAL round trips, rich-text chunks and unchanged polygon bytes.
- Never silently normalize existing records. Do not use ORM schema-force
  commands in startup or deployment. Migrations need a reviewed, additive or
  explicitly approved maintenance plan and executable failure tests.
- Optional research assistance requires human review. Suggestions must not
  become authoritative without the normal user save workflow.
- Private research stays private. IIIF availability is not publication consent.
- Keep English and German UI messages synchronized and preserve keyboard,
  focus, contrast, error recovery and the existing client look and feel.
- Browser runtime libraries are committed, locally served build artifacts.
  Update locks deliberately, run `npm run vendor:sync`, then `vendor:check`,
  security audits and relevant tests. Do not add runtime CDN/model downloads.
- Keep dependency notices and provenance. Report vulnerabilities privately.

Update the release version/build consistently in the browser, PHP, Compose and
release/qualification contracts. Build numbers are monotonically increasing
release identifiers, **not Git commit counts**. Every change commit must advance
the build; historical readable-release entries remain intact. Tests verify the
identity independently of the repository's history length.

Before a pull request run `composer validate --strict --no-check-publish`,
`composer audit --locked`, `npm run security:check`, `npm test`, container lint
and relevant integration/browser checks. Explain checks you could not run.
Never claim full browser or IIIF conformance from JSON shape or unit tests alone.

By contributing, you agree to license your contribution under Apache-2.0.
No contributor license agreement is currently required.
