#!/bin/bash
set -euo pipefail

# Build the optional Root variant of the SAME application identity.
#
# The store package must keep run-as=package and the /volN boundary (review
# requirement). Power users can manually install this variant to edit system
# paths. Identity, gateway, entries, data directories and self-update packages
# are all shared: only config/privilege (root) and the FNOS_EDITOR_STORE flag
# differ, so switching between variants keeps every authorization and draft.
#
# The variant version is one patch above the manifest so the app center treats
# a manual installation as an upgrade of the same app.
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$ROOT_DIR/build/root"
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

BASE_VERSION="$(sed -n 's/^version=//p' "$ROOT_DIR/packaging/fnos/manifest" | head -1)"
MAJOR="${BASE_VERSION%%.*}"
REST="${BASE_VERSION#*.}"
MINOR="${REST%%.*}"
PATCH="${REST##*.}"
ROOT_VERSION="${ROOT_VERSION:-$MAJOR.$MINOR.$((PATCH + 1))}"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/x86" "$BUILD_DIR/arm"

echo "=== Testing Go server ==="
cd "$ROOT_DIR/apps/server"
go test ./...
go vet ./...

echo "=== Building Go binaries ==="
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="-s -w" -o "$BUILD_DIR/x86/fnos-editor-server" ./cmd/server
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -ldflags="-s -w" -o "$BUILD_DIR/arm/fnos-editor-server" ./cmd/server

echo "=== Building root-variant frontend ==="
cd "$ROOT_DIR/apps/web"
VITE_FNOS_EDITOR_CGI=1 VITE_FNOS_EDITOR_APPNAME="$STORE_APPNAME" VITE_FNOS_EDITOR_GATEWAY_APPNAME="$STORE_GATEWAY_APPNAME" npm run build
cp -r dist "$BUILD_DIR/x86/ui"
cp -r dist "$BUILD_DIR/arm/ui"

for arch in x86 arm; do
  echo "=== Packaging root variant $arch ==="
  PKG_DIR="$BUILD_DIR/$arch/pkg"
  mkdir -p "$PKG_DIR"
  cp "$ROOT_DIR/packaging/fnos/manifest" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/config" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/app" "$PKG_DIR/"
  cp -r "$ROOT_DIR/packaging/fnos/cmd" "$PKG_DIR/"
  cp "$ROOT_DIR/packaging/fnos/cmd/main.cgi" "$PKG_DIR/cmd/main"
  rm -f "$PKG_DIR/cmd/main.cgi"
  cp "$ROOT_DIR/packaging/fnos/ui-config.cgi" "$PKG_DIR/app/ui/config"
  cp -r "$ROOT_DIR/packaging/fnos/wizard" "$PKG_DIR/"
  cp "$ROOT_DIR/packaging/fnos/ICON.PNG" "$PKG_DIR/"
  cp "$ROOT_DIR/packaging/fnos/ICON_256.PNG" "$PKG_DIR/"
  cp "$BUILD_DIR/$arch/fnos-editor-server" "$PKG_DIR/app/server"
  cp -r "$BUILD_DIR/$arch/ui" "$PKG_DIR/app/ui/dist"
  mkdir -p "$PKG_DIR/app/ui/dist/ui"
  cp -r "$PKG_DIR/app/ui/images" "$PKG_DIR/app/ui/dist/ui/"

  # Same application identity as the store package.
  sed -i "s/^appname=.*/appname=$STORE_APPNAME/" "$PKG_DIR/manifest"
  sed -i "s/^version=.*/version=$ROOT_VERSION/" "$PKG_DIR/manifest"
  sed -i 's/^ctl_stop=.*/ctl_stop=false/' "$PKG_DIR/manifest"
  sed -i "s/^desktop_applaunchname=.*/desktop_applaunchname=$STORE_APPNAME.main/" "$PKG_DIR/manifest"
  sed -i "s/\"fnos-editor\.main\"/\"$STORE_APPNAME.main\"/" "$PKG_DIR/app/ui/config"
  sed -i "s#/cgi/ThirdParty/fnos-editor#/cgi/ThirdParty/$STORE_APPNAME#g" "$PKG_DIR/app/ui/config"
  sed -i 's/"title": "飞牛编辑器"/"title": "文档编辑器"/' "$PKG_DIR/app/ui/config"
  for cgi in index.cgi api.cgi; do
    sed -i "s/^APP_NAME=.*/APP_NAME=$STORE_APPNAME/" "$PKG_DIR/app/ui/$cgi"
    sed -i "s/^export FNOS_EDITOR_GATEWAY_APPNAME=.*/export FNOS_EDITOR_GATEWAY_APPNAME=$STORE_GATEWAY_APPNAME/" "$PKG_DIR/app/ui/$cgi"
  done
  # Root variant: privilege stays run-as root (the packaging default) and the
  # store-mode env flag is intentionally NOT injected.
  sed -i "/^BINARY=/a export TRIM_APPNAME=$STORE_APPNAME" "$PKG_DIR/cmd/main"
  sed -i "/^BINARY=/a export FNOS_EDITOR_GATEWAY_APPNAME=$STORE_GATEWAY_APPNAME" "$PKG_DIR/cmd/main"
  if [ "$arch" = arm ]; then
    sed -i 's/^platform=x86$/platform=arm/' "$PKG_DIR/manifest"
  fi
  chmod +x "$PKG_DIR/app/server" "$PKG_DIR/app/ui/index.cgi" "$PKG_DIR/app/ui/api.cgi" "$PKG_DIR/cmd/"*

  pushd "$BUILD_DIR/$arch" >/dev/null
  if [ "${FNOS_EDITOR_SIGN:-0}" = 1 ]; then
    : "${FNOS_EDITOR_KEY:?Set FNOS_EDITOR_KEY when FNOS_EDITOR_SIGN=1}"
    : "${FNOS_EDITOR_CERT:?Set FNOS_EDITOR_CERT when FNOS_EDITOR_SIGN=1}"
    "$FNPACK" build -d "$PKG_DIR" --key "$FNOS_EDITOR_KEY" --cert "$FNOS_EDITOR_CERT"
  else
    echo "Building unsigned root variant (fnpack --nosign)."
    "$FNPACK" build -d "$PKG_DIR" --nosign
  fi
  if [ ! -f "$BUILD_DIR/$arch/$STORE_APPNAME.fpk" ]; then
    echo "fnpack did not produce the $arch root package" >&2
    exit 1
  fi
  mv "$BUILD_DIR/$arch/$STORE_APPNAME.fpk" "$BUILD_DIR/$arch/fnos-editor-root.fpk"
  verify_args=(
    "$BUILD_DIR/$arch/fnos-editor-root.fpk"
    --app-name "$STORE_APPNAME"
    --gateway-name "$STORE_GATEWAY_APPNAME"
    --arch "$arch"
    --source-manifest "$ROOT_DIR/packaging/fnos/manifest"
    --runtime cgi
    --allow-root
    --expected-version "$ROOT_VERSION"
  )
  if [ "${FNOS_EDITOR_SIGN:-0}" != 1 ]; then
    verify_args+=(--allow-unsigned)
  fi
  python3 "$ROOT_DIR/scripts/verify-store-fpk.py" "${verify_args[@]}"
  popd >/dev/null
done

echo "=== Root variant artifacts ==="
find "$BUILD_DIR" -maxdepth 3 -type f -name '*.fpk' -printf '%p %s bytes\n'
echo "Variant version: $ROOT_VERSION (store: $BASE_VERSION)"
echo "Install manually with: fnos-cli app install-fpk build/root/<arch>/fnos-editor-root.fpk --volume-id <id> --yes"
