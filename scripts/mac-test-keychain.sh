#!/usr/bin/env bash
# Creates or deletes a throwaway, self-signed code-signing certificate in a temporary keychain,
# for the CI signing test (apps/desktop/build/ci-test-signing.ts). It never needs a secret and
# never changes the login keychain. It does add the temporary keychain to the user's keychain
# search list, because codesign only finds identities there. `delete` puts the saved list back.
# Usage:
#   scripts/mac-test-keychain.sh create <dir>   prints the two variables the test config reads,
#                                               and also writes them to $GITHUB_ENV in Actions
#   scripts/mac-test-keychain.sh delete <dir>
set -euo pipefail

action="${1:-}"
dir="${2:-}"
if [ -z "$action" ] || [ -z "$dir" ]; then
  echo "Usage: $0 create|delete <dir>" >&2
  exit 1
fi
if [ "$(uname -s)" != "Darwin" ]; then
  echo "This script only runs on macOS." >&2
  exit 1
fi

keychain="$dir/boafodesk-test.keychain-db"
saved_list="$dir/search-list"

restore_search_list() {
  if [ -f "$saved_list" ]; then
    local entries=()
    while IFS= read -r line; do
      [ -n "$line" ] && entries+=("$line")
    done < "$saved_list"
    security list-keychains -d user -s "${entries[@]}"
    rm -f "$saved_list"
  fi
}

case "$action" in
  create)
    if [ -e "$keychain" ]; then
      echo "$keychain already exists. Run '$0 delete $dir' first." >&2
      exit 1
    fi
    mkdir -p "$dir"
    # Always LibreSSL from the system: its PKCS#12 files import into a keychain as they are.
    openssl=/usr/bin/openssl
    cat > "$dir/cert.cnf" <<'CONF'
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = Boafodesk CI Test Signing
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
CONF
    "$openssl" req -x509 -newkey rsa:2048 -nodes -days 1 -config "$dir/cert.cnf" \
      -keyout "$dir/key.pem" -out "$dir/cert.pem" 2> /dev/null
    p12_password="$("$openssl" rand -hex 16)"
    keychain_password="$("$openssl" rand -hex 16)"
    "$openssl" pkcs12 -export -inkey "$dir/key.pem" -in "$dir/cert.pem" -out "$dir/cert.p12" \
      -passout "pass:$p12_password"
    rm -f "$dir/key.pem"

    security create-keychain -p "$keychain_password" "$keychain"
    security set-keychain-settings "$keychain"
    security unlock-keychain -p "$keychain_password" "$keychain"
    security import "$dir/cert.p12" -k "$keychain" -P "$p12_password" -T /usr/bin/codesign > /dev/null
    rm -f "$dir/cert.p12"
    # Lets codesign use the key without a dialog.
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" \
      "$keychain" > /dev/null

    security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//' > "$saved_list"
    entries=()
    while IFS= read -r line; do
      [ -n "$line" ] && entries+=("$line")
    done < "$saved_list"
    security list-keychains -d user -s "${entries[@]}" "$keychain"

    # The certificate is not trusted, so it is listed without -v and marked CSSMERR_TP_NOT_TRUSTED.
    identity="$(security find-identity -p codesigning "$keychain" \
      | awk '/Boafodesk CI Test Signing/ { print $2; exit }')"
    if [ -z "$identity" ]; then
      echo "The test identity was not found in $keychain." >&2
      restore_search_list
      exit 1
    fi
    echo "BOAFODESK_TEST_SIGN_IDENTITY=$identity"
    echo "BOAFODESK_TEST_SIGN_KEYCHAIN=$keychain"
    if [ -n "${GITHUB_ENV:-}" ]; then
      {
        echo "BOAFODESK_TEST_SIGN_IDENTITY=$identity"
        echo "BOAFODESK_TEST_SIGN_KEYCHAIN=$keychain"
      } >> "$GITHUB_ENV"
    fi
    ;;
  delete)
    restore_search_list
    if [ -e "$keychain" ]; then
      security delete-keychain "$keychain"
    fi
    rm -f "$dir/cert.cnf" "$dir/cert.pem" "$dir/key.pem" "$dir/cert.p12"
    ;;
  *)
    echo "Usage: $0 create|delete <dir>" >&2
    exit 1
    ;;
esac
