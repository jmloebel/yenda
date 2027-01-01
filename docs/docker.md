# Docker installation

## Requirements

Use Docker Engine 29.7.2+, Compose 5.4+ and Buildx 0.36.1+. Docker Desktop bundles
these tools; start its application and wait for the engine. Linux installations
need both `docker-compose-plugin` and `docker-buildx-plugin` from Docker's
[official repository](https://docs.docker.com/engine/install/ubuntu/).
The image targets Linux amd64 and arm64. Qualification of a particular signed
release is separate from the ability to build its source locally.

Allow at least 4 GiB RAM and 10 GiB disk plus research data, build cache and
backups. The first build needs Internet access for pinned bases and locked
packages. It does not require PHP, Node or Composer on the host.

## Install

```sh
git clone https://github.com/jmloebel/yenda.git
cd yenda
bin/yenda-docker doctor
test -f .env.docker || cp .env.docker.example .env.docker
bin/yenda-docker start
```

Open [http://localhost:8080](http://localhost:8080), choose the Sysop password and
first Project. Setup refuses an occupied/incompatible database and revokes its
temporary setup account after completion. Research lives below `YENDA_DATA_DIR`
(`./yenda-data` by default). Keep the same directory and `.env.docker` on restart:

```sh
docker compose --env-file .env.docker ps
docker compose --env-file .env.docker stop
docker compose --env-file .env.docker up -d --wait
```

Normal startup installs only reviewed schema extensions/migrations through the
isolated one-shot `migrations` service. It never derives destructive DDL from
ORM metadata, resets an existing database or silently normalizes research data.
Do not delete data, secrets or installation state when troubleshooting.

## Research assistance

Set `YENDA_RESEARCH_ASSISTANCE_ENABLED=1` in `.env.docker`, then recreate the
services with `docker compose --env-file .env.docker up -d --wait`. As Project
Admin, enable the desired tasks under **Project settings → Research assistance**.
The image includes Tesseract and German/English models. Browser polygon assets
are bundled. No installed instance fetches scripts/models from Google.
Suggestions change only ordinary drafts until the researcher reviews and saves.

## Hosting on a server

Keep `YENDA_HTTP_BIND=127.0.0.1`; do not expose the database. Set `YENDA_URL` to
the final HTTPS origin before setup. Place a TLS reverse proxy in front of
loopback port 8080, including WebSocket forwarding for `/api/legacy/notification`.
Adapt `resources/docker/apache-yenda-https.conf.example`, validate its hostnames,
certificate paths and trusted proxy configuration, then test before reloading
Apache. Obtain certificates using your established ACME procedure.

Never trust arbitrary forwarded headers. A remote workstation opening a
loopback-only installation needs the configured HTTPS hostname, not its own
`localhost`. Keep backups off-host and test restoration before inviting users.
See [configuration](configuration.md) and [operations](operations.md).

## Troubleshooting

Run `bin/yenda-docker doctor` first. A missing Docker socket means the selected
daemon is not running; check `docker info` and `docker context ls`. Start the
intended Docker Desktop/Colima engine rather than switching contexts blindly.

On macOS, `docker-credential-desktop` must be reachable from the host terminal.
The Yenda helper checks the standard Docker.app path. For raw Compose commands,
repair the installed CLI PATH, for example for a standard installation:

```sh
export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"
command -v docker-credential-desktop
```

Do not remove Docker's credential store or disable TLS to make pulls work.

For setup/upgrade failures:

```sh
docker compose --env-file .env.docker ps -a
docker compose --env-file .env.docker logs --no-color --tail=100 bootstrap setup migrations web
docker compose --env-file .env.docker exec -T web sh -c 'tail -n 100 /app/var/log/prod.log'
```

Persistent logs are under
`yenda-data/application-state/operational/logs/` on the host (if the process
started far enough to create them). Save the browser's reference ID and redact
secrets/research material before sharing logs.

Ownership refusals protect existing secrets and data. Do not run `chmod -R 777`,
reset setup or delete state. Check the exact path/mode/owner and seek support.
Docker Desktop can virtualize bind-mount ownership; blanket recursive ownership
changes are not an appropriate repair.

For a **verified completed first seed** requiring reconciliation, inspect using
the entrypoint so the fresh console receives its file-backed environment:

```sh
docker compose --env-file .env.docker exec -T setup /usr/local/bin/yenda-entrypoint setup-console app:docker-setup-recover --reference=REFERENCE --no-interaction
```

Only if that inspection reports a safe exact seed and you intend to finish it:

```sh
docker compose --env-file .env.docker exec -T setup /usr/local/bin/yenda-entrypoint setup-console app:docker-setup-recover --reference=REFERENCE --confirm='FINISH VERIFIED SETUP REFERENCE' --no-interaction
```

Replace both occurrences of `REFERENCE` with the actual reference. Recovery
does not reset arbitrary research-bearing installations. Keep the database and
file stores intact if verification refuses.
