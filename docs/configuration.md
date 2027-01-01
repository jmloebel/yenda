# Configuration and optional features

Docker uses private `.env.docker` plus file-backed generated secrets. Native
installs use `.env.local` or a protected service environment. Never commit these
files. Configuration changes need cache refresh/restarted workers in native
mode, or service recreation in Docker. Keep APP_SECRET and persistent stores
stable through updates; changing them is not a routine deployment step.

## Core settings

| Setting | Purpose |
|---|---|
| `YENDA_URL` (Docker) | Final origin, localhost for evaluation, HTTPS for hosted use |
| `YENDA_DATA_DIR` (Docker) | Persistent installation, database, media, secrets and state |
| `DATABASE_URL` (native) | Dedicated least-privileged runtime database connection |
| `APP_ENV=prod`, `APP_DEBUG=0` | Production error handling; never expose debug publicly |
| `YENDA_STORAGE_DIR` | Authoritative private media tree, outside DocumentRoot |
| `YENDA_CANONICAL_ORIGIN` | Validated browser/API origin |
| `YENDA_TRUSTED_PROXIES` | Only the actual proxy addresses, never all Internet clients |
| `YENDA_PHP_CLI_BINARY` (native) | Optional absolute CLI used for background jobs |

The repository `.env` has non-secret, fail-closed defaults, not a working
production credential. Copy the native example and replace its placeholders.

## Reviewed local research assistance

Enable `YENDA_RESEARCH_ASSISTANCE_ENABLED=1`, then opt in per Project as its
Admin. Docker/fresh native setup installs the reviewed registry independently
of the flag. For an existing native database, back up first and inspect:

```sh
php bin/console app:research-assistance:schema --dry-run --env=prod --no-debug
```

Only during an approved maintenance window, with temporary schema privileges:

```sh
php bin/console app:research-assistance:schema --install --confirm=install-yenda-research-assistance-v1 --env=prod --no-debug
```

It refuses partial/incompatible profiles; do not force a repair. Run Tesseract
with German/English data locally and supervise `app:research-assistance-worker`.
On Linux, default paths are `/usr/bin/tesseract` and
`/usr/share/tesseract-ocr/5/tessdata`; adapt `YENDA_OCR_COMMAND` and
`YENDA_OCR_TESSDATA_DIR` for your installation. Browser polygon runtime/model
files are bundled and integrity checked; no remote model provider is configured.

## IIIF publication

Private live IIIF requires authenticated Project access. Immutable Publications
are a separate workflow gated by `YENDA_PUBLICATION_ENABLED`, a stable
`YENDA_PUBLICATION_ORIGIN`, a private `YENDA_PUBLICATION_STORAGE_DIR` and exact
registry readiness. Anonymous immutable delivery also needs
`YENDA_PUBLIC_IIIF_ENABLED=1` and an explicitly **PUBLISHED** Revision; enabling
a flag alone does not publish a Project. Withdrawal requires origin revalidation
but cannot recall third-party copies.

The default Compose profile hard-disables both publication gates. A competent
operator must explicitly override the affected service environments consistently
and test private/public/withdrawn access before enabling hosted publication.
Do not expose the artifact directory as static files. See [architecture](architecture.md).

## Account security and email

Existing browser sessions use HttpOnly cookies; legacy Basic clients retain
their API authentication. Login failures are throttled. Keep session storage,
revocation state and secrets stable across code deployments.

Password recovery needs `YENDA_ACCOUNT_RECOVERY_ENABLED`, a validated
`YENDA_ACCOUNT_RECOVERY_PUBLIC_URL`, `YENDA_ACCOUNT_RECOVERY_FROM_EMAIL` and an
operational `MAILER_DSN`. MFA/passkeys and adaptive credentials are separately
gated and require their exact additive storage/key configuration. They are not
enabled by fresh setup or the default Compose profile. Consult the command's
`--help` and review its schema plan/backups before an opt-in rollout; never
enable a flag with missing keys or tables. Check `/sysop/` operational status.

## Local development and debug conveniences

Debug auto-login credentials are empty by default. The application additionally
requires its debug configuration and a loopback host. Never configure auto-login
on a public deployment. UI language selection and researcher preferences are
independent of debug behavior.
