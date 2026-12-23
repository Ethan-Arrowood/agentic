#!/usr/bin/env bash
# Build and test nodejs/node inside the official nightly devcontainer image
# (nodejs/devcontainer:nightly). The image ships the toolchain (through Nix and
# direnv) and a prebuilt out/Release, so a checkout near `main` builds
# incrementally instead of compiling V8 from scratch.
#
# Run from a nodejs/node checkout or one of its worktrees. Each checkout gets
# its own container, named node-devc-<dir name>-<path hash>.
#
#   devc.sh up            start or reuse this checkout's container
#   devc.sh build         configure if needed, then `ninja node`; prints a features line
#   devc.sh run <cmd...>  run a command in the checkout inside the Nix env (stdin passes through)
#   devc.sh sh            interactive shell in the container
#   devc.sh status        image, container, volumes, and the built binary
#   devc.sh pull          pull the latest nightly image (about 10 GB)
#   devc.sh down          remove this checkout's container; keeps volumes
#   devc.sh image         image and container state as key=value lines, for scripts
#   devc.sh prune         remove this checkout's out/ volumes for images neither the
#                         local image nor its container uses (ask first)
#
# A container keeps its image after a pull. `down`, then `build`, moves the
# checkout to the new image (and a new out/ volume).
#
# Env:
#   QUIC=1       add --experimental-quic (off by default; only when QUIC is in scope)
#   DTLS=1       add --experimental-dtls
#   JOBS=N       ninja job count (default: min(CPUs, RAM GiB / 2) in the VM)
#   RECONFIGURE=1  rerun configure even if nothing it reads changed
#   DEVC_ENGINE  podman or docker (default: whichever is on PATH, podman first)
#   DEVC_IMAGE   image reference (default: docker.io/nodejs/devcontainer:nightly)
#   DEVC_NETWORK=none  no network in the container, only loopback. Builds and
#                tests work. A container made with one is replaced (its volumes
#                stay), unless something runs in it. For untrusted code: with a
#                network, it reaches the internet and this machine's localhost.
#   DEVC_CCACHE  ccache volume (default: node-devc-ccache, shared by every
#                checkout, or with DEVC_COPY=1 one per checkout). Read when the
#                container is created.
#   DEVC_COPY=1  work on a copy of the checkout, with no host folder in the
#                container. For untrusted code: with a mount it can write the
#                checkout's .git, and git on the host starts programs a repo's
#                config names. Each up, build, run, and sh first makes the copy
#                match the checkout (tracked and unignored files), and removes
#                unignored files a run left. Ignored ones stay (out/, addon
#                builds), and nothing comes back to the host. It has its own
#                container, node-devc-copy-<...>, beside the mounted one, and
#                `down` drops its build (ccache keeps the objects). Commands in
#                one checkout share the copy, so a second one removes unignored
#                files the first is still writing. Exit 125: the copy failed.
#   DEVC_COPY_EXTRA  ignored paths to copy too, relative to the checkout and
#                separated by spaces
set -euo pipefail

IMAGE="${DEVC_IMAGE:-docker.io/nodejs/devcontainer:nightly}"
ENGINE="${DEVC_ENGINE:-$(command -v podman || command -v docker || true)}"
WS=/home/developer/nodejs/node
NETWORK="${DEVC_NETWORK:-}"
COPY="${DEVC_COPY:-}"
READY=/home/developer/.devc-ready   # container setup done (container filesystem)
MTIMES=$WS/out/.devc-mtimes         # mtimes restored for this out/ volume

die() { echo "devc: $*" >&2; exit 1; }
usage() { sed -n "2,/^set -e/p" "$0" | grep "^#" | sed "s/^# \{0,1\}//"; exit 2; }
case "${1:-}" in up|build|run|sh|status|pull|down|image|prune) ;; *) usage ;; esac
[ -n "$ENGINE" ] || die "needs podman or docker on PATH"
case "$NETWORK" in ""|none) ;; *) die "DEVC_NETWORK must be none or unset, not $NETWORK" ;; esac
case "$COPY" in ""|1) ;; 0) COPY="" ;; *) die "DEVC_COPY must be 1, 0, or unset, not $COPY" ;; esac

root=$(git rev-parse --show-toplevel 2>/dev/null) || die "run from a nodejs/node checkout"
[ -f "$root/node.gyp" ] || die "$root is not a nodejs/node checkout"
common=$(cd "$root" && cd "$(git rev-parse --git-common-dir)" && pwd -P)
# The dir name alone collides for two clones both named `node`.
key="$(basename "$root" | tr -c 'A-Za-z0-9_.\n-' '-')-$(printf %s "$root" | cksum | cut -d' ' -f1)"
name="node-devc-${COPY:+copy-}$key"
# Untrusted code can store any object in its cache, and a mounted container that
# reads it would run that code with the checkout's .git writable.
CCACHE="${DEVC_CCACHE:-node-devc-ccache${COPY:+-copy-$key}}"
[ -z "$COPY" ] || [ "$CCACHE" != node-devc-ccache ] || die "DEVC_COPY=1 can't use node-devc-ccache, the cache of mounted containers"

# Loads the Nix env that direnv provides, and fails if it didn't load. A denied
# or broken .envrc makes `direnv export` print nothing, so the eval succeeds
# with no toolchain and no CONFIG_FLAGS, and configure would drop the image's
# flags (rebuilding all of V8).
# shellcheck disable=SC2016 # expands inside the container
NIX_ENV='eval "$(direnv export bash 2>/dev/null)"
[ -n "${CONFIG_FLAGS:-}" ] || { echo "devc: the Nix env did not load (direnv). Try: devc.sh down, then devc.sh build" >&2; exit 1; }
'

image_id() {
  local id
  id=$("$ENGINE" image inspect "$IMAGE" --format '{{.Id}}' 2>/dev/null) ||
    die "image $IMAGE is missing. Run 'devc.sh pull' (about 10 GB)."
  id=${id#sha256:}
  echo "${id:0:12}"
}

# Run a shell snippet in the checkout, inside the Nix env that direnv loads.
in_ctr() {
  "$ENGINE" exec -w "$WS" "$name" bash -lc "$NIX_ENV$1"
}

# Whether something besides the container's `sleep` runs in it (zombies don't
# count), or the check failed.
busy() {
  local procs
  procs=$("$ENGINE" exec "$name" ps -eo pid=,stat=,args= 2>/dev/null) || return 0
  printf '%s\n' "$procs" | awk '$1 != 1 && $2 !~ /^Z/ && $3 != "ps" { found = 1 } END { exit !found }'
}

# Remove a container that has a network when none is asked for, or another
# compiler cache than the one asked for: neither can change on a container.
drop_mismatched() {
  local line net running cache why=""
  line=$("$ENGINE" container inspect "$name" --format '{{.HostConfig.NetworkMode}}|{{.State.Running}}|{{range .Mounts}}{{if eq .Destination "/home/developer/.cache/ccache"}}{{.Name}}{{end}}{{end}}' 2>/dev/null) || return 0
  IFS='|' read -r net running cache <<<"$line"
  if [ "$NETWORK" != none ]; then
    [ "$net" != none ] || echo "devc: $name has no network (it was made with DEVC_NETWORK=none). For one with a network: devc.sh down first." >&2
  elif [ "$net" != none ]; then
    why="has a network (DEVC_NETWORK=none)"
  fi
  [ "$cache" = "$CCACHE" ] || why="${why:+$why and }uses the ccache volume ${cache:-(none)}, not $CCACHE"
  [ -n "$why" ] || return 0
  if [ "$running" = true ] && busy; then
    die "$name $why, and something runs in it. Stop that, then: devc.sh down"
  fi
  echo "devc: replacing $name: it $why" >&2
  "$ENGINE" rm -f "$name" >/dev/null
}

up() {
  local img cur state commit
  img=$(image_id)
  drop_mismatched
  if "$ENGINE" container inspect "$name" >/dev/null 2>&1; then
    # Reuse the container even after a pull. Replacing it here would kill
    # anything running in it, and `run` would then use the new image's
    # prebuilt binary instead of this checkout's build.
    cur=$("$ENGINE" container inspect "$name" --format '{{.Image}}')
    cur=${cur#sha256:}
    [ "${cur:0:12}" = "$img" ] ||
      echo "devc: $name uses a different image (${cur:0:12}) than $IMAGE ($img). To move: devc.sh down, then devc.sh build." >&2
    state=$("$ENGINE" container inspect "$name" --format '{{.State.Running}}')
    [ "$state" = "true" ] || "$ENGINE" start "$name" >/dev/null
    "$ENGINE" exec "$name" test -e "$READY" || setup
    [ -z "$COPY" ] || sync_copy
    return 0
  fi

  # The commit the image's prebuilt out/ was compiled from.
  commit=$("$ENGINE" run --rm --entrypoint git "$IMAGE" -C "$WS" rev-parse HEAD)

  local mounts=(-v "$CCACHE:/home/developer/.cache/ccache")
  # A copy starts as the image's own checkout and out/, in the container's
  # filesystem. They share one lifetime: on a new checkout beside an older out/,
  # ninja would keep objects built from other sources.
  #
  # Otherwise, one out/ volume per checkout and image. On first use the engine
  # seeds it from the image's prebuilt out/ (about 3 GB).
  [ -n "$COPY" ] || mounts+=(-v "$root:$WS" -v "node-devc-out-$key-$img:$WS/out")
  [ -z "$NETWORK" ] || mounts+=(--network "$NETWORK")
  # A worktree's .git file points at the main clone's .git by absolute host
  # path. Mount it at that same path so git works inside the container.
  [ -n "$COPY" ] || [ "$common" = "$root/.git" ] || mounts+=(-v "$common:$common")

  echo "devc: creating $name from $IMAGE ($img, built from ${commit:0:12})" >&2
  "$ENGINE" run -d --name "$name" --label "devc.image-commit=$commit" \
    "${mounts[@]}" -w "$WS" --entrypoint sleep "$IMAGE" infinity >/dev/null

  setup
  [ -z "$COPY" ] || sync_copy
}

# git on the host, without the programs a repo can name.
hgit() { git -C "$root" -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }

need_commit() {
  hgit cat-file -e "$1^{commit}" 2>/dev/null || hgit fetch -q --no-recurse-submodules upstream main
}

# Make the container's copy match the checkout. The checkout becomes a commit
# on top of the image's, written to a temporary index and object folder, so the
# checkout and its repo don't change. Only the objects that the image's commit
# lacks are sent, as a pack on stdin (with another parent, git would send every
# file). git in the container then writes only the
# files that differ, so ninja rebuilds only those.
sync_copy() (
  tmp=$(mktemp -d)
  trap 's=$?; rm -rf "$tmp"; [ $s = 0 ] || exit 125' EXIT
  commit=$("$ENGINE" container inspect "$name" --format '{{index .Config.Labels "devc.image-commit"}}')
  need_commit "$commit"
  mkdir "$tmp/objects"
  export GIT_OBJECT_DIRECTORY="$tmp/objects" GIT_ALTERNATE_OBJECT_DIRECTORIES="$common/objects"
  # A copy of the index keeps its stat data, so only changed files are read. It
  # keeps its mtime too: that's how git knows an edit made right after a checkout.
  cp -p "$(hgit rev-parse --path-format=absolute --git-path index)" "$tmp/index"
  export GIT_INDEX_FILE="$tmp/index"
  hgit -c advice.addEmbeddedRepo=false add -A
  for extra in ${DEVC_COPY_EXTRA:-}; do
    [ ! -e "$root/$extra" ] || [ -z "$(ls -A "$root/$extra")" ] || hgit add -f -- "$extra"
  done
  tree=$(hgit write-tree)
  snap=$(GIT_AUTHOR_NAME=devc GIT_AUTHOR_EMAIL=devc@localhost GIT_AUTHOR_DATE='@86400 +0000' \
    GIT_COMMITTER_NAME=devc GIT_COMMITTER_EMAIL=devc@localhost GIT_COMMITTER_DATE='@86400 +0000' \
    hgit -c commit.gpgSign=false commit-tree -p "$commit" -m 'devc copy' "$tree")
  printf '%s\n^%s\n' "$snap" "$commit" | hgit pack-objects -q --revs --thin --no-use-bitmap-index --stdout >"$tmp/pack"
  # Refresh the index first: git rewrites every file whose stat data doesn't
  # match, and new mtimes on all of them would rebuild V8. Whatever a run left,
  # such as a folder it made unreadable, must not stop the next one.
  # shellcheck disable=SC2016 # expands inside the container
  "$ENGINE" exec -i -w "$WS" "$name" bash -c 'set -e
    g() { /usr/bin/git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
    exec 9>/home/developer/.devc-sync; flock -w 60 9 || { echo "devc: something in the container holds its sync lock" >&2; exit 1; }
    rm -f .git/index.lock
    g index-pack --stdin --fix-thin >/dev/null
    g update-index -q --refresh >/dev/null || true
    g -c advice.detachedHead=false checkout -q -f --detach "$1"
    tidy() { g clean -ffdq -e /out -e /.envrc; }
    tidy 2>/dev/null || {
      find . \( -path ./out -o -path ./.git \) -prune -o -type d ! -perm -u=rwx -exec chmod u+rwx {} \;
      tidy
    }' sync "$snap" <"$tmp/pack" ||
    die "could not copy the checkout into $name. Try: devc.sh down, then devc.sh build"
)

# Setup for a new container. Markers record each finished step, so a setup that
# failed partway reruns on the next `up`.
setup() {
  local commit
  commit=$("$ENGINE" container inspect "$name" --format '{{index .Config.Labels "devc.image-commit"}}')

  # Same setup as .devcontainer/base/devcontainer.json. Per container: direnv's
  # allow list lives in the container's filesystem.
  "$ENGINE" exec -w "$WS" "$name" bash -c \
    'cp ~/envrc/static-libs.envrc .envrc && direnv allow .'

  # Match the image's build cache: set each file's mtime to its last commit
  # time, as the image did. Then touch every file that differs from the image's
  # commit. A commit can land after the image's checkout but before its build
  # finished, and restore-mtime would make that file look older than its
  # object, so ninja would silently skip it.
  #
  # Only once per out/ volume, while it still holds just the image's objects.
  # After builds, restoring mtimes again can make a reverted source file look
  # older than an object compiled from a branch, so ninja would keep the stale
  # object. A recreated container on the same volume skips this step.
  #
  # Use the image's /usr/bin/git: git-restore-mtime is in its exec path
  # (/usr/lib/git-core), not in the Nix git that direnv puts first on PATH.
  #
  # Turn off rename detection. It compares file contents, so in a partial
  # (--filter=blob:none) clone git fetches missing blobs from the promisor
  # remote. The container has no ssh, so each fetch fails and the step stalls.
  # Without it, git compares trees only.
  #
  # A copy skips this: its files are the image's, with the image's mtimes.
  if [ -z "$COPY" ] && ! "$ENGINE" exec "$name" test -e "$MTIMES"; then
    need_commit "$commit"
    echo "devc: restoring mtimes (about 90 s)" >&2
    "$ENGINE" exec -w "$WS" "$name" bash -c "
      set -eo pipefail
      /usr/bin/git -c diff.renames=false restore-mtime --quiet
      /usr/bin/git diff --no-renames --name-only -z $commit HEAD | xargs -0r touch -c
      touch $MTIMES"
  fi
  "$ENGINE" exec "$name" touch "$READY"
}

build() {
  up
  local extra=""
  [ "${QUIC:-0}" = "1" ] && extra="$extra --experimental-quic"
  [ "${DTLS:-0}" = "1" ] && extra="$extra --experimental-dtls"
  # Configure through `python3`, as `make build-ci` did for the image. The
  # ./configure shim picks python3.14 instead, which changes the command line
  # of V8's generator steps and rebuilds all of V8.
  #
  # Skip configure when nothing it reads changed. Each run re-extracts the ICU
  # data, which regenerates it and the V8 snapshot (about 25 s). The stamp holds
  # the command, the lib/**/*.js list (configure bakes it into the build), and
  # a hash of config.gypi. configure writes config.gypi into the shared
  # checkout, so a host build overwrites it, and the hash catches that. Any
  # tracked .gyp/.gypi file, configure, configure.py, or src/node_version.h
  # newer than the stamp also forces a rerun. RECONFIGURE=1 forces one.
  #
  # One build per checkout at a time: a second would rewrite the configure
  # output and ninja files under the first.
  in_ctr "
    set -eo pipefail
    exec 9>out/.devc-lock
    flock -n 9 || { echo 'devc: another build is running in this checkout' >&2; exit 1; }
    jobs=${JOBS:-}
    if [ -z \"\$jobs\" ]; then
      mem=\$(awk '/MemTotal/ {print int(\$2 / 1048576)}' /proc/meminfo)
      jobs=\$(( mem / 2 )); [ \$jobs -gt \$(nproc) ] && jobs=\$(nproc); [ \$jobs -lt 2 ] && jobs=2
    fi
    cmd=\"python3 ./configure --verbose \$CONFIG_FLAGS$extra\"
    inputs() { printf '%s\n' \"\$cmd\"; find lib -name '*.js' | sort; md5sum config.gypi 2>/dev/null || echo 'no config.gypi'; }
    stamp=out/.devc-configure
    newest=\$(git ls-files -z -- configure configure.py src/node_version.h '*.gyp' '*.gypi' \
      ':!test/' ':!benchmark/' ':!tools/gyp/test/' | xargs -0 stat -c %Y | sort -n | tail -1)
    if [ '${RECONFIGURE:-0}' = 1 ] || [ ! -f \$stamp ] || [ \"\$(inputs)\" != \"\$(cat \$stamp)\" ] ||
       [ \"\$newest\" -gt \"\$(stat -c %Y \$stamp)\" ]; then
      echo \"=== configure @ \$(date +%H:%M:%S): \$CONFIG_FLAGS$extra\"
      \$cmd >out/configure.log 2>&1 || { tail -20 out/configure.log; exit 1; }
      inputs > \$stamp
    else
      echo '=== configure: unchanged, skipped (RECONFIGURE=1 forces it)'
    fi
    echo \"=== ninja -j\$jobs @ \$(date +%H:%M:%S)\"
    ninja -C out/Release -j\$jobs node
    echo \"=== done @ \$(date +%H:%M:%S)\"
    out/Release/node --experimental-quic -p \"'features: quic=' + process.features.quic +
      ' dtls=' + process.features.dtls + ' ngtcp2=' + (process.versions.ngtcp2 || 'n/a')\" 2>/dev/null
    ccache -s | grep -i -m1 hits
  "
}

run() {
  [ $# -gt 0 ] || die "usage: devc.sh run <cmd...>"
  up
  # -i passes stdin through, so `... | devc.sh run out/Release/node -` works.
  # shellcheck disable=SC2016 # expands inside the container
  "$ENGINE" exec -i -w "$WS" "$name" bash -lc "$NIX_ENV"'
    [ -f out/.devc-configure ] ||
      echo "devc: warning: no devc.sh build in this out/ yet, so out/Release/node is the image prebuilt binary" >&2
    exec "$@"' bash "$@"
}

status() {
  local img
  img=$(image_id)
  echo "image:     $IMAGE $img, created $("$ENGINE" image inspect "$IMAGE" --format '{{.Created}}' | cut -c1-16)"
  if "$ENGINE" container inspect "$name" >/dev/null 2>&1; then
    echo "container: $name $("$ENGINE" container inspect "$name" --format '{{.State.Status}}'), image commit $("$ENGINE" container inspect "$name" --format '{{index .Config.Labels "devc.image-commit"}}' | cut -c1-12)"
    [ "$("$ENGINE" container inspect "$name" --format "{{.State.Running}}")" = true ] &&
      in_ctr '[ -x out/Release/node ] && out/Release/node --experimental-quic -p "\"binary:    quic=\" + process.features.quic + \" dtls=\" + process.features.dtls + \" \" + process.version" 2>/dev/null || echo "binary:    not built"'
  else
    echo "container: $name not created"
  fi
  [ -z "$COPY" ] || echo "copy:      no host folder, and out/ is in the container"
  echo "volumes:"
  "$ENGINE" volume ls --format '{{.Name}}' | grep '^node-devc-' | while read -r v; do
    case "$v" in
      node-devc-ccache) echo "  $v (shared ccache)" ;;
      node-devc-ccache-*) echo "  $v (a separate ccache)" ;;
      node-devc-out-"$key"-"$img") echo "  $v (this checkout, current image)" ;;
      node-devc-out-*-"$img") echo "  $v (another checkout, current image)" ;;
      *) echo "  $v (older image or naming; remove with: $(basename "$ENGINE") volume rm $v)" ;;
    esac
  done
}

# State for scripts such as nodejs-review-bank, one key=value per line. Never
# fails on a missing image or container. image_id is `missing` without the
# image. outdated=yes: the container uses another image than the local one.
# busy=yes: something besides the container's `sleep` runs in it (zombies don't
# count), or the check failed. stale_volumes: this checkout's out/ volumes for
# images neither the local image nor the container uses. The volume name must be
# exactly node-devc-out-<this key>-<12 hex>, so another checkout whose key starts
# with this one never matches. isolates: the isolation this script supports,
# for a caller that must not run without it.
image_info() {
  local id=missing digests="" created="" state=none cimg=- commit=- outdated=no busy=no
  local line v stale=""
  if line=$("$ENGINE" image inspect "$IMAGE" --format '{{.Id}}|{{range .RepoDigests}}{{.}} {{end}}|{{.Created}}' 2>/dev/null); then
    IFS='|' read -r id digests created <<<"$line"
    id=${id#sha256:}
    id=${id:0:12}
  fi
  if line=$("$ENGINE" container inspect "$name" --format '{{.State.Status}}|{{.Image}}|{{index .Config.Labels "devc.image-commit"}}' 2>/dev/null); then
    IFS='|' read -r state cimg commit <<<"$line"
    cimg=${cimg#sha256:}
    cimg=${cimg:0:12}
    case "$commit" in ""|"<no value>") commit=- ;; esac
    [ "$id" = missing ] || [ "$cimg" = "$id" ] || outdated=yes
    if [ "$state" = running ] && busy; then busy=yes; fi
  fi
  for v in $("$ENGINE" volume ls --format '{{.Name}}' 2>/dev/null); do
    case "${v#"node-devc-out-$key-"}" in
      "$v"|"$id"|"$cimg") ;;
      *) [[ "${v#"node-devc-out-$key-"}" =~ ^[0-9a-f]{12}$ ]] && stale="$stale $v" ;;
    esac
  done
  printf '%s\n' "image=$IMAGE" "image_id=$id" "image_digests=${digests% }" "image_created=$created" \
    "key=$key" "container=$name" "container_state=$state" "container_image=$cimg" \
    "image_commit=$commit" "outdated=$outdated" "busy=$busy" "stale_volumes=${stale# }" \
    "isolates=network ccache copy"
}

# Removes only what image_info lists as stale. Without the local image, every
# volume would look stale, so it refuses.
prune() {
  local info v
  info=$(image_info)
  ! grep -qx 'image_id=missing' <<<"$info" || die "image $IMAGE is missing; not pruning"
  for v in $(sed -n 's/^stale_volumes=//p' <<<"$info"); do
    if "$ENGINE" volume rm "$v" >/dev/null; then echo "devc: removed $v"; else echo "devc: kept $v (in use?)" >&2; fi
  done
}

case "${1:-}" in
  up) up ;;
  build) build ;;
  run) shift; run "$@" ;;
  sh) up; "$ENGINE" exec -it -w "$WS" "$name" bash -l ;;
  status) status ;;
  pull) "$ENGINE" pull "$IMAGE" && echo "devc: pulled. Containers keep their image until 'devc.sh down'; the next build then uses the new one." ;;
  down) "$ENGINE" rm -f "$name" >/dev/null && echo "devc: removed $name ($([ -n "$COPY" ] && echo "and its build; ccache kept" || echo "volumes kept"))" ;;
  image) image_info ;;
  prune) prune ;;
  *) usage ;;
esac
