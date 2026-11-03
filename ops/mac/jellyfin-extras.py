#!/usr/bin/env python3
"""Turn on scrub previews and automatic subtitles on a Jellyfin server.

Run it once per server (PiMedia's and pios's):

    python3 ops/mac/jellyfin-extras.py http://127.0.0.1:8097   # mac-jellyfin (PiMedia)
    python3 ops/mac/jellyfin-extras.py http://127.0.0.1:8096   # pios-jellyfin

It asks for a Jellyfin admin login (used for this run only, never saved) and an
opensubtitles.com account (free; stored in Jellyfin's own plugin settings), then:

1. every movie/TV library: trickplay thumbnails on (generated during scans and
   by the "Generate Trickplay Images" task), English subtitles downloaded when a
   title has none, and both kept in Jellyfin's metadata folder because the
   media folders are mounted read-only;
2. installs the "Open Subtitles" plugin if missing and saves the account in it
   (Jellyfin restarts once for the install);
3. starts the trickplay and "Download missing subtitles" tasks so the existing
   library is filled in. Big libraries take a while (trickplay is CPU heavy).

The players (PiMedia Watch, pios) also ask for subtitles on the spot when a
title still has none, using the same plugin.
"""
from __future__ import annotations

import getpass
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

LANGUAGES = ["eng"]
CLIENT = 'MediaBrowser Client="jellyfin-extras", Device="script", DeviceId="jellyfin-extras", Version="1.0"'


class Jellyfin:
    def __init__(self, base: str) -> None:
        self.base = base.rstrip("/")
        self.token = ""

    def call(self, method: str, path: str, body=None, *, timeout: float = 30):
        auth = CLIENT + (f', Token="{self.token}"' if self.token else "")
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Authorization": auth, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read()
        return json.loads(raw) if raw.strip() else None

    def login(self, user: str, password: str) -> None:
        reply = self.call("POST", "/Users/AuthenticateByName", {"Username": user, "Pw": password})
        if not reply or not reply.get("User", {}).get("Policy", {}).get("IsAdministrator"):
            sys.exit("That account is not a Jellyfin administrator.")
        self.token = reply["AccessToken"]

    def wait_until_up(self, seconds: int = 180) -> None:
        deadline = time.time() + seconds
        while time.time() < deadline:
            try:
                self.call("GET", "/System/Info", timeout=5)
                return
            except (urllib.error.URLError, OSError):
                time.sleep(3)
        sys.exit("Jellyfin did not come back after restarting.")


def libraries(jf: Jellyfin) -> None:
    for folder in jf.call("GET", "/Library/VirtualFolders") or []:
        if folder.get("CollectionType") not in {"movies", "tvshows", "mixed", None}:
            continue
        options = folder.get("LibraryOptions") or {}
        options.update({
            "EnableTrickplayImageExtraction": True,
            "ExtractTrickplayImagesDuringLibraryScan": True,
            "SaveTrickplayWithMedia": False,
            "SubtitleDownloadLanguages": LANGUAGES,
            "SaveSubtitlesWithMedia": False,
            "RequirePerfectSubtitleMatch": False,
            "SkipSubtitlesIfEmbeddedSubtitlesPresent": True,
            "SkipSubtitlesIfAudioTrackMatches": False,
        })
        fetchers = options.get("DisabledSubtitleFetchers") or []
        options["DisabledSubtitleFetchers"] = [f for f in fetchers if "subtitle" not in f.casefold()]
        jf.call("POST", "/Library/VirtualFolders/LibraryOptions", {"Id": folder["ItemId"], "LibraryOptions": options})
        print(f"  library '{folder.get('Name')}': trickplay + {', '.join(LANGUAGES)} subtitles on")


def plugin(jf: Jellyfin) -> dict | None:
    return next((p for p in jf.call("GET", "/Plugins") or [] if "subtitles" in str(p.get("Name", "")).casefold()
                 and "open" in str(p.get("Name", "")).casefold()), None)


def install_open_subtitles(jf: Jellyfin) -> dict:
    found = plugin(jf)
    if found:
        return found
    package = next((p for p in jf.call("GET", "/Packages") or [] if str(p.get("name", "")).casefold() == "open subtitles"), None)
    if not package:
        sys.exit("The Open Subtitles plugin is not in this server's plugin catalog (Dashboard > Plugins > Repositories).")
    name = urllib.parse.quote(package["name"])
    jf.call("POST", f"/Packages/Installed/{name}?assemblyGuid={package['guid']}")
    print("  installing Open Subtitles, restarting Jellyfin...")
    time.sleep(8)
    jf.call("POST", "/System/Restart")
    time.sleep(10)
    jf.wait_until_up()
    for _ in range(20):
        found = plugin(jf)
        if found:
            return found
        time.sleep(3)
    sys.exit("Open Subtitles was installed but did not load; restart Jellyfin and run this again.")


def configure_open_subtitles(jf: Jellyfin, found: dict) -> None:
    config = jf.call("GET", f"/Plugins/{found['Id']}/Configuration") or {}
    if config.get("Username") and input("  Open Subtitles already has an account. Replace it? [y/N] ").strip().lower() != "y":
        return
    print("  opensubtitles.com account (free at https://www.opensubtitles.com/en/users/sign_up):")
    config["Username"] = input("    username: ").strip()
    config["Password"] = getpass.getpass("    password: ")
    config["CredentialsInvalid"] = False
    jf.call("POST", f"/Plugins/{found['Id']}/Configuration", config)
    print("  Open Subtitles account saved in Jellyfin")


def run_tasks(jf: Jellyfin) -> None:
    for task in jf.call("GET", "/ScheduledTasks") or []:
        name = str(task.get("Name", "")).casefold()
        if "trickplay" in name or ("subtitle" in name and "download" in name):
            jf.call("POST", f"/ScheduledTasks/Running/{task['Id']}")
            print(f"  started task: {task.get('Name')}")


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    jf = Jellyfin(sys.argv[1])
    print(f"Jellyfin at {jf.base}")
    jf.login(input("Jellyfin admin username: ").strip(), getpass.getpass("Jellyfin admin password: "))
    libraries(jf)
    configure_open_subtitles(jf, install_open_subtitles(jf))
    run_tasks(jf)
    print("Done. Previews and subtitles fill in as the tasks run (Dashboard > Scheduled Tasks).")


if __name__ == "__main__":
    main()
