#!/bin/bash
set -euo pipefail

# Build signed store packages only after the official certificate is issued.
ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
KEY="${FNOS_EDITOR_KEY:?Set FNOS_EDITOR_KEY to the private key used for the CSR}"
CERT="${FNOS_EDITOR_CERT:?Set FNOS_EDITOR_CERT to the issued developer certificate}"
FNPACK="${FNPACK:-$ROOT_DIR/.cache/bin/fnpack}"

for file in "$KEY" "$CERT" "$FNPACK"; do
  if [ ! -r "$file" ]; then
    echo "Required file is not readable: $file" >&2
    exit 1
  fi
done

key_hash=$(openssl pkey -in "$KEY" -pubout -outform DER 2>/dev/null | openssl dgst -sha256 | awk '{print $NF}')
cert_hash=$(openssl x509 -in "$CERT" -noout -pubkey 2>/dev/null | openssl pkey -pubin -pubout -outform DER 2>/dev/null | openssl dgst -sha256 | awk '{print $NF}')
if [ -z "$key_hash" ] || [ "$key_hash" != "$cert_hash" ]; then
  echo "The certificate does not match the private key." >&2
  exit 1
fi
openssl x509 -in "$CERT" -noout -subject -dates
"$FNPACK" cert import -key "$KEY" -crt "$CERT"
"$FNPACK" cert status
FNOS_EDITOR_SIGN=1 FNOS_EDITOR_KEY="$KEY" FNOS_EDITOR_CERT="$CERT" FNPACK="$FNPACK" bash "$ROOT_DIR/scripts/build-store-fpk.sh"
