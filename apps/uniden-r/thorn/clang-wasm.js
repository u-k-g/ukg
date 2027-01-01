// Clang 19, lld, and wasm-ld for native Blood tests and wasm32 builds.
// Unpacks a Debian 12 runtime/dev sysroot, copies the runtime libraries clang
// and lld need, and exposes wrappers that set the loader path and native
// include/lib flags.
const clangBootstrap = thorn.import("clang-bootstrap@20261218T024810Z");

const sysroot = thorn.unpack({
  name: "clang-wasm-sysroot",
  version: "19.1.7",
  sysroot: true,
  archives: [
    {
      url: "https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main/g/glibc/libc6_2.36-9+deb12u14_amd64.deb",
      sha256: "ba4f88f73dbc3ae9055f3c20f4523bfdbaf1ad13ff95e258924f77d20b4fbedf",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main/g/glibc/libc6-dev_2.36-9+deb12u14_amd64.deb",
      sha256: "0218fc2befcd784c1b0c6292c0a137ce89fad054efaa579ad083bee0f2c01aae",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main/l/linux/linux-libc-dev_6.1.176-1_amd64.deb",
      sha256: "8bb258735b9dffbb111da778ebdd024750878e435ffd9dfcadcb6762ede6b4cf",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main/g/gcc-12/libstdc++6_12.2.0-14+deb12u1_amd64.deb",
      sha256: "5cd3171216d4ab0fc911cfe9c35509bf2dd8f47761c43b7f6a4296701551a24d",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main/g/gcc-12/libatomic1_12.2.0-14+deb12u1_amd64.deb",
      sha256: "fbd4e154a6b444229ea002cc209df099209c0adc09102e5fd21239a3d2b55e2d",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261215T000000Z/pool/main/g/gcc-12/libgcc-s1_12.2.0-14+deb12u1_amd64.deb",
      sha256: "3016e62cb4b7cd8038822870601f5ed131befe942774d0f745622cc77d8a88f7",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/g/gcc-12/libgcc-12-dev_12.2.0-14+deb12u1_amd64.deb",
      sha256: "d720259380a84f2ffc6fe516eff5cbe9c8a005138e8d6a5748747ba4b3404a82",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/g/gcc-12/libstdc++-12-dev_12.2.0-14+deb12u1_amd64.deb",
      sha256: "d28def6c23630432b57cb38a4c2fd67a79d4e0484027386ca6e8d6005c3d7a73",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/libf/libffi/libffi8_3.4.4-1_amd64.deb",
      sha256: "6d9f6c25c30efccce6d4bceaa48ea86c329a3432abb360a141f76ac223a4c34a",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/z/zlib/zlib1g_1.2.13.dfsg-1_amd64.deb",
      sha256: "d7dd1d1411fedf27f5e27650a6eff20ef294077b568f4c8c5e51466dc7c08ce4",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/libz/libzstd/libzstd1_1.5.4+dfsg2-5_amd64.deb",
      sha256: "6315b5ac38b724a710fb96bf1042019398cb656718b1522279a5185ed39318fa",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/x/xz-utils/liblzma5_5.4.1-1+deb12u1_amd64.deb",
      sha256: "f96d8876b53ec89d76a992bc199679b818cf518225a768954d9451fb556a4eb7",
      prefix: "deb",
    },
    {
      url: "https://snapshot.debian.org/archive/debian/20261218T024810Z/pool/main/n/ncurses/libtinfo6_6.4-4_amd64.deb",
      sha256: "072d908f38f51090ca28ca5afa3b46b2957dc61fe35094c0b851426859a49a51",
      prefix: "deb",
    },
  ],
});

export default thorn.build({
  name: "clang-wasm",
  version: "19.1.7",
  requires: [thorn.import("cxxruntime")],
  env: {
    CLANG_BOOT: clangBootstrap.path(),
    SYSROOT: sysroot.path(),
  },
  script: `
    set -eu
    mkdir -p "$out/bin" "$out/lib" "$out/sysroot/usr/lib"

    for lib in libffi.so.8 libz.so.1 libzstd.so.1 liblzma.so.5 libtinfo.so.6 libstdc++.so.6 libgcc_s.so.1 libatomic.so.1; do
      cp -L "$SYSROOT/lib/x86_64-linux-gnu/$lib" "$out/lib/$lib"
    done

    ln -s "$SYSROOT/include" "$out/sysroot/include"
    ln -s "$SYSROOT/lib" "$out/sysroot/lib"
    mkdir -p "$out/sysroot/lib64"
    ln -s ../lib/x86_64-linux-gnu/ld-linux-x86-64.so.2 "$out/sysroot/lib64/ld-linux-x86-64.so.2"
    ln -s "$SYSROOT/include" "$out/sysroot/usr/include"
    ln -s "$SYSROOT/lib/x86_64-linux-gnu" "$out/sysroot/usr/lib/x86_64-linux-gnu"

    cat > "$out/bin/clang" <<'WRAPPER'
#!/bin/sh
CLANG_BOOT="@CLANG_BOOT@"
ROOT_DIR="$0"
while [ -L "$ROOT_DIR" ]; do
  LINK_DIR="$(CDPATH= cd -- "$(dirname -- "$ROOT_DIR")" && pwd)"
  LINK_TARGET="$(readlink "$ROOT_DIR")"
  case "$LINK_TARGET" in
    /*) ROOT_DIR="$LINK_TARGET" ;;
    *) ROOT_DIR="$LINK_DIR/$LINK_TARGET" ;;
  esac
done
ROOT="$(CDPATH= cd -- "$(dirname -- "$ROOT_DIR")/.." && pwd)"
SYSROOT="$ROOT/sysroot"
LIBDIR="$ROOT/lib"
if [ -n "$LD_LIBRARY_PATH" ]; then
  LD_LIBRARY_PATH="$LIBDIR:$CLANG_BOOT/lib/llvm-19/lib:$CLANG_BOOT/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH"
else
  LD_LIBRARY_PATH="$LIBDIR:$CLANG_BOOT/lib/llvm-19/lib:$CLANG_BOOT/lib/x86_64-linux-gnu"
fi
export LD_LIBRARY_PATH

is_wasm=0
link=1
for arg in "$@"; do
  case "$arg" in
    *wasm32*|*wasm64*) is_wasm=1 ;;
    -c|-S|-E|-fsyntax-only|-M|-MM) link=0 ;;
  esac
done

if [ "$is_wasm" = 1 ]; then
  exec "$CLANG_BOOT/lib/llvm-19/bin/clang" "$@"
fi

if [ "$link" = 0 ]; then
  exec "$CLANG_BOOT/lib/llvm-19/bin/clang" \
    --sysroot="$SYSROOT" \
    -isystem "$SYSROOT/include" \
    -isystem "$SYSROOT/include/x86_64-linux-gnu" \
    "$@"
fi

exec "$CLANG_BOOT/lib/llvm-19/bin/clang" \
  --sysroot="$SYSROOT" \
  -isystem "$SYSROOT/include" \
  -isystem "$SYSROOT/include/x86_64-linux-gnu" \
  -B"$SYSROOT/lib/x86_64-linux-gnu" \
  -B"$SYSROOT/lib/gcc/x86_64-linux-gnu/12" \
  -L"$SYSROOT/lib/x86_64-linux-gnu" \
  -L"$SYSROOT/lib/gcc/x86_64-linux-gnu/12" \
  -fuse-ld=lld \
  -Wl,-rpath,"$LIBDIR" \
  "$@"
WRAPPER
    sed -i -e "s|@CLANG_BOOT@|$CLANG_BOOT|g" "$out/bin/clang"
    chmod +x "$out/bin/clang"

    cat > "$out/bin/clang++" <<'WRAPPER'
#!/bin/sh
CLANG_BOOT="@CLANG_BOOT@"
ROOT_DIR="$0"
while [ -L "$ROOT_DIR" ]; do
  LINK_DIR="$(CDPATH= cd -- "$(dirname -- "$ROOT_DIR")" && pwd)"
  LINK_TARGET="$(readlink "$ROOT_DIR")"
  case "$LINK_TARGET" in
    /*) ROOT_DIR="$LINK_TARGET" ;;
    *) ROOT_DIR="$LINK_DIR/$LINK_TARGET" ;;
  esac
done
ROOT="$(CDPATH= cd -- "$(dirname -- "$ROOT_DIR")/.." && pwd)"
SYSROOT="$ROOT/sysroot"
LIBDIR="$ROOT/lib"
if [ -n "$LD_LIBRARY_PATH" ]; then
  LD_LIBRARY_PATH="$LIBDIR:$CLANG_BOOT/lib/llvm-19/lib:$CLANG_BOOT/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH"
else
  LD_LIBRARY_PATH="$LIBDIR:$CLANG_BOOT/lib/llvm-19/lib:$CLANG_BOOT/lib/x86_64-linux-gnu"
fi
export LD_LIBRARY_PATH

is_wasm=0
link=1
for arg in "$@"; do
  case "$arg" in
    *wasm32*|*wasm64*) is_wasm=1 ;;
    -c|-S|-E|-fsyntax-only|-M|-MM) link=0 ;;
  esac
done

if [ "$is_wasm" = 1 ]; then
  exec "$CLANG_BOOT/lib/llvm-19/bin/clang++" "$@"
fi

if [ "$link" = 0 ]; then
  exec "$CLANG_BOOT/lib/llvm-19/bin/clang++" \
    --sysroot="$SYSROOT" \
    -isystem "$SYSROOT/include/c++/12" \
    -isystem "$SYSROOT/include/x86_64-linux-gnu/c++/12" \
    -isystem "$SYSROOT/include/c++/12/backward" \
    -isystem "$SYSROOT/include" \
    -isystem "$SYSROOT/include/x86_64-linux-gnu" \
    "$@"
fi

exec "$CLANG_BOOT/lib/llvm-19/bin/clang++" \
  --sysroot="$SYSROOT" \
  -isystem "$SYSROOT/include/c++/12" \
  -isystem "$SYSROOT/include/x86_64-linux-gnu/c++/12" \
  -isystem "$SYSROOT/include/c++/12/backward" \
  -isystem "$SYSROOT/include" \
  -isystem "$SYSROOT/include/x86_64-linux-gnu" \
  -B"$SYSROOT/lib/x86_64-linux-gnu" \
  -B"$SYSROOT/lib/gcc/x86_64-linux-gnu/12" \
  -L"$SYSROOT/lib/x86_64-linux-gnu" \
  -L"$SYSROOT/lib/gcc/x86_64-linux-gnu/12" \
  -fuse-ld=lld \
  -Wl,-rpath,"$LIBDIR" \
  "$@"
WRAPPER
    sed -i -e "s|@CLANG_BOOT@|$CLANG_BOOT|g" "$out/bin/clang++"
    chmod +x "$out/bin/clang++"

    write_linker() {
      name="$1"
      real="$2"
      cat > "$out/bin/$name" <<'WRAPPER'
#!/bin/sh
CLANG_BOOT="@CLANG_BOOT@"
ROOT_DIR="$0"
while [ -L "$ROOT_DIR" ]; do
  LINK_DIR="$(CDPATH= cd -- "$(dirname -- "$ROOT_DIR")" && pwd)"
  LINK_TARGET="$(readlink "$ROOT_DIR")"
  case "$LINK_TARGET" in
    /*) ROOT_DIR="$LINK_TARGET" ;;
    *) ROOT_DIR="$LINK_DIR/$LINK_TARGET" ;;
  esac
done
ROOT="$(CDPATH= cd -- "$(dirname -- "$ROOT_DIR")/.." && pwd)"
if [ -n "$LD_LIBRARY_PATH" ]; then
  LD_LIBRARY_PATH="$ROOT/lib:$CLANG_BOOT/lib/llvm-19/lib:$CLANG_BOOT/lib/x86_64-linux-gnu:$LD_LIBRARY_PATH"
else
  LD_LIBRARY_PATH="$ROOT/lib:$CLANG_BOOT/lib/llvm-19/lib:$CLANG_BOOT/lib/x86_64-linux-gnu"
fi
export LD_LIBRARY_PATH
exec "$CLANG_BOOT/lib/llvm-19/bin/@REAL@" "$@"
WRAPPER
      sed -i \
        -e "s|@CLANG_BOOT@|$CLANG_BOOT|g" \
        -e "s|@REAL@|$real|g" \
        "$out/bin/$name"
      chmod +x "$out/bin/$name"
    }

    write_linker ld.lld ld.lld
    write_linker wasm-ld wasm-ld
    write_linker lld lld
    ln -s clang "$out/bin/clang-19"
    ln -s clang++ "$out/bin/clang++-19"
    ln -s clang "$out/bin/clang-cpp"
    ln -s ld.lld "$out/bin/ld.lld-19"
    ln -s wasm-ld "$out/bin/wasm-ld-19"

    test -x "$out/bin/clang"
    test -x "$out/bin/wasm-ld"
    test -f "$out/lib/libffi.so.8"
    test -f "$out/lib/libstdc++.so.6"
    test -f "$out/sysroot/lib/gcc/x86_64-linux-gnu/12/crtbeginS.o"
  `,
});
