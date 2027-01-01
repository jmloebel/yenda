#!/bin/sh
set -eu

# docker-entrypoint.sh has already created only the empty application database
# at this point. Create separate file-backed runtime and setup accounts without
# ever granting schema authority to the application login. This file is sourced
# by the pinned image entrypoint so docker_process_sql remains in scope.
runtime_password=$(tr -d '\r\n' < /run/yenda-secrets/runtime-password)
setup_password=$(tr -d '\r\n' < /run/yenda-setup-database/setup-password)
maintenance_password=$(tr -d '\r\n' < /run/yenda-secrets/maintenance-password)
case "$runtime_password" in
    *[!0-9a-f]*|'') echo 'Yenda database runtime secret is invalid.' >&2; exit 1 ;;
esac
case "$setup_password" in
    *[!0-9a-f]*|'') echo 'Yenda database setup secret is invalid.' >&2; exit 1 ;;
esac
case "$maintenance_password" in
    *[!0-9a-f]*|'') echo 'Yenda database maintenance secret is invalid.' >&2; exit 1 ;;
esac
[ "${#runtime_password}" -eq 64 ] && [ "${#setup_password}" -eq 64 ] && [ "${#maintenance_password}" -eq 64 ] || {
    echo 'A Yenda database secret has an invalid length.' >&2
    exit 1
}

docker_process_sql --database=mysql <<-EOSQL
	CREATE USER 'yenda_runtime'@'%' IDENTIFIED BY '${runtime_password}';
	GRANT SELECT, INSERT, UPDATE, DELETE ON \`yenda\`.* TO 'yenda_runtime'@'%';
	CREATE USER 'yenda_setup'@'%' IDENTIFIED BY '${setup_password}';
	GRANT ALL PRIVILEGES ON \`yenda\`.* TO 'yenda_setup'@'%';
	GRANT CREATE USER ON *.* TO 'yenda_setup'@'%';
	CREATE USER 'yenda_maintenance'@'%' IDENTIFIED BY '${maintenance_password}';
	GRANT ALL PRIVILEGES ON \`yenda\`.* TO 'yenda_maintenance'@'%';
	FLUSH PRIVILEGES;
EOSQL
