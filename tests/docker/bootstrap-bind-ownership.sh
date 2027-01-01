#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
fixture=$(mktemp -d "$root/var/yenda-bootstrap-bind.XXXXXX")
cleanup() { rm -rf -- "$fixture"; }
trap cleanup EXIT HUP INT TERM

mkdir -p \
    "$fixture/database" "$fixture/media" "$fixture/publications" \
    "$fixture/application-state/installation" "$fixture/application-state/sessions" \
    "$fixture/application-state/browser-session-revocations" "$fixture/application-state/browser-mfa" \
    "$fixture/application-state/browser-passkeys" "$fixture/application-state/account-recovery-tokens" \
    "$fixture/application-state/account-security-events" "$fixture/application-state/browser-notification-tokens" \
    "$fixture/application-state/security-rate-limits" "$fixture/application-state/legacy-notifications" \
    "$fixture/application-state/legacy-export-jobs" "$fixture/application-state/publication-preview-jobs" \
    "$fixture/application-state/research-search" "$fixture/application-state/operational/assurance" \
    "$fixture/application-state/operational/status" "$fixture/application-state/operational/incidents" \
    "$fixture/application-state/operational/logs" "$fixture/secrets/application" \
    "$fixture/secrets/database" "$fixture/secrets/setup-web" "$fixture/secrets/setup-worker" \
    "$fixture/secrets/setup-database" "$fixture/secrets/operations"
chmod -R go-rwx "$fixture"

# Reproduce the residue created by the former bootstrap on ownership-
# virtualizing bind mounts. The fixed bootstrap must preserve these bytes and
# prove service access instead of demanding a host-visible numeric owner.
legacy_secret=$(php -r 'echo bin2hex(random_bytes(32));')
printf '%s' "$legacy_secret" > "$fixture/secrets/application/app-secret"
chmod 0400 "$fixture/secrets/application/app-secret"
legacy_secret_hash=$(php -r 'echo hash_file("sha256", $argv[1]);' "$fixture/secrets/application/app-secret")

run_bootstrap() {
    docker run --rm --entrypoint /usr/local/bin/yenda-bootstrap --user 0:0 \
        --network none --read-only --cap-drop ALL --cap-add CHOWN \
        --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add SETUID --cap-add SETGID \
        --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=0700 \
        --mount "type=bind,src=$fixture,dst=/data" \
        yenda-self-hosted:local /data
}

run_bootstrap
app_secret_before=$(php -r 'echo hash_file("sha256", $argv[1]);' "$fixture/secrets/application/app-secret")
[ "$legacy_secret_hash" = "$app_secret_before" ] || { echo 'Bootstrap changed the pre-existing APP_SECRET.' >&2; exit 1; }
run_bootstrap
app_secret_after=$(php -r 'echo hash_file("sha256", $argv[1]);' "$fixture/secrets/application/app-secret")
[ "$app_secret_before" = "$app_secret_after" ] || { echo 'Idempotent bootstrap changed APP_SECRET.' >&2; exit 1; }

docker run --rm --entrypoint sh --user 10001:10001 \
    --mount "type=bind,src=$fixture/application-state/installation,dst=/state" \
    --mount "type=bind,src=$fixture/secrets/application,dst=/secrets,readonly" \
    yenda-self-hosted:local -ec 'test -r /state/state.json; test -w /state; test -r /secrets/app-secret'

printf '%s\n' 'Bootstrap bind ownership accepted: prior root-owned residue, idempotency and non-root service access.'
