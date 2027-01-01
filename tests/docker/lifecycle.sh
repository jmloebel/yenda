#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
data=$(mktemp -d "${TMPDIR:-/tmp}/yenda-f5t1.XXXXXX")
project="yenda-f5t1-$$"
port=${YENDA_TEST_HTTP_PORT:-$(php -r '$s=stream_socket_server("tcp://127.0.0.1:0",$e,$m); echo parse_url(stream_socket_get_name($s,false),PHP_URL_PORT); fclose($s);')}

if [ -n "${COMPOSE_BIN:-}" ]; then
    [ -x "$COMPOSE_BIN" ] || { echo "COMPOSE_BIN is not executable: $COMPOSE_BIN" >&2; exit 2; }
    compose() { "$COMPOSE_BIN" -p "$project" -f "$root/compose.yaml" "$@"; }
elif docker compose version >/dev/null 2>&1; then
    compose() { docker compose -p "$project" -f "$root/compose.yaml" "$@"; }
else
    echo 'Docker Compose is required (or set COMPOSE_BIN to the official standalone binary).' >&2
    exit 2
fi

export YENDA_DATA_DIR="$data/data"
export YENDA_HTTP_BIND=127.0.0.1
export YENDA_HTTP_PORT="$port"
export YENDA_URL="http://localhost:$port"

cleanup() {
    compose down --remove-orphans >/dev/null 2>&1 || true
    rm -rf -- "$data"
}
trap cleanup EXIT HUP INT TERM

wait_stack() {
    compose up -d --wait --wait-timeout 300
    curl --fail --silent --show-error --max-time 5 "http://127.0.0.1:$port/health/ready" \
        | php -r '$d=json_decode(stream_get_contents(STDIN),true); exit(in_array(($d["status"]??null),["unclaimed","claimable"],true) && ($d["setupRequired"]??null)===true ? 0 : 1);'
}

schema_count() {
    compose exec -T database sh -ec '
        export MYSQL_PWD="$(tr -d "\r\n" < /run/yenda-secrets/root-password)"
        mariadb --batch --skip-column-names --user=root --database=information_schema \
          --execute="SELECT COUNT(*) FROM TABLES WHERE TABLE_SCHEMA = '\''yenda'\''"
    '
}

fingerprint() {
    compose run --rm --no-deps --entrypoint sh bootstrap -ec '
        paths="/data/secrets /data/application-state/installation /data/media/.lifecycle-sentinel /data/publications/.lifecycle-sentinel /data/application-state/sessions/.lifecycle-sentinel /data/database/mariadb_upgrade_info"
        find $paths -type f -print0 | sort -z | xargs -0 sha256sum
    ' | sed 's/  \/data\//  /'
}

cd "$root"
compose build
wait_stack

required_modules='imagick intl mbstring mysqli pcntl pdo_mysql zip'
actual_modules=$(compose exec -T web php -m | tr '[:upper:]' '[:lower:]')
for module in $required_modules; do
    printf '%s\n' "$actual_modules" | grep -qx "$module" || {
        echo "Required PHP module is unavailable in the runtime image: $module" >&2
        exit 1
    }
done
compose exec -T web php -r 'exit(extension_loaded("Zend OPcache") ? 0 : 1);' || {
    echo 'Required PHP module is unavailable in the runtime image: Zend OPcache' >&2
    exit 1
}

[ "$(schema_count | tr -d '[:space:]')" = 0 ] || { echo 'Ordinary startup created Yenda schema objects.' >&2; exit 1; }

if compose exec -T database sh -ec '
    export MYSQL_PWD="$(tr -d "\r\n" < /run/yenda-secrets/runtime-password)"
    mariadb --host=127.0.0.1 --user=yenda_runtime --database=yenda \
      --execute="CREATE TABLE forbidden_startup_probe (id INT)"
' >/dev/null 2>&1; then
    echo 'Runtime database account unexpectedly has DDL authority.' >&2
    exit 1
fi

compose exec -T web php -r 'file_put_contents("/srv/yenda/media/.lifecycle-sentinel", "media-byte-contract-v1"); file_put_contents("/srv/yenda/publications/.lifecycle-sentinel", "publication-byte-contract-v1"); file_put_contents("/app/var/sessions/.lifecycle-sentinel", "session-byte-contract-v1");'
before=$(fingerprint)

compose restart database web notifications jobs assistance >/dev/null
wait_stack
after_restart=$(fingerprint)
[ "$before" = "$after_restart" ] || { echo 'Persistent bytes changed after restart.' >&2; exit 1; }

compose down --remove-orphans >/dev/null
wait_stack
after_down_up=$(fingerprint)
[ "$before" = "$after_down_up" ] || { echo 'Persistent bytes changed after down/up.' >&2; exit 1; }

compose up -d --force-recreate --wait --wait-timeout 300 web notifications jobs assistance >/dev/null
after_replacement=$(fingerprint)
[ "$before" = "$after_replacement" ] || { echo 'Persistent bytes changed after container replacement.' >&2; exit 1; }
[ "$(schema_count | tr -d '[:space:]')" = 0 ] || { echo 'Lifecycle operations created Yenda schema objects.' >&2; exit 1; }

printf '%s\n' 'Docker lifecycle accepted: claimable state, least privilege, restart, down/up and replacement preserved all fingerprints.'
