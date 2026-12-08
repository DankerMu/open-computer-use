#!/usr/bin/env bash
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
# Copyright (c) 2026 Open Computer Use Contributors
# Start the isolated ocu-eval stack from the images bound by load.sh.
# Requires EVAL_ROOT and EVAL_WEBUI_PORT. Reads ${EVAL_ROOT}/stack.env,
# ${EVAL_ROOT}/images.env and the provider key file ${EVAL_KEY_FILE} (default
# $HOME/.ocu-eval-dmxapi.key, outside EVAL_ROOT so the evaluation's key-leak
# search over EVAL_ROOT never finds it); each must be a 0600 regular file owned
# by the caller. Values are exported into the compose environment only and never
# printed. Exits non-zero unless open-webui-init finishes with status 0.
set -euo pipefail
umask 077

EVAL_SOURCE="$(cd "$(dirname "$0")/../.." && pwd)"
# shellcheck source=deploy/eval/common.sh
. "$EVAL_SOURCE/deploy/eval/common.sh"
trap eval_cleanup EXIT

eval_require_root
eval_require_port
# The adapter runs as uid 65534 from a read-only bind of deploy/eval/adapter, and
# start.sh waits only for open-webui-init, so an unreadable file would surface
# only later, as a restarting adapter. Refuse first, naming the path.
python3 -I - "$EVAL_SOURCE/deploy/eval/adapter" <<'PY' || exit 1
import os
import stat
import sys


def check(path):
    try:
        mode = os.lstat(path).st_mode
    except OSError as error:
        sys.exit(f"eval: cannot inspect {path}: {error.strerror}")
    if stat.S_ISDIR(mode) and mode & 0o005 != 0o005:
        sys.exit(f"eval: {path} must be readable and searchable by others (the adapter runs as "
                 f"uid 65534), found {stat.S_IMODE(mode):04o}; clone the checkout under umask 022")
    if not stat.S_ISDIR(mode) and not mode & 0o004:
        sys.exit(f"eval: {path} must be readable by others (the adapter runs as uid 65534), "
                 f"found {stat.S_IMODE(mode):04o}; clone the checkout under umask 022")


def fail(error):
    sys.exit(f"eval: cannot list {error.filename}: {error.strerror}")


root = sys.argv[1]
check(root)
for directory, subdirectories, files in os.walk(root, onerror=fail):
    for name in subdirectories + files:
        check(os.path.join(directory, name))
PY
key_file="${EVAL_KEY_FILE:-$HOME/.ocu-eval-dmxapi.key}"
eval_require_private "$key_file"
eval_export_stack
eval_export_images
eval_require_space 0

EVAL_PROVIDER_KEY=$(<"$key_file")
if [[ -z "$EVAL_PROVIDER_KEY" || "$EVAL_PROVIDER_KEY" == *[[:space:]]* ]]; then
    eval_fail "$key_file must hold one key on one line"
fi
export EVAL_PROVIDER_KEY

# The orchestrator's data directory; the compose bind refuses to create it.
mkdir -p -- "$EVAL_ROOT/data"
eval_compose up -d --no-build --pull never
# compose.eval.yml names every container <project>-<service>.
EVAL_INIT_CONTAINER="$EVAL_PROJECT-open-webui-init"
# docker wait returns the initializer's exit code whether it is still running or
# has already exited. After the first start it only signs in and refreshes the
# tool and filter code (the marker in the volume keeps the first-init settings),
# so it may exit within seconds, and compose wait, which lists only running
# containers in Compose 2.20-2.36, would then fail instead of reporting status 0.
# A failed refresh, such as an admin password changed in the UI, exits non-zero.
if ! status=$(docker wait "$EVAL_INIT_CONTAINER"); then
    eval_fail "cannot read the exit status of $EVAL_INIT_CONTAINER: docker wait failed"
fi
if [[ ! "$status" =~ ^[0-9]+$ ]]; then
    eval_fail "docker wait $EVAL_INIT_CONTAINER returned no exit status"
fi
if (( status != 0 )); then
    eval_fail "open-webui-init exited with status $status; the stack is still running (docker logs $EVAL_INIT_CONTAINER)"
fi
printf '%s\n' "eval: ocu-eval is up and open-webui-init finished"
