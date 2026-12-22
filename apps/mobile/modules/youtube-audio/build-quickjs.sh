#!/usr/bin/env bash
# Rebuilds android/src/main/jniLibs/arm64-v8a/libqjs.so: the QuickJS-NG command
# line program (MIT) under a library name, because Android lets an app execute
# files only from its native library folder.
#
# The build is reproducible: with the versions below it gives BINARY_SHA256
# again, byte for byte (checked on macOS). After changing a version, put the new sum here.
#
# usage: ANDROID_HOME=... ./build-quickjs.sh   (needs curl, shasum, tar)
set -euo pipefail

VERSION=0.18.0
SOURCE_SHA256=28bcd89aa3683fd2a946537e5ce3f11cc46b5cbf3383c7561aaef3df5ff9f1dd
BINARY_SHA256=6bd53e11b3814c5b536bcad180cb3218d88ad6aa239b25f2bb3802370d45a65e
NDK="$ANDROID_HOME/ndk/27.1.12297006"
CMAKE="$ANDROID_HOME/cmake/3.22.1/bin"
OUT="$(cd "$(dirname "$0")" && pwd)/android/src/main/jniLibs/arm64-v8a/libqjs.so"
WORK="$(mktemp -d)"

curl -fsSL -o "$WORK/src.tar.gz" "https://github.com/quickjs-ng/quickjs/archive/refs/tags/v$VERSION.tar.gz"
echo "$SOURCE_SHA256  $WORK/src.tar.gz" | shasum -a 256 -c -
mkdir "$WORK/src"
tar xzf "$WORK/src.tar.gz" -C "$WORK/src" --strip-components=1

# 16 KB pages: required by Android 15 and newer devices that use them. The
# prefix map and the missing build id keep the temporary folder out of the file.
"$CMAKE/cmake" -S "$WORK/src" -B "$WORK/build" -G Ninja \
  -DCMAKE_MAKE_PROGRAM="$CMAKE/ninja" \
  -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-24 -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_FLAGS="-ffile-prefix-map=$WORK=." \
  -DCMAKE_EXE_LINKER_FLAGS="-Wl,-z,max-page-size=16384 -Wl,--gc-sections -Wl,--build-id=none"
"$CMAKE/cmake" --build "$WORK/build" --target qjs_exe

"$NDK"/toolchains/llvm/prebuilt/*/bin/llvm-strip -o "$OUT" "$WORK/build/qjs"
echo "wrote $OUT (sources left in $WORK)"
echo "$BINARY_SHA256  $OUT" | shasum -a 256 -c -
