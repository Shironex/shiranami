#!/usr/bin/env bash
# EAS runs this before the install (`eas-build-pre-install` in package.json).
#
# modules/youtube-audio needs Python 3.14 on the build machine: Chaquopy compiles
# the app's Python with it, and the minor version has to match the one that ships.
# EAS's images have an older one, so a pinned 3.14 goes into apps/mobile/.python,
# where the module's build.gradle looks first. Any 3.14.x will do.
set -euo pipefail

[[ "${EAS_BUILD_PLATFORM:-}" == android ]] || exit 0
if command -v python3.14 >/dev/null; then
  echo "Python is here already: $(python3.14 --version)"
  exit 0
fi
if [[ "$(uname -sm)" != 'Linux x86_64' ]]; then
  echo "No pinned Python for $(uname -sm). Install Python 3.14 and put python3.14 on the PATH." >&2
  exit 1
fi

RELEASE=20261215
VERSION=3.14.11
SHA256=af8720bd1e0d71d84f3da6cbf0d8ac93fc1bc381e868f173c880a3f134bd0b19
ARCHIVE="cpython-$VERSION+$RELEASE-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz"
TARGET="$(cd "$(dirname "$0")/.." && pwd)/.python"
DOWNLOAD="$(mktemp)"

curl -fsSL --retry 3 -o "$DOWNLOAD" \
  "https://github.com/astral-sh/python-build-standalone/releases/download/$RELEASE/${ARCHIVE/+/%2B}"
echo "$SHA256  $DOWNLOAD" | sha256sum -c -
mkdir -p "$TARGET"
tar xzf "$DOWNLOAD" -C "$TARGET" --strip-components=1
rm "$DOWNLOAD"
"$TARGET/bin/python3.14" --version
