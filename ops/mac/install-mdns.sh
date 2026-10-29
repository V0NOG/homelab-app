#!/bin/sh
# Install (or remove with --uninstall) the LaunchAgent that keeps the
# friendly .local names published while you are logged in.
set -eu
LABEL=local.homelab.mdns-aliases
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SCRIPT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/mdns-aliases.sh"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if [ "${1:-}" = "--uninstall" ]; then rm -f "$PLIST"; echo "removed"; exit 0; fi

chmod +x "$SCRIPT"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$SCRIPT</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/homelab-mdns.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/homelab-mdns.log</string>
</dict></plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "installed $LABEL"
