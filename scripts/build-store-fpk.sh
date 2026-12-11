#!/bin/bash
set -euo pipefail

# Build a store-compliant, non-root package. The Root debug package remains a
# separate artifact and is not modified by this script.
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$ROOT_DIR/build/store"
STORE_APPNAME="${STORE_APPNAME:-com.qq85423296.fnos-editor}"
STORE_GATEWAY_APPNAME="${STORE_GATEWAY_APPNAME:-${STORE_APPNAME//./-}}"
FNPACK="${FNPACK:-$ROOT_DIR/.cache/bin/fnpack}"

export PATH="$ROOT_DIR/.cache/go/go/bin:$PATH"
export GOCACHE="$ROOT_DIR/.cache/go-build"
export GOPATH="$ROOT_DIR/.cache/go-path"
export GOPROXY="${GOPROXY:-https://goproxy.cn,direct}"
export npm_config_cache="${npm_config_cache:-/tmp/fnos-editor-npm-cache}"
export NPM_CONFIG_CACHE="$npm_config_cache"

if [ ! -x "$FNPACK" ]; then
  echo "fnpack is required; set FNPACK to its path." >&2
  exit 1
fi
if [ "$BUILD_DIR" != "$ROOT_DIR/build/store" ]; then
  echo "Unexpected store build path: $BUILD_DIR" >&2
  exit 2
fi
if [[ ! "$STORE_APPNAME" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
  echo "Invalid store appname: $STORE_APPNAME" >&2
  exit 2
fi
if [[ ! "$STORE_GATEWAY_APPNAME" =~ ^[A-Za-z0-9][A-Za-z0-9_-]*$ ]]; then
  echo "Gateway appname must be one URL-safe segment without dots: $STORE_GATEWAY_APPNAME" >&2
  exit 2
fi
rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/x86" "$BUILD_DIR/arm"

echo "=== Testing Go server ==="
cd "$ROOT_DIR/apps/server"
go test ./...
go vet ./...

echo "=== Building Go binaries ==="
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "$BUILD_DIR/x86/fnos-editor-server" ./cmd/server
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o "$BUILD_DIR/arm/fnos-editor-server" ./cmd/server

echo "=== Building non-root frontend ==="
cd "$ROOT_DIR/apps/web"
VITE_FNOS_EDITOR_STORE=1 VITE_FNOS_EDITOR_APPNAME="$STORE_APPNAME" VITE_FNOS_EDITOR_GATEWAY_APPNAME="$STORE_GATEWAY_APPNAME" npm run build
cp -r dist "$BUILD_DIR/x86/ui"
cp -r dist "$BUILD_DIR/arm/ui"

for arch in x86 arm; do
  echo "=== Packaging non-root $arch ==="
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
  mkdir -p "$PKG_DIR/app/ui/dist/ui"
  cp -r "$PKG_DIR/app/ui/images" "$PKG_DIR/app/ui/dist/ui/"

  sed -i 's/"run-as": "root"/"run-as": "package"/' "$PKG_DIR/config/privilege"
  sed -i "s/^appname=.*/appname=$STORE_APPNAME/" "$PKG_DIR/manifest"
  sed -i "s/^desktop_applaunchname=.*/desktop_applaunchname=$STORE_APPNAME.main/" "$PKG_DIR/manifest"
  sed -i "s/\"fnos-editor\.main\"/\"$STORE_APPNAME.main\"/" "$PKG_DIR/app/ui/config"
  sed -i "s#/app/fnos-editor#/app/$STORE_GATEWAY_APPNAME#g" "$PKG_DIR/app/ui/config"
  sed -i 's/"title": "飞牛编辑器"/"title": "文档编辑器"/' "$PKG_DIR/app/ui/config"
  # The store keeps its reviewed gateway service. Do not ship unused CGI entry
  # scripts or the CGI lifecycle template in this variant.
  rm -f "$PKG_DIR/app/ui/index.cgi" "$PKG_DIR/app/ui/api.cgi" "$PKG_DIR/cmd/main.cgi"
  sed -i '/^BINARY=/a export FNOS_EDITOR_STORE=1' "$PKG_DIR/cmd/main"
  sed -i "/^BINARY=/a export FNOS_EDITOR_GATEWAY_APPNAME=$STORE_GATEWAY_APPNAME" "$PKG_DIR/cmd/main"
  sed -i "/^BINARY=/a export TRIM_APPNAME=$STORE_APPNAME" "$PKG_DIR/cmd/main"
  if [ "$arch" = arm ]; then
    sed -i 's/^platform=x86$/platform=arm/' "$PKG_DIR/manifest"
  fi
  chmod +x "$PKG_DIR/app/server" "$PKG_DIR/cmd/"*

  pushd "$BUILD_DIR/$arch" >/dev/null
  if [ "${FNOS_EDITOR_SIGN:-0}" = 1 ]; then
    : "${FNOS_EDITOR_KEY:?Set FNOS_EDITOR_KEY when FNOS_EDITOR_SIGN=1}"
    : "${FNOS_EDITOR_CERT:?Set FNOS_EDITOR_CERT when FNOS_EDITOR_SIGN=1}"
    "$FNPACK" build -d "$PKG_DIR" --key "$FNOS_EDITOR_KEY" --cert "$FNOS_EDITOR_CERT"
  else
    echo "Building unsigned non-root local-test package (fnpack --nosign)."
    "$FNPACK" build -d "$PKG_DIR" --nosign
  fi
  if [ ! -f "$BUILD_DIR/$arch/$STORE_APPNAME.fpk" ]; then
    echo "fnpack did not produce the $arch package" >&2
    exit 1
  fi
  if [ "$BUILD_DIR/$arch/$STORE_APPNAME.fpk" != "$BUILD_DIR/$arch/fnos-editor.fpk" ]; then
    mv "$BUILD_DIR/$arch/$STORE_APPNAME.fpk" "$BUILD_DIR/$arch/fnos-editor.fpk"
  fi
  verify_args=(
    "$BUILD_DIR/$arch/fnos-editor.fpk"
    --app-name "$STORE_APPNAME"
    --gateway-name "$STORE_GATEWAY_APPNAME"
    --arch "$arch"
    --source-manifest "$ROOT_DIR/packaging/fnos/manifest"
  )
  if [ "${FNOS_EDITOR_SIGN:-0}" != 1 ]; then
    verify_args+=(--allow-unsigned)
  fi
  python3 "$ROOT_DIR/scripts/verify-store-fpk.py" "${verify_args[@]}"
  popd >/dev/null
done

(
  cd "$BUILD_DIR"
  sha256sum x86/fnos-editor.fpk arm/fnos-editor.fpk > SHA256SUMS
)

echo "=== Store artifacts ==="
find "$BUILD_DIR" -maxdepth 3 -type f -name '*.fpk' -printf '%p %s bytes\n'
