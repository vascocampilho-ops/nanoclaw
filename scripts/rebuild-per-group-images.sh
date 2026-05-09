#!/usr/bin/env bash
# Rebuild per-group container images when nanoclaw-agent:latest has moved
# ahead of them. Per-group images layer extra apt/npm packages on top of
# :latest (e.g. python3 + tesseract for telegram_main); when :latest gets
# rebuilt, those overlays go stale until rebuilt from the new base.
#
# Idempotent: if :latest is older than each per-group image, exits 0.
# Designed to run daily from cron.
#
# Reads each agent group's `container.json` packages.{apt,npm} and
# constructs the Dockerfile on the fly — same logic as the host's
# buildAgentGroupImage() in src/container-runner.ts. This means the
# script is self-healing: no dependency on a stale Dockerfile artifact
# in data/ (the host writes one transiently and unlinks it after build).
set -euo pipefail

NANOCLAW_DIR="/home/claude-agent/nanoclaw"
DATA_DIR="$NANOCLAW_DIR/data"
BASE_IMAGE="nanoclaw-agent:latest"

if ! docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
  echo "rebuild-per-group: $BASE_IMAGE not found, nothing to base on" >&2
  exit 0
fi

base_created=$(docker inspect "$BASE_IMAGE" --format '{{.Created}}')
base_epoch=$(date -d "$base_created" +%s)

rebuilt=0
skipped=0
no_packages=0
failed=0

# Iterate all groups that pin a non-:latest imageTag
while IFS= read -r container_json; do
  folder=$(dirname "$container_json")
  group_name=$(basename "$folder")
  tag=$(python3 -c "import json,sys; d=json.load(open('$container_json')); print(d.get('imageTag',''))")

  # Skip groups that don't pin a custom image (or pin :latest)
  case "$tag" in
    nanoclaw-agent:ag-*) ;;
    *) continue ;;
  esac

  # Skip if image is already at-or-newer than :latest
  if docker image inspect "$tag" >/dev/null 2>&1; then
    tag_created=$(docker inspect "$tag" --format '{{.Created}}')
    tag_epoch=$(date -d "$tag_created" +%s)
    if (( tag_epoch >= base_epoch )); then
      skipped=$((skipped+1))
      continue
    fi
  fi

  # Build Dockerfile from container.json packages
  dockerfile=$(python3 - <<PY "$container_json" "$BASE_IMAGE"
import json, sys
cfg = json.load(open(sys.argv[1]))
base = sys.argv[2]
apt = (cfg.get('packages') or {}).get('apt') or []
npm = (cfg.get('packages') or {}).get('npm') or []
if not apt and not npm:
    sys.exit(2)
print(f"FROM {base}")
print("USER root")
if apt:
    print(f"RUN apt-get update && apt-get install -y {' '.join(apt)} && rm -rf /var/lib/apt/lists/*")
if npm:
    allowlist = " && ".join([f"echo 'only-built-dependencies[]={p}' >> /root/.npmrc" for p in npm])
    print(f"RUN {allowlist} && pnpm install -g {' '.join(npm)}")
print("USER node")
PY
  ) || {
    if [[ $? -eq 2 ]]; then
      echo "rebuild-per-group: $group_name pins $tag but container.json has no apt/npm packages — skipping"
      no_packages=$((no_packages+1))
      continue
    fi
    echo "rebuild-per-group: failed to construct Dockerfile for $group_name" >&2
    failed=$((failed+1))
    continue
  }

  echo "rebuild-per-group: $BASE_IMAGE moved ahead — rebuilding $tag for $group_name"
  tmpfile=$(mktemp -p "$DATA_DIR" "Dockerfile.${tag##*:}.XXXXXX")
  printf '%s\n' "$dockerfile" > "$tmpfile"
  if docker build -t "$tag" -f "$tmpfile" "$DATA_DIR" >/tmp/rebuild-per-group-build.log 2>&1; then
    echo "rebuild-per-group: $tag rebuilt successfully"
    rebuilt=$((rebuilt+1))
  else
    echo "rebuild-per-group: $tag rebuild FAILED — see /tmp/rebuild-per-group-build.log" >&2
    tail -20 /tmp/rebuild-per-group-build.log >&2
    failed=$((failed+1))
  fi
  rm -f "$tmpfile"
done < <(find "$NANOCLAW_DIR/groups" -mindepth 2 -maxdepth 2 -name container.json 2>/dev/null)

echo "rebuild-per-group: done — rebuilt=$rebuilt skipped=$skipped no_packages=$no_packages failed=$failed"
exit $(( failed > 0 ? 1 : 0 ))
