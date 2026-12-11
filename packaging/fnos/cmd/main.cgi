#!/bin/bash
set -u

APP_DEST="${TRIM_APPDEST:?}"
PKG_VAR="${TRIM_PKGVAR:?}"
SOCKET_PATH="$APP_DEST/app.sock"
PID_FILE="$PKG_VAR/app.pid"
LOG_DIR="$PKG_VAR/logs"
LOG_FILE="$LOG_DIR/app.log"
BINARY="$APP_DEST/server"

mkdir -p "$PKG_VAR/recovery" "$LOG_DIR"

log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$LOG_FILE"
}

# fnOS shows TRIM_TEMP_LOGFILE content to the user when a lifecycle script
# fails. Report actionable reasons there, not only in the private app log.
user_error() {
  if [ -n "${TRIM_TEMP_LOGFILE:-}" ]; then
    printf '%s\n' "$1" >> "$TRIM_TEMP_LOGFILE" 2>/dev/null || true
  fi
}

same_server_executable() {
  local executable
  executable=$(readlink "$1" 2>/dev/null) || return 1
  [ "$executable" = "$BINARY" ] || [ "$executable" = "$BINARY (deleted)" ]
}

is_running() {
  [ -r "$PID_FILE" ] || return 1
  pid=$(tr -cd '0-9' < "$PID_FILE")
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null || return 1
  same_server_executable "/proc/$pid/exe"
}

# Print only PIDs whose executable is this installation's server. The exact
# executable check avoids killing unrelated programs that happen to be named
# "server". "(deleted)" matches a pre-update binary still running after the
# package file was atomically replaced.
server_pids() {
  local keep="${1:-}" proc candidate
  for proc in /proc/[0-9]*; do
    candidate="${proc##*/}"
    [ "$candidate" = "$keep" ] && continue
    if same_server_executable "$proc/exe"; then
      printf '%s\n' "$candidate"
    fi
  done
}

terminate_servers() {
  local keep="${1:-}" pids remaining
  pids=$(server_pids "$keep")
  [ -z "$pids" ] && return 0
  # shellcheck disable=SC2086 # PIDs are generated as numeric /proc names.
  kill -TERM $pids 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    remaining=$(server_pids "$keep")
    [ -z "$remaining" ] && return 0
    sleep 1
  done
  remaining=$(server_pids "$keep")
  if [ -n "$remaining" ]; then
    # shellcheck disable=SC2086
    kill -KILL $remaining 2>/dev/null || true
  fi
}

start() {
  # CGI requests are launched by fnOS on demand. Starting the application only
  # removes legacy Unix-socket servers; it never starts a resident process.
  terminate_servers
  rm -f "$PID_FILE" "$SOCKET_PATH"
  log "CGI on-demand mode ready; no resident server started"
  return 0
}

stop() {
  terminate_servers
  rm -f "$PID_FILE" "$SOCKET_PATH"
  log "stopped all editor server instances"
  return 0
}

case "${1:-}" in
  start) start ;;
  stop) stop ;;
  status)
    # CGI has no resident process to report. Returning running keeps the
    # desktop entry available; fnOS launches a process for each request.
    exit 0
    ;;
  *) exit 1 ;;
esac
