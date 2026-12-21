#!/usr/bin/env python3
"""Detect, install, open, or share Markdown with the production Markdown Editor PWA."""

from __future__ import annotations

import argparse
import base64
import json
import os
import plistlib
import subprocess
import sys
import zlib
from pathlib import Path

APP_NAME = "Markdown Editor"
APP_ORIGIN = "https://markdown.ericperret.org"
APP_URL = f"{APP_ORIGIN}/"
SHARE_WARN_CHARS = 16_384
SKIP_APP_NAMES = {"Markdown Editor 1.app", "Markdown Preview.app"}


def raw_deflate(data: bytes) -> bytes:
    compressor = zlib.compressobj(level=9, wbits=-15)
    return compressor.compress(data) + compressor.flush()


def mdz_encode(text: str) -> str:
    encoded = base64.urlsafe_b64encode(raw_deflate(text.encode("utf-8"))).decode("ascii")
    return encoded.rstrip("=")


def share_url(text: str) -> str:
    return f"{APP_ORIGIN}/#mdz={mdz_encode(text)}&view=edit"


def emit(payload: dict, *, exit_code: int = 0) -> int:
    json.dump(payload, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return exit_code


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def is_production_url(url: str | None) -> bool:
    if not url:
        return False
    return url.startswith(APP_ORIGIN + "/") or url.rstrip("/") == APP_ORIGIN


def macos_app_candidates() -> list[Path]:
    home = Path.home()
    browser_roots = [
        home / "Applications" / "Chrome Apps.localized",
        home / "Applications" / "Edge Apps.localized",
        home / "Applications" / "Brave Browser Apps.localized",
        home / "Applications" / "Chromium Apps.localized",
    ]
    named_roots = [
        home / "Applications",
        Path("/Applications"),
    ]
    found: list[Path] = []
    seen: set[Path] = set()

    def add(app: Path) -> None:
        if app.name in SKIP_APP_NAMES or not app.is_dir():
            return
        resolved = app.resolve()
        if resolved in seen:
            return
        seen.add(resolved)
        found.append(app)

    for root in browser_roots:
        if not root.is_dir():
            continue
        for app in sorted(root.glob("*.app")):
            add(app)
    for root in named_roots:
        add(root / f"{APP_NAME}.app")
    return found


def macos_plist_url(app: Path) -> str | None:
    info = app / "Contents" / "Info.plist"
    if not info.is_file():
        return None
    try:
        with info.open("rb") as handle:
            data = plistlib.load(handle)
    except Exception:
        # Some macOS bundles ship binary or otherwise unreadable plists.
        return None
    url = data.get("CrAppModeShortcutURL")
    return url if isinstance(url, str) else None


def macos_production_apps() -> list[Path]:
    matches: list[Path] = []
    for app in macos_app_candidates():
        url = macos_plist_url(app)
        if is_production_url(url):
            matches.append(app)
            continue
        if app.name == f"{APP_NAME}.app" and url is None:
            # User-installed shortcut without Chrome keys; keep as a last resort
            # only when the bundle name matches exactly.
            matches.append(app)
    # Prefer Chrome/Edge app shims that advertise the production URL.
    matches.sort(key=lambda path: (macos_plist_url(path) is None, path.name))
    return matches


def windows_shortcut_candidates() -> list[Path]:
    home = Path.home()
    roots = [
        home / "AppData" / "Roaming" / "Microsoft" / "Windows" / "Start Menu" / "Programs",
        home / "AppData" / "Roaming" / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Chrome Apps",
        home / "AppData" / "Roaming" / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Edge Apps",
        home / "Desktop",
        Path(os.environ.get("PUBLIC", r"C:\Users\Public")) / "Desktop",
    ]
    found: list[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        found.extend(root.rglob(f"{APP_NAME}.lnk"))
        found.extend(root.rglob(f"{APP_NAME}.url"))
    return found


def linux_desktop_candidates() -> list[Path]:
    home = Path.home()
    roots = [
        home / ".local" / "share" / "applications",
        Path("/usr/share/applications"),
        Path("/usr/local/share/applications"),
    ]
    found: list[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        found.extend(root.glob("*.desktop"))
    return found


def linux_desktop_is_production(path: Path) -> bool:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    if APP_ORIGIN not in text:
        return False
    lowered = text.lower()
    return "markdown editor" in lowered or "markdown.ericperret.org" in lowered


def detect_install() -> dict:
    platform = sys.platform
    if platform == "darwin":
        apps = macos_production_apps()
        if apps:
            app = apps[0]
            return {
                "installed": True,
                "platform": platform,
                "app": str(app),
                "url": macos_plist_url(app) or APP_URL,
            }
    elif platform == "win32":
        shortcuts = windows_shortcut_candidates()
        if shortcuts:
            return {
                "installed": True,
                "platform": platform,
                "app": str(shortcuts[0]),
                "url": APP_URL,
            }
    else:
        for desktop in linux_desktop_candidates():
            if linux_desktop_is_production(desktop):
                return {
                    "installed": True,
                    "platform": platform,
                    "app": str(desktop),
                    "url": APP_URL,
                }
    return {
        "installed": False,
        "platform": platform,
        "app": None,
        "url": APP_URL,
        "install_url": APP_URL,
    }


def launch(command: list[str], *, dry_run: bool) -> None:
    if dry_run:
        return
    subprocess.run(command, check=True)


def open_url(url: str, *, dry_run: bool) -> list[str]:
    if sys.platform == "darwin":
        command = ["open", url]
    elif sys.platform == "win32":
        command = ["cmd", "/c", "start", "", url]
    else:
        command = ["xdg-open", url]
    launch(command, dry_run=dry_run)
    return command


def open_in_app(app: str, target: str, *, dry_run: bool) -> list[str]:
    if sys.platform == "darwin":
        command = ["open", "-a", app, target]
    elif sys.platform == "win32":
        command = ["cmd", "/c", "start", "", app, target]
    else:
        command = ["gtk-launch", Path(app).stem, target]
        if not Path("/usr/bin/gtk-launch").exists() and not dry_run:
            command = ["xdg-open", target]
    launch(command, dry_run=dry_run)
    return command


def cmd_detect(_args: argparse.Namespace) -> int:
    return emit(detect_install())


def cmd_install(args: argparse.Namespace) -> int:
    info = detect_install()
    command = open_url(APP_URL, dry_run=args.dry_run)
    payload = {
        **info,
        "action": "install",
        "opened": APP_URL,
        "command": command,
        "dry_run": args.dry_run,
        "user_must_confirm_install": not info["installed"],
        "instructions": (
            "Markdown Editor is already installed."
            if info["installed"]
            else (
                "Ask the user to install the app from the opened page: "
                "Chrome/Edge Install button, or Safari File → Add to Dock. "
                "Wait for the user to confirm."
            )
        ),
    }
    return emit(payload)


def cmd_share(args: argparse.Namespace) -> int:
    path = Path(args.file).expanduser().resolve()
    if not path.is_file():
        return emit({"error": f"File not found: {path}"}, exit_code=1)
    url = share_url(read_text(path))
    payload = {
        "action": "share",
        "file": str(path),
        "url": url,
        "url_chars": len(url),
        "too_long": len(url) > SHARE_WARN_CHARS,
        "note": (
            "Share links need Accept in the app and do not enable Reload and Diff. "
            "Prefer opening the .md file in the installed app."
        ),
    }
    if payload["too_long"]:
        payload["warning"] = (
            f"Share URL is {len(url)} characters; some apps truncate above "
            f"{SHARE_WARN_CHARS}."
        )
    if args.print_url_only:
        sys.stdout.write(url + "\n")
        return 0
    return emit(payload)


def cmd_open(args: argparse.Namespace) -> int:
    path = Path(args.file).expanduser().resolve()
    if not path.is_file():
        return emit({"error": f"File not found: {path}"}, exit_code=1)

    info = detect_install()
    text = read_text(path)
    fallback_share = share_url(text)
    if info["installed"] and info["app"]:
        command = open_in_app(info["app"], str(path), dry_run=args.dry_run)
        return emit(
            {
                **info,
                "action": "open",
                "file": str(path),
                "command": command,
                "dry_run": args.dry_run,
                "user_should_accept": True,
                "review_hint": (
                    "Ask the user to Accept external content if prompted, then review. "
                    "Later edits to this same file can be inspected with Reload and Diff."
                ),
            }
        )

    command = open_url(APP_URL, dry_run=args.dry_run)
    return emit(
        {
            **info,
            "action": "install-then-open",
            "file": str(path),
            "command": command,
            "dry_run": args.dry_run,
            "share_url": fallback_share,
            "share_url_chars": len(fallback_share),
            "user_must_confirm_install": True,
            "instructions": (
                "Markdown Editor is not installed. The install page was opened. "
                "Ask the user to install the app, then open this same file in it. "
                "A share URL is included only as a temporary first-read fallback."
            ),
        },
        exit_code=2,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Open Markdown in the production Markdown Editor PWA.",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the planned action without launching an app or browser.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    detect = sub.add_parser("detect", help="Report whether the production app is installed")
    detect.set_defaults(func=cmd_detect)

    install = sub.add_parser("install", help="Open the app URL so the user can install it")
    install.set_defaults(func=cmd_install)

    share = sub.add_parser("share", help="Print a share URL for a Markdown file")
    share.add_argument("file")
    share.add_argument(
        "--print-url-only",
        action="store_true",
        help="Print only the share URL.",
    )
    share.set_defaults(func=cmd_share)

    open_cmd = sub.add_parser("open", help="Open a Markdown file in the installed app")
    open_cmd.add_argument("file")
    open_cmd.set_defaults(func=cmd_open)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except subprocess.CalledProcessError as err:
        return emit(
            {"error": "Launch failed", "command": err.cmd, "returncode": err.returncode},
            exit_code=1,
        )


if __name__ == "__main__":
    sys.exit(main())
