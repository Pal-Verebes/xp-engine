#!/bin/sh
# The engine's standalone pass: HEAD archived into an empty folder, then every package installed, tested (a skipped or todo test fails the pass), typechecked, linted and built there; the committed dist/ must be what it built; --tag then tags that commit with its version.
set -eu
dir=$(cd "$(dirname "$0")/.." && pwd)
top=$(git -C "$dir" rev-parse --show-toplevel)
prefix=$(git -C "$dir" rev-parse --show-prefix)
# The commit tested, fixed now: a commit landing during the pass is not the one tagged.
head=$(git -C "$dir" rev-parse HEAD)
# A wrong argument or a taken tag refused before the pass, never after it.
case "$#:${1:-}" in 0:|1:--tag) ;; *) echo "Usage: release.sh [--tag]" >&2; exit 2 ;; esac
tag="engine-v$(git -C "$top" show "$head:${prefix}package.json" | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0, 'utf-8')).version)")"
if [ "${1:-}" = "--tag" ] && git -C "$dir" rev-parse -q --verify "refs/tags/$tag" >/dev/null; then echo "release.sh: $tag exists: bump the version first" >&2; exit 2; fi
echo "standalone pass of HEAD (uncommitted changes are not tested)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/pass" "$tmp/committed"
git -C "$top" archive "$head:$prefix" | tar -x -C "$tmp/pass"
git -C "$top" archive "$head:$prefix" dist | tar -x -C "$tmp/committed"
for pkg in "$tmp/pass" "$tmp/pass/skeleton"; do
  echo "== $pkg"
  # Built from an empty dist/: tsc never cleans, so a file the build no longer writes would pass.
  (cd "$pkg" && pnpm install --frozen-lockfile)
  (cd "$pkg" && NO_COLOR=1 pnpm test 2>&1 || touch "$tmp/red") | tee "$tmp/test.log"
  if [ -e "$tmp/red" ]; then exit 1; fi
  # A skipped or todo test proves nothing: a box suite skips where its runtime or image is missing.
  if grep -E '^ *Tests .*(skipped|todo)' "$tmp/test.log" >&2; then echo "release.sh: tests not run in $pkg: make them run (podman, the image, compose), then release" >&2; exit 1; fi
  (cd "$pkg" && pnpm typecheck && pnpm lint && rm -rf dist && pnpm build)
done
# The plugin is the committed dist/: it must be byte for byte what the pass built and tested.
if ! diff -r "$tmp/committed/dist" "$tmp/pass/dist" >&2; then echo "release.sh: the committed dist/ is not what the pass built: pnpm build, then commit" >&2; exit 1; fi
if [ "${1:-}" = "--tag" ]; then git -C "$dir" tag "$tag" "$head"; fi
