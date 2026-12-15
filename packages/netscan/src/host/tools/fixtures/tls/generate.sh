#!/bin/sh
# Generates the TLS test certificates. Test use only: the keys are public.
# Needs OpenSSL 3.4 or later for -not_before and -not_after.
set -eu
cd "$(dirname "$0")"
FAR=20991231000000Z
START=20250101000000Z

key() { openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$1" 2>/dev/null; }

key root-key.pem
openssl req -x509 -new -key root-key.pem -sha256 -subj "/CN=Boafodesk Test Root" \
  -not_before "$START" -not_after "$FAR" \
  -addext "basicConstraints=critical,CA:TRUE" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -out root.pem

# name, subject CN, subjectAltName, not before, not after
leaf() {
  key "$1-key.pem"
  openssl req -new -key "$1-key.pem" -subj "/CN=$2" -out "$1.csr"
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA root.pem -CAkey root-key.pem -sha256 \
    -not_before "$4" -not_after "$5" -set_serial "0x$(openssl rand -hex 8)" \
    -extfile "$1.ext" -out "$1.pem" 2>/dev/null
  rm "$1.csr" "$1.ext"
}
leaf leaf localhost "DNS:localhost,IP:127.0.0.1" "$START" "$FAR"
leaf expired localhost "DNS:localhost,IP:127.0.0.1" 20200101000000Z 20210101000000Z
leaf wrong-name other.test "DNS:other.test" "$START" "$FAR"

key self-signed-key.pem
openssl req -x509 -new -key self-signed-key.pem -sha256 -subj "/CN=localhost" \
  -not_before "$START" -not_after "$FAR" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
  -out self-signed.pem

# Only the issued certificates are needed; a new run makes a new root.
rm root-key.pem
