# Host-only checks for the local source-build workflow. Sourced by bin/yenda-docker.
# No PHP, Node, jq, containers or changes to Docker's credential configuration.

yenda_docker_desktop_helpers() {
    # Append rather than replace the selected Docker CLI/context (e.g. Colima).
    # The argument also lets the executable tests use an isolated app bundle.
    [ "$(uname -s)" = Darwin ] || return 0
    yenda_desktop_bin=${1:-/Applications/Docker.app/Contents/Resources/bin}
    if ! command -v docker-credential-desktop >/dev/null 2>&1 && [ -x "$yenda_desktop_bin/docker-credential-desktop" ]; then
        PATH="$PATH:$yenda_desktop_bin"
        export PATH
        echo 'Using the installed Docker Desktop credential helper for this command.' >&2
    fi
}

yenda_docker_host_check() (
    set -eu
    command -v docker >/dev/null 2>&1 || {
        echo 'Docker CLI is missing. Install Docker Desktop (macOS/Windows), or Docker Engine with Compose and Buildx (Linux).' >&2
        exit 69
    }
    docker compose version >/dev/null 2>&1 || {
        echo 'The Docker Compose CLI plugin is unavailable. Complete the Docker Desktop CLI installation, or install docker-compose-plugin on Linux.' >&2
        exit 69
    }
    docker buildx version >/dev/null 2>&1 || {
        echo 'The Docker Buildx CLI plugin is unavailable. Complete the Docker Desktop CLI installation, or install docker-buildx-plugin on Linux.' >&2
        exit 69
    }
    docker info >/dev/null 2>&1 || {
        echo 'Cannot reach the selected Docker daemon. On macOS, open Docker Desktop and wait until the engine is running (or start your selected Colima engine).' >&2
        echo 'Check docker context show, docker context ls, and any DOCKER_HOST/DOCKER_CONTEXT overrides; then retry docker info. Do not reset Yenda data.' >&2
        exit 69
    }

    # Resolve a real, digest-pinned build dependency using the current Docker
    # configuration. This exercises registry-specific credHelpers as well as
    # credsStore, without parsing/printing secrets or downloading image layers.
    yenda_probe_image=$(sed -n 's/^ARG PHP_IMAGE=//p' "$root/Dockerfile")
    printf '%s\n' "$yenda_probe_image" | grep -Eq '^php:[a-zA-Z0-9._-]+@sha256:[0-9a-f]{64}$' || {
        echo 'Cannot identify the pinned Docker build dependency. Restore Dockerfile from the checkout.' >&2
        exit 65
    }
    umask 077
    yenda_probe_dir=$(mktemp -d "${TMPDIR:-/tmp}/yenda-docker-host.XXXXXXXX")
    trap 'rm -f -- "$yenda_probe_dir/error"; rmdir -- "$yenda_probe_dir"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' HUP TERM
    echo 'Checking Docker Hub access and configured credential helpers (image metadata only)...'
    if ! docker buildx imagetools inspect "$yenda_probe_image" >/dev/null 2>"$yenda_probe_dir/error"; then
        if grep -Eqi 'error getting credentials|docker-credential-' "$yenda_probe_dir/error"; then
            echo 'Docker cannot use its configured registry credential helper.' >&2
            echo 'On macOS with Docker Desktop, check: command -v docker-credential-desktop' >&2
            echo 'If Docker.app is in /Applications, try: export PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH"' >&2
            echo 'If the helper is absent there too, repair/reinstall Docker Desktop and its CLI tools. Keep credsStore/credHelpers enabled; do not delete Docker config.json.' >&2
        elif grep -Eqi 'toomanyrequests|too many requests|429' "$yenda_probe_dir/error"; then
            echo 'Docker Hub refused the metadata request due to a registry rate limit. Wait, or sign in using docker login, then retry.' >&2
        else
            echo 'Docker Hub metadata is unavailable. Check the host network, Docker Desktop proxy/certificate settings and registry access, then retry.' >&2
            echo 'For local diagnosis, run: docker buildx imagetools inspect php:<pinned-tag>@sha256:<digest> (use ARG PHP_IMAGE from Dockerfile).' >&2
        fi
        echo 'No Yenda container was started by this check. See the Docker troubleshooting section in docs/.' >&2
        exit 69
    fi
    echo 'Docker host checks passed. No containers or Yenda data were changed.'
)
