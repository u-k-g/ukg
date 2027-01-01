// Builds the pinned blood-web package with the local host-bridge patch.
// Regenerates the minified JS runtime and embedded assets.blood, prunes
// upstream test files that need the verify package, and installs pkg/web, js,
// licenses, and the blood-web-root helper.
const bun = thorn.import("bun-bin@1.3.13");
const patch = thorn.import("./blood-web-patch/package.js");
const revision = "8c85c3e72a82c64792a0ede1a312526b9948f596";

export default thorn.build({
  name: "blood-web",
  version: `0.0.0-${revision.slice(0, 7)}`,
  source: {
    url: `https://github.com/anomalyco/blood-web/archive/${revision}.tar.gz`,
    sha256: "ad3e68aaca41dff6d2f9749689ad450573ad836dff1afff7db31d41d7b8144e9",
    strip: 1,
  },
  tools: [bun, patch],
  env: {
    PATCH_DIR: patch.path(),
  },
  script: `
    set -eu
    chmod -R u+w .

    bun "$PATCH_DIR/apply-patch.ts" "$PATCH_DIR/blood-web.patch" .

    find . -type f \\( -name '*_tests.blood' -o -name '*_spec.blood' -o -name 'tests.blood' \\) -exec rm -f {} +
    if find pkg -type f \\( -name '*_tests.blood' -o -name '*_spec.blood' -o -name 'tests.blood' \\) | grep -q .; then
      echo "test files remain after pruning" >&2
      exit 1
    fi

    bun scripts/build-js.mjs

    grep -q '__bwHostBridge' js/blood-host.js
    grep -q '__bwHostBridge' js/blood-host.min.js
    grep -q '__bwHostBridge' pkg/web/runtime/assets.blood
    test -f js/blood-worker.min.js

    mkdir -p "$out/pkg" "$out/js" "$out/bin" "$out/share/licenses/blood-web"
    cp -R pkg/web "$out/pkg/web"
    cp js/blood-*.js "$out/js/"
    cp LICENSE "$out/share/licenses/blood-web/"
    if [ -f README.md ]; then cp README.md "$out/share/licenses/blood-web/"; fi
    cp "$PATCH_DIR/PATCHES.md" "$out/share/licenses/blood-web/"
    cp "$PATCH_DIR/blood-web.patch" "$out/share/licenses/blood-web/"

    cat > "$out/bin/blood-web-root" <<'ROOT'
#!/bin/sh
set -eu
script="$0"
while [ -L "$script" ]; do
  dir="$(CDPATH= cd -- "$(dirname -- "$script")" && pwd)"
  target="$(readlink "$script")"
  case "$target" in
    /*) script="$target" ;;
    *) script="$dir/$target" ;;
  esac
done
cd "$(dirname -- "$script")/.."
pwd
ROOT
    chmod +x "$out/bin/blood-web-root"

    test -x "$out/bin/blood-web-root"
    test -f "$out/pkg/web/package.blood"
    test -f "$out/pkg/web/runtime/package.blood"
    test -f "$out/pkg/web/build/package.blood"
    test -f "$out/pkg/web/runtime/assets.blood"
    test -f "$out/js/blood-worker.min.js"
  `,
});
