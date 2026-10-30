#!/usr/bin/env bash
# One-time: create Homeport's Android signing key and hand it to GitHub so
# every APK the workflow builds is signed the same way (Android only installs
# an update over an app signed with the same key).
#
#   ./mobile/make-signing-key.sh
#
# Needs Java's keytool or Docker, and the GitHub CLI (gh) signed in to the
# repository. The key stays in ~/homeport-signing; keep a backup somewhere
# safe (a password manager), never in the repository or a notes vault.
set -euo pipefail

REPO_SLUG="${REPO_SLUG:-V0NOG/homelab-app}"
DIR="$HOME/homeport-signing"
KEYSTORE="$DIR/homeport-release.jks"
ALIAS="homeport"

mkdir -p "$DIR"
chmod 700 "$DIR"
if [ -f "$KEYSTORE" ]; then
  echo "A key already exists at $KEYSTORE. Delete it first only if you mean to replace it:"
  echo "phones with the old APK will then have to uninstall before updating."
  exit 1
fi

PASS="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)"
DNAME="CN=Homeport, O=PiMedia"

# macOS ships a /usr/bin/keytool stub that fails without a Java runtime, so
# check keytool actually runs before choosing it over Docker.
if command -v keytool >/dev/null 2>&1 && keytool -help >/dev/null 2>&1; then
  keytool -genkeypair -v -keystore "$KEYSTORE" -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" -dname "$DNAME" >/dev/null
elif command -v docker >/dev/null 2>&1; then
  docker run --rm -v "$DIR:/out" eclipse-temurin:21-jdk keytool -genkeypair -keystore /out/homeport-release.jks \
    -alias "$ALIAS" -keyalg RSA -keysize 4096 -validity 10000 -storepass "$PASS" -keypass "$PASS" -dname "$DNAME" >/dev/null
else
  echo "Needs Java (keytool) or Docker." >&2
  exit 1
fi
chmod 600 "$KEYSTORE"
printf '%s\n' "$PASS" > "$DIR/password.txt"
chmod 600 "$DIR/password.txt"
echo "✓ Signing key created in $DIR"

if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  base64 < "$KEYSTORE" | tr -d '\n' | gh secret set HOMEPORT_KEYSTORE_BASE64 -R "$REPO_SLUG"
  printf '%s' "$PASS" | gh secret set HOMEPORT_KEYSTORE_PASSWORD -R "$REPO_SLUG"
  printf '%s' "$ALIAS" | gh secret set HOMEPORT_KEY_ALIAS -R "$REPO_SLUG"
  printf '%s' "$PASS" | gh secret set HOMEPORT_KEY_PASSWORD -R "$REPO_SLUG"
  echo "✓ Saved as GitHub secrets on $REPO_SLUG. The next build signs with this key."
else
  echo
  echo "GitHub CLI isn't signed in, so add these four secrets by hand at"
  echo "https://github.com/$REPO_SLUG/settings/secrets/actions :"
  echo "  HOMEPORT_KEYSTORE_BASE64   the output of: base64 < \"$KEYSTORE\" | tr -d '\\n'"
  echo "  HOMEPORT_KEYSTORE_PASSWORD the contents of $DIR/password.txt"
  echo "  HOMEPORT_KEY_ALIAS         $ALIAS"
  echo "  HOMEPORT_KEY_PASSWORD      the contents of $DIR/password.txt"
fi
echo
echo "Back up $DIR (both files) somewhere safe. Without it you can't ship updates to the same app."
