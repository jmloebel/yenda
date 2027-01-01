#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
data=$(mktemp -d "${TMPDIR:-/tmp}/yenda-f5t2.XXXXXX")
project="yenda-f5t2-$$"
port=${YENDA_TEST_HTTP_PORT:-$(php -r '$s=stream_socket_server("tcp://127.0.0.1:0",$e,$m); echo parse_url(stream_socket_get_name($s,false),PHP_URL_PORT); fclose($s);')}
password="F5-T2-local-${project}"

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
cookie_jar="$data/browser-cookies"

cleanup() {
    compose down --remove-orphans >/dev/null 2>&1 || true
    if [ "${YENDA_KEEP_TEST_DATA:-0}" = 1 ]; then
        printf '%s\n' "Preserved isolated acceptance data: $data" >&2
    else
        rm -rf -- "$data"
    fi
}
trap cleanup EXIT HUP INT TERM

setup_status() {
    curl --fail --silent --show-error --max-time 5 -b "$cookie_jar" -c "$cookie_jar" \
        "http://127.0.0.1:$port/api/setup"
}

cd "$root"
if [ "${YENDA_SKIP_BUILD:-0}" != 1 ]; then compose build; fi
compose up -d --wait --wait-timeout 300

i=0
while :; do
    status=$(setup_status)
    state=$(printf '%s' "$status" | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["state"]??"";')
    [ "$state" = claimable ] && break
    [ "$state" != recovery_required ] && [ "$state" != incompatible ] || {
        echo "First-run coordinator entered $state before claim." >&2
        exit 1
    }
    i=$((i + 1))
    [ "$i" -lt 30 ] || { echo 'First-run coordinator did not become claimable.' >&2; exit 1; }
    sleep 1
done
printf '%s\n' 'First-run coordinator is claimable.'

csrf=$(printf '%s' "$status" | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["csrfToken"]??"";')
[ "${#csrf}" -eq 64 ] || { echo 'First-run CSRF token is unavailable.' >&2; exit 1; }
printf '%s' "$status" | php -r '$d=json_decode(stream_get_contents(STDIN),true); $s=$d["accountSecurity"]??null; exit(is_array($s) && is_bool($s["mfaAvailable"]??null) && is_bool($s["passkeysAvailable"]??null) ? 0 : 1);'
body=$(php -r 'echo json_encode(["firstName"=>"Grace","lastName"=>"Hopper","email"=>"grace@example.test","password"=>$argv[1],"passwordConfirmation"=>$argv[1],"projectTitle"=>"First Research Project","defaultLanguage"=>"en","additionalLanguages"=>["de"]], JSON_THROW_ON_ERROR);' "$password")
accepted=$(curl --fail --silent --show-error --max-time 10 -b "$cookie_jar" -c "$cookie_jar" \
    -H 'Accept: application/json' -H 'Content-Type: application/json' \
    -H "Origin: $YENDA_URL" -H "X-Yenda-CSRF-Token: $csrf" \
    --data "$body" "http://127.0.0.1:$port/api/setup")
printf '%s' "$accepted" | php -r '$d=json_decode(stream_get_contents(STDIN),true); exit(($d["status"]??null)==="accepted" ? 0 : 1);'
unset body accepted csrf
printf '%s\n' 'First-run request was accepted.'

i=0
while :; do
    status=$(setup_status)
    state=$(printf '%s' "$status" | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["state"]??"";')
    [ "$state" = ready ] && break
    [ "$state" != recovery_required ] && [ "$state" != incompatible ] || {
        echo "First-run coordinator entered $state during provisioning." >&2
        compose logs --tail=100 setup >&2
        exit 1
    }
    i=$((i + 1))
    [ "$i" -lt 90 ] || { echo 'First-run setup did not complete.' >&2; compose logs --tail=100 setup >&2; exit 1; }
    sleep 1
done
printf '%s\n' 'First-run provisioning reached READY.'

# Exercise directory routing, not only the explicitly named static file.
for sysop_path in sysop/ sysop/index.html; do
    sysop_page=$(curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:$port/$sysop_path")
    printf '%s' "$sysop_page" | grep -Fq 'id="sysop-root"' || { echo 'Sysop entry page is unavailable.' >&2; exit 1; }
done
sysop_redirect=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 "http://127.0.0.1:$port/sysop")
case "$sysop_redirect" in 301|308) ;; *) echo 'Slashless Sysop entry did not redirect.' >&2; exit 1 ;; esac
sysop_denied=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 "http://127.0.0.1:$port/api/legacy/sysopGetUsers")
[ "$sysop_denied" = 401 ] || { echo 'Anonymous Sysop API did not remain protected.' >&2; exit 1; }

for temporary in \
    "$YENDA_DATA_DIR/secrets/setup-web/request-signing-key" \
    "$YENDA_DATA_DIR/secrets/setup-web/remote-proof" \
    "$YENDA_DATA_DIR/secrets/setup-worker/request-signing-key" \
    "$YENDA_DATA_DIR/secrets/setup-worker/database-password" \
    "$YENDA_DATA_DIR/secrets/setup-database/setup-password"; do
    [ ! -e "$temporary" ] || { echo "Temporary setup authority survived: $temporary" >&2; exit 1; }
done
printf '%s\n' 'Temporary setup secrets were destroyed.'

compose exec -T database sh -ec '
    export MYSQL_PWD="$(tr -d "\r\n" < /run/yenda-secrets/root-password)"
    ! mariadb --batch --skip-column-names --user=root --database=mysql --execute="SHOW GRANTS FOR '\''yenda_setup'\''@'\''%'\'';" >/dev/null 2>&1
    test "$(mariadb --batch --skip-column-names --user=root --database=yenda --execute="SELECT CONCAT((SELECT COUNT(*) FROM yluser),'\''/'\'',(SELECT COUNT(*) FROM ylproject),'\''/'\'',(SELECT COUNT(*) FROM yllanguage),'\''/'\'',(SELECT COUNT(*) FROM ylrole));")" = "1/1/2/1"
'
printf '%s\n' 'Seeded identity and revoked database account were verified.'

session=$(curl --fail --silent --show-error --max-time 5 -b "$cookie_jar" -c "$cookie_jar" "http://127.0.0.1:$port/api/browser/session")
login_csrf=$(printf '%s' "$session" | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["csrfToken"]??"";')
login_body=$(php -r 'echo json_encode(["username"=>"sysop","password"=>$argv[1]], JSON_THROW_ON_ERROR);' "$password")
login=$(curl --fail --silent --show-error --max-time 10 -b "$cookie_jar" -c "$cookie_jar" \
    -H 'Accept: application/json' -H 'Content-Type: application/json' \
    -H "Origin: $YENDA_URL" -H "X-Yenda-CSRF-Token: $login_csrf" \
    --data "$login_body" "http://127.0.0.1:$port/api/browser/session")
printf '%s' "$login" | php -r '$d=json_decode(stream_get_contents(STDIN),true); exit(($d["authenticated"]??null)===true && ($d["user"]["userName"]??null)==="sysop" ? 0 : 1);'
api_csrf=$(printf '%s' "$login" | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["csrfToken"]??"";')
unset password login_body login login_csrf session
printf '%s\n' 'First Sysop authenticated through the browser session.'
sysop_users=$(curl --fail --silent --show-error --max-time 10 -b "$cookie_jar" -H 'Accept: application/json' \
    -H "X-Yenda-CSRF-Token: $api_csrf" "http://127.0.0.1:$port/api/legacy/sysopGetUsers")
printf '%s' "$sysop_users" | php -r '$d=json_decode(stream_get_contents(STDIN),true); exit(is_array($d) && count(array_filter($d, static fn($u) => ($u["userName"]??null)==="sysop"))===1 ? 0 : 1);'
unset sysop_users sysop_page sysop_redirect sysop_denied
printf '%s\n' 'Sysop entry pages and authenticated account API were verified.'

projects=$(curl --fail --silent --show-error --max-time 10 -b "$cookie_jar" -H 'Accept: application/json' \
    -H "X-Yenda-CSRF-Token: $api_csrf" "http://127.0.0.1:$port/api/legacy/getProjects")
printf '%s' "$projects" | php -r '$d=json_decode(stream_get_contents(STDIN),true); $p=is_array($d)?reset($d):false; exit(is_array($p) && ($p["metadata"][0]["title"]??null)==="First Research Project" ? 0 : 1);'
printf '%s\n' 'First Project is available through the legacy-compatible API.'
reopen_status=$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time 10 -b "$cookie_jar" \
    -H 'Content-Type: application/json' -H "Origin: $YENDA_URL" -H "X-Yenda-CSRF-Token: $api_csrf" \
    --data '{}' "http://127.0.0.1:$port/api/setup")
[ "$reopen_status" = 409 ] || { echo 'Completed first-run API did not remain closed.' >&2; exit 1; }
unset api_csrf projects reopen_status
printf '%s\n' 'Completed first-run API refused to reopen.'

if compose exec -T database sh -ec '
    export MYSQL_PWD="$(tr -d "\r\n" < /run/yenda-secrets/runtime-password)"
    mariadb --host=127.0.0.1 --user=yenda_runtime --database=yenda --execute="CREATE TABLE forbidden_after_setup (id INT)"
' >/dev/null 2>&1; then
    echo 'Runtime database account gained DDL authority after setup.' >&2
    exit 1
fi
printf '%s\n' 'Runtime database account remained DML-only.'

compose --profile operations run --rm operations doctrine:schema:validate --skip-sync >/dev/null
printf '%s\n' 'Explicit maintenance profile validated the mapped schema.'

if compose --profile operations run --rm operations app:docker-setup-reset --confirm='RESET EMPTY INSTALLATION' >/dev/null 2>&1; then
    echo 'Recovery reset accepted a completed installation.' >&2
    exit 1
fi
printf '%s\n' 'Recovery reset refused the completed installation.'

before=$(compose exec -T database sh -ec '
    export MYSQL_PWD="$(tr -d "\r\n" < /run/yenda-secrets/root-password)"
    mariadb-dump --user=root --skip-comments --skip-dump-date --no-data yenda
' | sha256sum)
compose restart database setup web notifications jobs assistance >/dev/null
compose up -d --wait --wait-timeout 300
after=$(compose exec -T database sh -ec '
    export MYSQL_PWD="$(tr -d "\r\n" < /run/yenda-secrets/root-password)"
    mariadb-dump --user=root --skip-comments --skip-dump-date --no-data yenda
' | sha256sum)
[ "$before" = "$after" ] || { echo 'Restart changed the installed schema.' >&2; exit 1; }

printf '%s\n' 'F5-T2 accepted: secure claim, first Sysop/Project, login, revoked setup authority, explicit maintenance profile and restart continuity.'
