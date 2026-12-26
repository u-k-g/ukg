// Local Blood 0.0.21 recipe for THE HOA (synced with scripts/blood-version.json).
// Avoids registry blood-bin's cxxruntime dependency (anomalyco/thorn#6), which
// patches DT_RPATH and breaks Blood 0.0.21's K2 sysroot hash check.
const version = "0.0.21";

const assets = {
  "linux-amd64": {
    target: "linux-x86_64",
    sha256: "d04da5052614a835d88a8b8f8e6a49d1a0351bdb8d20b0428f71d397247ab53c",
  },
  "linux-x86_64": {
    target: "linux-x86_64",
    sha256: "d04da5052614a835d88a8b8f8e6a49d1a0351bdb8d20b0428f71d397247ab53c",
  },
  "linux-arm64": {
    target: "linux-arm64",
    sha256: "6b64e1616218c160e4d42788cf559bff881f454b457e60e7df96f60ffa298870",
  },
  "darwin-arm64": {
    target: "macos-arm64",
    sha256: "6e9ab48ee402bbec2d22ac5fcf414ab01d2fe5faec5a52c6204df1d299245f5a",
  },
};

const asset = assets[thorn.platform];
if (!asset) {
  throw new Error(`Unsupported platform for blood ${version}: ${thorn.platform}`);
}

const mac = thorn.platform === "darwin-arm64";
const release = `https://github.com/anomalyco/blood/releases/download/v${version}`;

export default thorn.build({
  name: "blood-bin",
  version,
  requires: mac ? [] : [thorn.import("libc")],
  source: {
    url: `${release}/blood-${version}-${asset.target}.tar.gz`,
    sha256: asset.sha256,
    strip: 0,
  },
  script: `
    mkdir -p "$out/bin" "$out/lib/blood" "$out/share/licenses/blood-bin"
    for f in blood blood-dev std-store share README.md THIRD-PARTY-NOTICES.md; do
      if [ -e "$f" ]; then cp -R "$f" "$out/lib/blood/"; fi
    done
    test -x "$out/lib/blood/blood"
    test -s "$out/lib/blood/std-store/sysroot.k2"
    cp LICENSE "$out/share/licenses/blood-bin/"
    if [ -f UNICODE-LICENSE.txt ]; then cp UNICODE-LICENSE.txt "$out/share/licenses/blood-bin/"; fi
    ln -s ../lib/blood/blood "$out/bin/blood"
  `,
});
