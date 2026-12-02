#!/bin/sh
# Set the TestFlight "Beta App Review Information" demo account on an app.
#
#   scripts/testflight-review-details.sh <demoUser> <demoPassword> [notesFile]
#
# Apple rejects a beta under Guideline 2.1(a) when the reviewer cannot reach
# the app's features. For Allclear that means handing over the demo account:
# the reviewer signs in with these credentials and an EMPTY server field. A
# demo video or a "tap the sample data button" note is explicitly not accepted.
#
# Exit codes: 0 set · 2 bad usage or request failed · 5 the API rejected the write.
#
# Only demoAccountName / demoAccountPassword / demoAccountRequired (and notes,
# when a file is given) are sent, so the review contact fields already on the
# app are left exactly as they are.
#
# WHY curl AND NOT node: Node cannot verify api.appstoreconnect.apple.com - it
# is handed the genuine Apple chain but X509Certificate.checkIssued() returns
# false, so you get UNABLE_TO_GET_ISSUER_CERT_LOCALLY. Reproduced on two Macs
# with Node 22. See the header of scripts/testflight-notes.sh. Node only signs
# the JWT, which needs no network; curl carries every request.
#
# Credentials come from the environment so no account identifier is committed:
#
#   ASC_APP_ID      the app's numeric App Store Connect id
#   ASC_KEY_ID      API key id; the .p8 must be at
#                   ~/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8
#   ASC_ISSUER_ID   the issuer id for that key
set -eu

DEMO_USER="${1:-}"
DEMO_PASS="${2:-}"
NOTES_FILE="${3:-}"
if [ -z "$DEMO_USER" ] || [ -z "$DEMO_PASS" ]; then
  echo "usage: $0 <demoUser> <demoPassword> [notesFile]" >&2
  exit 2
fi
[ -z "$NOTES_FILE" ] || [ -r "$NOTES_FILE" ] || {
  echo "cannot read notes file: $NOTES_FILE" >&2; exit 2; }

for v in ASC_APP_ID ASC_KEY_ID ASC_ISSUER_ID; do
  eval "val=\${$v:-}"
  [ -n "$val" ] || { echo "$v is not set - see the header of $0" >&2; exit 2; }
done

KEY_PATH="$HOME/.appstoreconnect/private_keys/AuthKey_$ASC_KEY_ID.p8"
[ -r "$KEY_PATH" ] || { echo "no API key at $KEY_PATH" >&2; exit 2; }

API=https://api.appstoreconnect.apple.com/v1
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM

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

# --- find the app's betaAppReviewDetail -------------------------------------
api GET "/apps/$ASC_APP_ID/betaAppReviewDetail" > "$TMP/detail" \
  || { echo "request failed" >&2; exit 2; }
sed '$d' "$TMP/detail" > "$TMP/detail.json"

DID=$(python3 -I - "$TMP/detail.json" <<'PY'
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    print(""); raise SystemExit
print((d.get("data") or {}).get("id") or "")
PY
)
[ -n "$DID" ] || { echo "could not read betaAppReviewDetail for app $ASC_APP_ID" >&2; exit 2; }
echo "betaAppReviewDetail id=$DID"

# --- build the patch --------------------------------------------------------
# python so the values are JSON-escaped properly.
NOTES_ARG="${NOTES_FILE:-}"
python3 -I - "$TMP/payload.json" "$DID" "$DEMO_USER" "$DEMO_PASS" "$NOTES_ARG" <<'PY'
import json, sys
out, did, user, password, notes_file = sys.argv[1:6]
attrs = {
    "demoAccountName": user,
    "demoAccountPassword": password,
    "demoAccountRequired": True,
}
if notes_file:
    n = open(notes_file, encoding="utf-8").read().strip()
    if not 0 < len(n) <= 4000:
        sys.exit(f"notes must be 1-4000 characters (got {len(n)})")
    attrs["notes"] = n
body = {"data": {"type": "betaAppReviewDetails", "id": did, "attributes": attrs}}
json.dump(body, open(out, "w"))
PY

api PATCH "/betaAppReviewDetails/$DID" "$TMP/payload.json" > "$TMP/resp"
CODE=$(tail -n1 "$TMP/resp")
case "$CODE" in
  2*) echo "set demo account \"$DEMO_USER\" (sign-in required) on app $ASC_APP_ID"; exit 0 ;;
  *)  echo "FAILED http=$CODE" >&2; sed '$d' "$TMP/resp" | head -c 600 >&2; echo >&2; exit 5 ;;
esac
