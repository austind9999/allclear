#!/bin/sh
# Set the TestFlight "What to Test" notes on a build.
#
#   scripts/testflight-notes.sh <buildNumber> <notesFile>
#
# Exit codes:  0 notes set · 2 bad usage or request failed · 3 build not
# uploaded yet · 4 build still processing · 5 the API rejected the write.
# 3 and 4 are the retryable ones, so a wait loop is just:
#
#   until scripts/testflight-notes.sh 25 notes.txt; do
#     [ $? -eq 3 ] || [ $? -eq 4 ] || exit 1
#     sleep 60
#   done
#
# WHY curl AND NOT node: Node cannot verify api.appstoreconnect.apple.com. It
# is handed the genuine Apple chain (api.appstoreconnect.apple.com -> Apple
# Public EV Server ECC CA 1 - G1 -> DigiCert Global Root G3), it HAS G3 in its
# bundled roots, and the intermediate's signature verifies against G3's public
# key - but X509Certificate.checkIssued() returns false, so the name
# comparison fails and you get UNABLE_TO_GET_ISSUER_CERT_LOCALLY. A
# cross-signed or re-encoded root. `node --use-system-ca` does not help, and
# this is not a proxy: it reproduced on two different Macs with Node 22.23.2.
# curl uses the macOS keychain and is fine, so Node only signs the JWT (which
# needs no network) and curl carries every request.
#
# Credentials come from the environment so that no account identifier is
# committed. See docs/DEPLOY.md 2.5.
#
#   ASC_APP_ID      the app's numeric App Store Connect id
#   ASC_KEY_ID      API key id; the .p8 must be at
#                   ~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8
#   ASC_ISSUER_ID   the issuer id for that key
set -eu

VERSION="${1:-}"
NOTES_FILE="${2:-}"
if [ -z "$VERSION" ] || [ -z "$NOTES_FILE" ]; then
  echo "usage: $0 <buildNumber> <notesFile>" >&2
  exit 2
fi
[ -r "$NOTES_FILE" ] || { echo "cannot read notes file: $NOTES_FILE" >&2; exit 2; }

for v in ASC_APP_ID ASC_KEY_ID ASC_ISSUER_ID; do
  eval "val=\${$v:-}"
  [ -n "$val" ] || { echo "$v is not set - see the header of $0" >&2; exit 2; }
done

KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8"
[ -r "$KEY_PATH" ] || { echo "no API key at $KEY_PATH" >&2; exit 2; }

API=https://api.appstoreconnect.apple.com/v1
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

# --- JWT (ES256). Offline, so Node's broken TLS does not matter here. -------
JWT=$(ASC_KEY_ID="$ASC_KEY_ID" ASC_ISSUER_ID="$ASC_ISSUER_ID" KEY_PATH="$KEY_PATH" node -e '
const { createSign } = require("crypto");
const { readFileSync } = require("fs");
const key = readFileSync(process.env.KEY_PATH);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const now = Math.floor(Date.now() / 1000);
const h = b64({ alg: "ES256", kid: process.env.ASC_KEY_ID, typ: "JWT" });
const p = b64({ iss: process.env.ASC_ISSUER_ID, iat: now, exp: now + 600, aud: "appstoreconnect-v1" });
const s = createSign("sha256");
s.update(`${h}.${p}`);
process.stdout.write(`${h}.${p}.${s.sign({ key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`);
') || { echo "could not sign the JWT" >&2; exit 2; }

api() { # api <method> <path> [datafile]
  if [ -n "${3:-}" ]; then
    curl -sS -X "$1" -H "Authorization: Bearer $JWT" -H "Content-Type: application/json" \
      --data @"$3" -w '\n%{http_code}' "$API$2"
  else
    curl -sS -X "$1" -H "Authorization: Bearer $JWT" -w '\n%{http_code}' "$API$2"
  fi
}

# --- find the build --------------------------------------------------------
api GET "/builds?filter%5Bapp%5D=$ASC_APP_ID&filter%5Bversion%5D=$VERSION&limit=5" > "$TMP/builds" \
  || { echo "request failed" >&2; exit 2; }
sed '$d' "$TMP/builds" > "$TMP/builds.json"

eval "$(python3 -I - "$TMP/builds.json" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print("BID=''; STATE=UNREADABLE"); raise SystemExit
b = (d.get("data") or [None])[0]
if not b:
    print("BID=''; STATE=ABSENT")
else:
    a = b["attributes"]
    print(f"BID='{b['id']}'; STATE='{a['processingState']}'; UPLOADED='{a.get('uploadedDate','?')}'")
PY
)"

[ "$STATE" = UNREADABLE ] && { echo "could not parse the API response" >&2; exit 2; }
[ -z "$BID" ] && { echo "build $VERSION is not on App Store Connect yet"; exit 3; }
echo "build $VERSION: id=$BID state=$STATE uploaded=${UPLOADED:-?}"
[ "$STATE" != VALID ] && { echo "still processing - retry later"; exit 4; }

# --- is there already an en-US localization? -------------------------------
api GET "/builds/$BID/betaBuildLocalizations" > "$TMP/locs" || { echo "request failed" >&2; exit 2; }
sed '$d' "$TMP/locs" > "$TMP/locs.json"
LOCID=$(python3 -I - "$TMP/locs.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
m = [l for l in (d.get("data") or []) if l["attributes"].get("locale") == "en-US"]
print(m[0]["id"] if m else "")
PY
)

# --- write the notes -------------------------------------------------------
# Built by python so the text is JSON-escaped properly; a stray quote or
# newline in the notes would otherwise corrupt the request.
python3 -I - "$NOTES_FILE" "$TMP/payload.json" "${LOCID:-}" "$BID" <<'PY'
import json, sys
notes_file, out, locid, bid = sys.argv[1:5]
n = open(notes_file, encoding="utf-8").read().strip()
if not 0 < len(n) <= 4000:
    sys.exit(f"notes must be 1-4000 characters (got {len(n)})")
if locid:
    body = {"data": {"type": "betaBuildLocalizations", "id": locid,
                     "attributes": {"whatsNew": n}}}
else:
    body = {"data": {"type": "betaBuildLocalizations",
                     "attributes": {"locale": "en-US", "whatsNew": n},
                     "relationships": {"build": {"data": {"type": "builds", "id": bid}}}}}
json.dump(body, open(out, "w"))
print(len(n))
PY
CHARS=$(python3 -I -c "import sys;print(len(open(sys.argv[1],encoding='utf-8').read().strip()))" "$NOTES_FILE")

if [ -n "$LOCID" ]; then
  api PATCH "/betaBuildLocalizations/$LOCID" "$TMP/payload.json" > "$TMP/resp"; ACTION=updated
else
  api POST "/betaBuildLocalizations" "$TMP/payload.json" > "$TMP/resp"; ACTION=created
fi

CODE=$(tail -n1 "$TMP/resp")
case "$CODE" in
  2*) echo "$ACTION en-US What to Test on build $VERSION ($CHARS chars)"; exit 0 ;;
  *)  echo "FAILED http=$CODE" >&2; sed '$d' "$TMP/resp" | head -c 600 >&2; echo >&2; exit 5 ;;
esac
