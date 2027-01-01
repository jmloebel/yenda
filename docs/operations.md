# Backup, updates and recovery

Research is the database **and** its media, immutable publication artifacts,
installation identity, required continuity state and secrets. Code, images or
a database dump alone are not a complete installation backup.

## Docker custody

Create a private backup encryption key outside `YENDA_DATA_DIR` using your
organization's secret-management procedure. Keep a separate recoverable copy;
losing it makes the encrypted secret payload unrecoverable. Supply only its
absolute file path, never its contents, to the host coordinator.

```sh
bin/yenda-docker backup --key-file /secure/off-data/yenda-backup.key
bin/yenda-docker verify BACKUP_ID --key-file /secure/off-data/yenda-backup.key
```

The coordinator stops writers, dumps the database, stops MariaDB for physical
capture, records file hashes and encrypts secrets, then verifies the set before
restarting prior services. Only a completed verified set is a backup. Copy it
off-host, verify that copy, and rehearse restoration on a separate host.
Research media/database files are not all encrypted by this format; protect
the entire backup's access and encryption at rest according to your policy.

Restore replaces the installation and requires an exact confirmation plus a
separate verified pre-restore safety backup:

```sh
bin/yenda-docker restore BACKUP_ID --key-file /secure/off-data/yenda-backup.key \
  --confirm 'REPLACE YENDA INSTALLATION <current-id>'
```

Replace the installation ID from the read-only status. Interrupted switching
fails closed; use `bin/yenda-docker recover BACKUP_ID --key-file ...` only after
reviewing the reported operation. Short-lived sessions/tokens/jobs are not
preserved as active logins by restore. Do not call internal `restore-offline`
or dump phases directly; they do not coordinate writers.

## Docker updates

Review the release notes, preserve `.env.docker`/data, retain the old images and
take an independent verified backup first. Obtain the exact reviewed candidate.
For source builds, update the checkout and build while old containers run:

```sh
git pull --ff-only
docker compose --env-file .env.docker build
bin/yenda-docker preflight
```

Preflight is read-only and checks release compatibility, database shape,
administrator continuity, stores, secrets, journals and capacity. Activate only
after it passes:

```sh
bin/yenda-docker update --key-file /secure/off-data/yenda-backup.key \
  --confirm 'ACTIVATE YENDA <candidate-version>'
```

Use the exact version reported by preflight. The update takes a mandatory
safety backup, runs the isolated reviewed schema gate, health-checks all roles,
and records its update ID. It restores exact prior images on compatible failure.
Rollback is explicit, compatibility bounded and itself backed up:

```sh
bin/yenda-docker rollback UPDATE_ID --key-file /secure/off-data/yenda-backup.key \
  --confirm 'ROLL BACK YENDA UPDATE UPDATE_ID'
```

Do not prune old images or remove persistent data as part of an update. A
future incompatible schema change needs its own reviewed recovery plan; code
rollback is not a database downgrade. Ordinary `up --build` is not a substitute
for the coordinated update/safety-backup workflow on a research installation.

Signed images may be selected through `bin/yenda-release verify` and `configure`
only when an actual matching release JSON, Sigstore bundle and qualification
evidence have been published. Never trust a floating tag or assume that GHCR
images exist merely because the workflow is included in source.

## Native updates

Keep a deployment-owned code release separate from shared private `.env.local`,
media, publications, logs, sessions, job/state and revocation stores. Back up
the database and those stores together with all writers stopped. Test restoring
that set to a separate host. Do not change APP_SECRET or clear session/revocation
directories for an ordinary update.

1. Review target release notes and exact additive migration/feature requirements.
2. Prepare a new code release, install the locked Composer dependencies with
   `--no-scripts`, validate platform requirements and lint its container.
3. Stop writers for any approved schema maintenance; apply only the reviewed
   committed plan with temporary schema authority. Do not derive a production
   migration from an ORM diff or use `doctrine:schema:update --force`.
4. Use the DML-only runtime account, clear/warm the **new release's** cache,
   and run `app:production:preflight --require-project-data`.
5. Activate the code release atomically, validate/reload FPM/Apache to avoid
   stale OPcache and restart notification/OCR workers with the same config.
6. Verify login, Project selection, media upload, saves, notifications, exports
   and enabled assistance; watch private logs for failures.

Normal native startup never initializes or synchronizes the database. The
fresh installer refuses existing installations. Retain the old code release
for rollback, but never roll back code across incompatible persistence changes
without an explicitly verified restore/forward plan. Shared-store ownership
must remain correct through release switches.
