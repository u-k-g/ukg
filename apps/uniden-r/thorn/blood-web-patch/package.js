// Packages the local blood-web patch, applier, and notice as a Thorn build input.
export default thorn.build({
  name: "blood-web-patch",
  version: "8c85c3e",
  source: ".",
  script: `
    set -eu
    mkdir -p "$out"
    cp blood-web.patch apply-patch.ts PATCHES.md "$out/"
    chmod +x "$out/apply-patch.ts"
  `,
});
