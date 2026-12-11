#!/bin/bash
set -euo pipefail

# Build fnOS editor binaries, frontend, and local-debug FPK packages.
# Production distribution must use a developer key/certificate; --nosign is only
# used for local debugging as documented by fnpack.
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$ROOT_DIR/build"
FNPACK="${FNPACK:-$ROOT_DIR/.cache/bin/fnpack}"

export PATH="$ROOT_DIR/.cache/go/go/bin:$PATH"
export GOCACHE="$ROOT_DIR/.cache/go-build"
export GOPATH="$ROOT_DIR/.cache/go-path"
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export npm_config_cache="${npm_config_cache:-/tmp/fnos-editor-npm-cache}"
export NPM_CONFIG_CACHE="$npm_config_cache"

if [ ! -x "$FNPACK" ]; then
  echo "fnpack is required: download fnpack 1.3.3 from https://developer.fnnas.com/docs/cli/fnpack/ and set FNPACK." >&2
  exit 1
fi

if [ "$BUILD_DIR" != "$ROOT_DIR/build" ]; then
  echo "Unexpected build path: $BUILD_DIR" >&2
  exit 2
fi
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/x86" "$BUILD_DIR/arm"

echo "=== Testing Go server ==="
cd "$ROOT_DIR/apps/server"
go test ./...

echo "=== Building Go binaries ==="
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "$BUILD_DIR/x86/fnos-editor-server" ./cmd/server
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o "$BUILD_DIR/arm/fnos-editor-server" ./cmd/server

echo "=== Building frontend ==="
cd "$ROOT_DIR/apps/web"
npm run build
cp -r dist "$BUILD_DIR/x86/ui"
cp -r dist "$BUILD_DIR/arm/ui"

for arch in x86 arm; do
  echo "=== Packaging $arch ==="
  PKG_DIR="$BUILD_DIR/$arch/pkg"
  mkdir -p "$PKG_DIR"
  cp "$ROOT_DIR/packaging/fnos/manifest" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/config" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/app" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/cmd" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/wizard" "$PKG_DIR/"
  cp "$ROOT_DIR/packaging/fnos/ICON.PNG" "$PKG_DIR/"
  cp "$ROOT_DIR/packaging/fnos/ICON_256.PNG" "$PKG_DIR/"
  cp "$BUILD_DIR/$arch/fnos-editor-server" "$PKG_DIR/app/server"
  cp -r "$BUILD_DIR/$arch/ui" "$PKG_DIR/app/ui/dist"
  # Generic debug builds retain the Socket runtime. CGI belongs only to the
  # explicitly built Root on-demand variant.
  rm -f "$PKG_DIR/app/ui/index.cgi" "$PKG_DIR/app/ui/api.cgi" "$PKG_DIR/cmd/main.cgi"
  chmod +x "$PKG_DIR/app/server" "$PKG_DIR/cmd/"*

  if [ "$arch" = arm ]; then
    sed -i 's/^platform=x86$/platform=arm/' "$PKG_DIR/manifest"
  fi

  pushd "$BUILD_DIR/$arch" >/dev/null
  if [ "${FNOS_EDITOR_SIGN:-0}" = 1 ]; then
    : "${FNOS_EDITOR_KEY:?Set FNOS_EDITOR_KEY when FNOS_EDITOR_SIGN=1}"
    : "${FNOS_EDITOR_CERT:?Set FNOS_EDITOR_CERT when FNOS_EDITOR_SIGN=1}"
    "$FNPACK" build -d "$PKG_DIR" --key "$FNOS_EDITOR_KEY" --cert "$FNOS_EDITOR_CERT"
  else
    echo "Building unsigned local-debug package (fnpack --nosign)."
    "$FNPACK" build -d "$PKG_DIR" --nosign
  fi
  popd >/dev/null
done

echo "=== Build artifacts ==="
find "$BUILD_DIR" -maxdepth 3 -type f -name '*.fpk' -printf '%p %s bytes\n'
