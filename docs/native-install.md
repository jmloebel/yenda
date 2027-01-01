# Native server installation

This guide is for an operator comfortable with PHP, MariaDB, Apache and Linux
permissions. Docker is the shorter path for a first evaluation. Back up existing
research before any update; the fresh installer below is **not an upgrade**.

## 1. Prepare the host

Use a supported Linux release, PHP **8.4.1 or newer 8.x** (CLI and FPM with the
same extensions), Composer 2, Apache 2.4 and MariaDB/MySQL. MariaDB 11.8 LTS is
the Docker distribution's database baseline. Install PHP ctype, iconv, OpenSSL,
pcntl for CLI workers, PDO MySQL, mbstring, intl, zip, DOM/XML and Imagick.
The OS packages usually include CLI, FPM, MySQL, XML, mbstring, intl, zip and
Imagick packages; names depend on the distribution/PHP repository. Do not
assume Ubuntu's default PHP meets the minimum; check `php --version` and FPM.

For OCR install `tesseract-ocr`, `tesseract-ocr-deu` and `tesseract-ocr-eng`.
Node is needed only to develop/rebuild browser dependencies, not to serve the
committed browser assets. Provision TLS and a private database network.

## 2. Prepare code and private stores

The examples use `/srv/yenda/app`, the Apache/FPM identity `www-data`, and
private writable stores outside `public/`. Adapt these consistently.

```sh
sudo install -d -m 0755 /srv/yenda
sudo install -d -o "$(id -un)" -g "$(id -gn)" -m 0755 /srv/yenda/app
git clone https://github.com/jmloebel/yenda.git /srv/yenda/app
cd /srv/yenda/app
```

Run these steps as a dedicated deployment account, **not as root or the web
user**. Web code should be readable, not writable, by `www-data`.

```sh
composer install --no-dev --no-scripts --no-interaction --prefer-dist --classmap-authoritative
composer check-platform-reqs --no-dev
sudo install -d -o www-data -g www-data -m 0700 var var/cache var/log var/sessions
sudo install -d -o www-data -g www-data -m 0700 /srv/yenda/media /srv/yenda/publications
```

Create `/srv/yenda/app/.env.local` using a secure editor. It must be readable
only by the deployment account and application identity, not the public. Start
from `resources/native/env.local.example`. Generate a unique secret with
`php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'` and paste it into the file;
never reuse the sample text. Use the final HTTPS origin and an explicit
`YENDA_STORAGE_DIR=/srv/yenda/media`. URL-encode database credentials.

Do not put credentials in a shell argument, Git, a web-accessible file or an
Issue. Grant the runtime user traversal/read/write on its own private stores;
do not grant global write access or use `chmod -R 777`.

## 3. Initialize a NEW database only

As database administrator, create a dedicated database and temporary initializer
account. Replace the password through your protected database administration
session; do not use this literal example in a real installation.

```sql
CREATE DATABASE yenda CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'yenda_install'@'localhost' IDENTIFIED BY 'REPLACE_WITH_RANDOM_INSTALLER_PASSWORD';
GRANT ALL PRIVILEGES ON yenda.* TO 'yenda_install'@'localhost';
```

Temporarily configure `.env.local` to connect as this schema-scoped initializer.
The installer needs complete visibility of tables, views, routines, triggers
and events, not server-wide administration. Verify the DSN's host matches the
database account restriction (`localhost`/socket versus TCP).

Run from the application directory as the application identity:

```sh
sudo -u www-data php bin/console app:installation:initialize --env=prod --no-debug
sudo -u www-data php bin/console app:installation:initialize --env=prod --no-debug \
  --apply --database yenda --confirm 'INITIALIZE EMPTY DATABASE yenda' \
  --first-name 'Research' --last-name 'Administrator' \
  --email admin@example.org --project-title 'Research project' \
  --language en --additional-language de
```

The first command is read-only. The second prompts twice for the Sysop password
without echo and refuses any occupied database. It installs the exact reviewed
base, optional registries and migration baseline, then seeds one Sysop and
Project. Features remain disabled. DDL failures may leave a partial schema;
the command never clears it. Preserve it and investigate rather than resetting.

Now create a separate runtime account:

```sql
CREATE USER 'yenda_app'@'localhost' IDENTIFIED BY 'REPLACE_WITH_DIFFERENT_RANDOM_PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE ON yenda.* TO 'yenda_app'@'localhost';
DROP USER 'yenda_install'@'localhost';
```

Change `.env.local` to the runtime credential. Do not serve web requests with
the initializer account. Existing installations skip this whole section and
use the [update/maintenance procedure](operations.md#native-updates).

## 4. Configure Apache, PHP and workers

Adapt `resources/native/apache.conf.example` to the installed FPM version,
server name and certificate paths. The DocumentRoot must be
`/srv/yenda/app/public`, **never the project directory**. Enable `headers`,
`proxy`, `proxy_fcgi`, `proxy_http`, `proxy_wstunnel`, `rewrite`, and TLS support
as required by the site. Use your normal ACME/certificate workflow. Validate
`apachectl configtest` and the FPM configuration before reloading them.

Set PHP `memory_limit=512M`, `max_execution_time=300`,
`upload_max_filesize=512M`, `post_max_size=520M`, `expose_php=Off`, and a private
session directory with `session.gc_maxlifetime=2592000`. FPM and CLI workers must
share configuration, private stores and the same application user. Preserve
session files and the APP_SECRET through releases. Ensure platform session
cleanup does not use a shorter lifetime. TLS cookies must be secure/HttpOnly.

Install the notification and optional OCR service examples from
`resources/native/` after adapting the absolute paths. Run the notification
server at loopback port 8081 and proxy its exact WebSocket route through Apache.
Use systemd to restart workers after code/configuration updates. Native export
and publication jobs default to supervised-by-lifetime-lock detached CLI work;
set `YENDA_PHP_CLI_BINARY` to the correct absolute PHP CLI if automatic discovery
is unsuitable. Do not select queue mode without supervising its queue worker.

```sh
sudo -u www-data php bin/console cache:clear --env=prod --no-debug
sudo -u www-data php bin/console cache:warmup --env=prod --no-debug
sudo -u www-data php bin/console app:production:preflight --require-project-data --env=prod --no-debug
```

After installing adapted service files, run `sudo systemctl daemon-reload` and
enable/start `yenda-notifications`; enable/start `yenda-assistance` only when
research assistance is configured. Reload FPM and Apache after validation.

## 5. Verify before inviting researchers

Open the HTTPS origin, sign in as `sysop`, inspect `/sysop/`, upload one test
image, create/save a Layer and verify it after reload. Check a second browser
session receives the change notification, and that anonymous API access fails.
Download a small PeTAL/web publication; open its `offline.html` from local disk.
Configure [independent backups](operations.md), then test restoration on a
separate host. Use synthetic data for these checks.
