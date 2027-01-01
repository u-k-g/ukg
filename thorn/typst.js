// Typst compiler pinned to the official musl Linux x86-64 release.
const version = "0.15.1";
const target = "x86_64-unknown-linux-musl";

export default thorn.build({
  name: "typst",
  version,
  source: {
    url: `https://github.com/typst/typst/releases/download/v${version}/typst-${target}.tar.xz`,
    sha256: "a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c",
    strip: 1,
  },
  script: `
    set -eu
    mkdir -p "$out/bin"
    cp "typst" "$out/bin/typst"
    chmod +x "$out/bin/typst"
    test -x "$out/bin/typst"
  `,
});
