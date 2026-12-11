#!/bin/sh
APP_NAME=fnos-editor
APP_DEST="${TRIM_APPDEST:-/var/apps/$APP_NAME/target}"
export TRIM_APPNAME="$APP_NAME"
export FNOS_EDITOR_GATEWAY_APPNAME=fnos-editor
export FNOS_EDITOR_UI_DIR="$APP_DEST/ui/dist"
export FNOS_EDITOR_CGI=1
exec "$APP_DEST/server" -cgi api
