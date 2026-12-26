#!/usr/bin/env python3
"""Detect, install, open, or share Markdown with the production MushinDraft PWA."""

from __future__ import annotations

import argparse
import base64
import configparser
import json
import os
import plistlib
import re
import shlex
import stat
import subprocess
import sys
import zlib
from pathlib import Path
from urllib.parse import urlparse

APP_NAME = "MushinDraft"
# Copies installed before the rename keep the old name until the browser updates them.
APP_NAMES = (APP_NAME, "Markdown Editor")
APP_HOST = "markdown.ericperret.org"
APP_ORIGIN = f"https://{APP_HOST}"
APP_URL = f"{APP_ORIGIN}/"
SHARE_WARN_CHARS = 16_384
SKIP_APP_NAMES = {"Markdown Editor 1.app", "Markdown Preview.app"}
ALLOWED_SUFFIXES = {
    ".md",
    ".markdown",
    ".mdown",
    ".mkdn",
    ".mkdown",
    ".mdwn",
    ".mkd",
    ".txt",
    ".html",
    ".htm",
    ".json",
}
MAX_DOC_BYTES = 8 * 1024 * 1024
MAX_META_BYTES = 256 * 1024
MAX_DB_BYTES = 8 * 1024 * 1024
SECRET_DIR_NAMES = {".ssh", ".gnupg", ".aws", ".kube"}
APP_ID_RE = re.compile(r"^[a-p]{32}$")
_HTTPS_URL = re.compile(rb"https://[^\s\"'<>\\]+", re.IGNORECASE)
BROWSER_NAMES = {
    "google-chrome",
    "google-chrome-stable",
    "chrome",
    "chromium",
    "chromium-browser",
    "microsoft-edge",
    "microsoft-edge-stable",
    "msedge",
    "brave-browser",
    "brave",
    "firefox",
}
FLATPAK_IDS = {
    "com.google.Chrome",
    "org.chromium.Chromium",
    "com.microsoft.Edge",
    "com.brave.Browser",
}
LOADER_ENV_KEYS = {
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "LD_AUDIT",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
    "DYLD_FRAMEWORK_PATH",
    "DYLD_FORCE_FLAT_NAMESPACE",
}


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


def current_uid() -> int | None:
    getuid = getattr(os, "getuid", None)
    return getuid() if callable(getuid) else None


def trusted_fs_entry(path: Path) -> bool:
    try:
        if path.is_symlink():
            return False
        st = path.stat()
    except OSError:
        return False
    uid = current_uid()
    if uid is not None and st.st_uid not in (uid, 0):
        return False
    if sys.platform != "win32" and st.st_mode & stat.S_IWOTH:
        return False
    return True


def is_secret_path(path: Path) -> bool:
    return any(part in SECRET_DIR_NAMES for part in path.parts)


def read_capped_bytes(path: Path, max_bytes: int) -> bytes | None:
    try:
        size = path.stat().st_size
        if size > max_bytes:
            return None
        with path.open("rb") as handle:
            data = handle.read(max_bytes + 1)
    except OSError:
        return None
    if len(data) > max_bytes:
        return None
    return data


def resolve_input_file(raw: str) -> tuple[Path | None, str | None]:
    path = Path(raw).expanduser().resolve()
    if is_secret_path(path):
        return None, f"Refusing secret path: {path}"
    if path.suffix.lower() not in ALLOWED_SUFFIXES:
        return None, f"Refusing unsupported file type: {path.suffix or path.name}"
    try:
        st = path.stat()
    except OSError:
        return None, f"File not found: {path}"
    if not stat.S_ISREG(st.st_mode):
        return None, f"Not a regular file: {path}"
    if st.st_size > MAX_DOC_BYTES:
        return None, f"File exceeds {MAX_DOC_BYTES} bytes: {path}"
    return path, None


def read_text(path: Path) -> str:
    data = read_capped_bytes(path, MAX_DOC_BYTES)
    if data is None:
        raise OSError(f"Unable to read {path}")
    return data.decode("utf-8")


def is_production_url(url: str | None) -> bool:
    if not url:
        return False
    try:
        parsed = urlparse(url.strip())
        port = parsed.port
    except ValueError:
        return False
    if parsed.scheme.lower() != "https":
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    if port not in (None, 443):
        return False
    return parsed.hostname == APP_HOST


def chromium_profile_roots() -> list[Path]:
    home = Path.home()
    if sys.platform == "darwin":
        bases = [
            home / "Library" / "Application Support" / "Google" / "Chrome",
            home / "Library" / "Application Support" / "Microsoft Edge",
            home / "Library" / "Application Support" / "BraveSoftware" / "Brave-Browser",
            home / "Library" / "Application Support" / "Chromium",
        ]
    elif sys.platform == "win32":
        local = home / "AppData" / "Local"
        bases = [
            local / "Google" / "Chrome" / "User Data",
            local / "Microsoft" / "Edge" / "User Data",
            local / "BraveSoftware" / "Brave-Browser" / "User Data",
            local / "Chromium" / "User Data",
        ]
    else:
        bases = [
            home / ".config" / "google-chrome",
            home / ".config" / "microsoft-edge",
            home / ".config" / "BraveSoftware" / "Brave-Browser",
            home / ".config" / "chromium",
        ]
    profiles: list[Path] = []
    for base in bases:
        if not base.is_dir() or base.is_symlink():
            continue
        try:
            children = list(base.iterdir())
        except OSError:
            continue
        for child in children:
            if not child.is_dir() or child.is_symlink():
                continue
            if (child / "Preferences").is_file() or (child / "Web Applications").is_dir():
                profiles.append(child)
    return profiles


def _nearby_production_url(data: bytes, app_id: str) -> bool:
    needle = app_id.encode("ascii")
    start = 0
    while True:
        idx = data.find(needle, start)
        if idx < 0:
            return False
        window = data[max(0, idx - 512) : idx + len(needle) + 512]
        for match in _HTTPS_URL.finditer(window):
            candidate = match.group(0).decode("ascii", "ignore").rstrip(").,;]}")
            if is_production_url(candidate):
                return True
        start = idx + len(needle)


def chromium_app_id_is_production(app_id: str, profile_hint: str | None = None) -> bool:
    if not APP_ID_RE.fullmatch(app_id):
        return False
    profiles = chromium_profile_roots()
    if profile_hint:
        hinted = [path for path in profiles if path.name == profile_hint]
        if hinted:
            profiles = hinted + [path for path in profiles if path.name != profile_hint]
    db_dirs = ("Sync Data/LevelDB", "shared_proto_db")
    for profile in profiles:
        manifest = profile / "Web Applications" / "Manifest Resources" / app_id
        if not manifest.is_dir():
            continue
        for rel in db_dirs:
            root = profile / rel
            if not root.is_dir():
                continue
            try:
                files = list(root.iterdir())
            except OSError:
                continue
            for db_file in files:
                if not db_file.is_file() or db_file.is_symlink():
                    continue
                if db_file.suffix not in {".ldb", ".log"}:
                    continue
                data = read_capped_bytes(db_file, MAX_DB_BYTES)
                if data and _nearby_production_url(data, app_id):
                    return True
    return False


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
        if app.name in SKIP_APP_NAMES or not app.is_dir() or not trusted_fs_entry(app):
            return
        resolved = app.resolve()
        if resolved in seen:
            return
        seen.add(resolved)
        found.append(app)

    for root in browser_roots:
        if not root.is_dir() or root.is_symlink():
            continue
        for app in sorted(root.glob("*.app")):
            add(app)
    for root in named_roots:
        for name in APP_NAMES:
            add(root / f"{name}.app")
    return found


def macos_plist_data(app: Path) -> dict | None:
    info = app / "Contents" / "Info.plist"
    if not info.is_file() or info.is_symlink():
        return None
    data = read_capped_bytes(info, MAX_META_BYTES)
    if data is None:
        return None
    try:
        parsed = plistlib.loads(data)
    except Exception:
        # Some macOS bundles ship binary or otherwise unreadable plists.
        return None
    return parsed if isinstance(parsed, dict) else None


def macos_plist_url(app: Path) -> str | None:
    data = macos_plist_data(app)
    if not data:
        return None
    url = data.get("CrAppModeShortcutURL")
    if isinstance(url, str):
        return url
    bundle_id = data.get("CFBundleIdentifier")
    manifest = data.get("Manifest")
    if (
        isinstance(bundle_id, str)
        and bundle_id.startswith("com.apple.Safari.WebApp.")
        and isinstance(manifest, dict)
    ):
        start = manifest.get("start_url")
        return start if isinstance(start, str) else None
    return None


def macos_app_is_production(app: Path) -> bool:
    if not trusted_fs_entry(app):
        return False
    return is_production_url(macos_plist_url(app))


def macos_production_apps() -> list[Path]:
    matches = [app for app in macos_app_candidates() if macos_app_is_production(app)]
    matches.sort(key=lambda path: path.name)
    return matches


def windows_shortcut_candidates() -> list[Path]:
    home = Path.home()
    roots = [
        home / "AppData" / "Roaming" / "Microsoft" / "Windows" / "Start Menu" / "Programs",
        home
        / "AppData"
        / "Roaming"
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs"
        / "Chrome Apps",
        home
        / "AppData"
        / "Roaming"
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs"
        / "Edge Apps",
        home / "Desktop",
        Path(r"C:\Users\Public") / "Desktop",
    ]
    found: list[Path] = []
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        for name in APP_NAMES:
            found.extend(root.rglob(f"{name}.lnk"))
            found.extend(root.rglob(f"{name}.url"))
    return found


def parse_url_shortcut(path: Path) -> str | None:
    data = read_capped_bytes(path, MAX_META_BYTES)
    if data is None:
        return None
    text = data.decode("utf-8", "replace")
    for line in text.splitlines():
        if line.lower().startswith("url="):
            return line.split("=", 1)[1].strip()
    return None


def _lnk_read_string(data: bytes, offset: int, unicode: bool) -> tuple[str, int]:
    if offset + 2 > len(data):
        raise ValueError("truncated lnk string")
    count = int.from_bytes(data[offset : offset + 2], "little")
    offset += 2
    size = count * (2 if unicode else 1)
    raw = data[offset : offset + size]
    if len(raw) != size:
        raise ValueError("truncated lnk string body")
    text = raw.decode("utf-16le" if unicode else "latin-1", "replace")
    return text, offset + size


def parse_lnk(path: Path) -> tuple[str | None, str | None]:
    data = read_capped_bytes(path, MAX_META_BYTES)
    if data is None or len(data) < 0x4C or data[:4] != b"\x4c\x00\x00\x00":
        return None, None
    flags = int.from_bytes(data[0x14:0x18], "little")
    offset = 0x4C
    try:
        if flags & 0x1:
            if offset + 2 > len(data):
                return None, None
            id_size = int.from_bytes(data[offset : offset + 2], "little")
            offset += 2 + id_size
        target = None
        if flags & 0x2:
            if offset + 0x1C > len(data):
                return None, None
            info_size = int.from_bytes(data[offset : offset + 4], "little")
            header_size = int.from_bytes(data[offset + 4 : offset + 8], "little")
            info = data[offset : offset + info_size]
            local_off = int.from_bytes(info[16:20], "little")
            if local_off and local_off < len(info):
                end = info.find(b"\x00", local_off)
                target = info[local_off:end].decode("latin-1", "replace")
            if header_size >= 0x24 and len(info) >= 0x20:
                uni_off = int.from_bytes(info[28:32], "little")
                if uni_off and uni_off < len(info):
                    raw = info[uni_off:]
                    target = raw.decode("utf-16le", "replace").split("\x00", 1)[0]
            offset += info_size
        unicode = bool(flags & 0x80)
        for bit in (0x4, 0x8, 0x10):
            if flags & bit:
                _, offset = _lnk_read_string(data, offset, unicode)
        arguments = None
        if flags & 0x20:
            arguments, offset = _lnk_read_string(data, offset, unicode)
        return target, arguments
    except (ValueError, IndexError):
        return None, None


def browser_name_allowed(command: str) -> bool:
    name = Path(command.strip('"')).name.lower()
    if name.endswith(".exe"):
        name = name[:-4]
    return name in BROWSER_NAMES


def parse_browser_launch(argv: list[str]) -> dict | None:
    if not argv:
        return None
    tokens = [token.strip('"') for token in argv]
    idx = 0
    if Path(tokens[0]).name.lower() in {"flatpak", "flatpak.exe"}:
        if "run" not in tokens:
            return None
        if not any(app_id in tokens for app_id in FLATPAK_IDS):
            return None
        idx = 1
    elif not browser_name_allowed(tokens[0]):
        return None
    profile = None
    app_url = None
    app_id = None
    i = idx
    while i < len(tokens):
        token = tokens[i]
        if token.startswith("--profile-directory="):
            profile = token.split("=", 1)[1]
        elif token == "--profile-directory" and i + 1 < len(tokens):
            profile = tokens[i + 1]
            i += 1
        elif token.startswith("--app="):
            app_url = token.split("=", 1)[1]
        elif token == "--app" and i + 1 < len(tokens):
            app_url = tokens[i + 1]
            i += 1
        elif token.startswith("--app-id="):
            app_id = token.split("=", 1)[1]
        elif token == "--app-id" and i + 1 < len(tokens):
            app_id = tokens[i + 1]
            i += 1
        i += 1
    if app_url and is_production_url(app_url):
        return {"kind": "url", "url": app_url, "profile": profile, "target": tokens[0]}
    if app_id and chromium_app_id_is_production(app_id, profile):
        return {"kind": "app-id", "app_id": app_id, "profile": profile, "target": tokens[0]}
    return None


def windows_shortcut_launch(path: Path) -> dict | None:
    if not path.is_file() or not trusted_fs_entry(path):
        return None
    if path.suffix.lower() == ".url":
        url = parse_url_shortcut(path)
        if is_production_url(url):
            return {"kind": "url", "url": url, "shortcut": str(path)}
        return None
    if path.suffix.lower() != ".lnk":
        return None
    target, arguments = parse_lnk(path)
    if not target:
        return None
    argv = [target]
    if arguments:
        argv.extend(shlex.split(arguments, posix=False))
    parsed = parse_browser_launch(argv)
    if not parsed:
        return None
    parsed["shortcut"] = str(path)
    parsed["target"] = target
    parsed["arguments"] = arguments or ""
    return parsed


def windows_production_shortcuts() -> list[tuple[Path, dict]]:
    matches: list[tuple[Path, dict]] = []
    for shortcut in windows_shortcut_candidates():
        launch = windows_shortcut_launch(shortcut)
        if launch:
            matches.append((shortcut, launch))
    return matches


def linux_desktop_candidates() -> list[Path]:
    home = Path.home()
    roots = [
        home / ".local" / "share" / "applications",
        Path("/usr/share/applications"),
        Path("/usr/local/share/applications"),
    ]
    found: list[Path] = []
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        found.extend(root.glob("*.desktop"))
    return found


def parse_desktop_entry(path: Path) -> dict[str, str] | None:
    data = read_capped_bytes(path, MAX_META_BYTES)
    if data is None:
        return None
    parser = configparser.ConfigParser(interpolation=None)
    parser.optionxform = str
    try:
        parser.read_string(data.decode("utf-8", "replace"))
    except configparser.Error:
        return None
    if not parser.has_section("Desktop Entry"):
        return None
    return {key: value for key, value in parser.items("Desktop Entry")}


def linux_desktop_launch(path: Path) -> dict | None:
    if not path.is_file() or not trusted_fs_entry(path):
        return None
    entry = parse_desktop_entry(path)
    if not entry:
        return None
    if entry.get("Type") != "Application":
        return None
    if entry.get("Name", "").strip() not in APP_NAMES:
        return None
    exec_line = entry.get("Exec")
    if not exec_line:
        return None
    try:
        argv = shlex.split(exec_line)
    except ValueError:
        return None
    parsed = parse_browser_launch(argv)
    if not parsed:
        return None
    if parsed["kind"] == "app-id":
        app_id = parsed["app_id"]
        wm = entry.get("StartupWMClass", "")
        icon = entry.get("Icon", "")
        if app_id not in wm and app_id not in icon:
            return None
    parsed["desktop"] = str(path)
    return parsed


def linux_desktop_is_production(path: Path) -> bool:
    return linux_desktop_launch(path) is not None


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
        shortcuts = windows_production_shortcuts()
        if shortcuts:
            shortcut, launch = shortcuts[0]
            return {
                "installed": True,
                "platform": platform,
                "app": str(shortcut),
                "url": launch.get("url") or APP_URL,
                "launch": launch,
            }
    else:
        for desktop in linux_desktop_candidates():
            launch = linux_desktop_launch(desktop)
            if launch:
                return {
                    "installed": True,
                    "platform": platform,
                    "app": str(desktop),
                    "url": launch.get("url") or APP_URL,
                    "launch": launch,
                }
    return {
        "installed": False,
        "platform": platform,
        "app": None,
        "url": APP_URL,
        "install_url": APP_URL,
    }


def launch_env() -> dict[str, str]:
    env = {key: value for key, value in os.environ.items() if key not in LOADER_ENV_KEYS}
    for key in list(env):
        if key.startswith("DYLD_"):
            env.pop(key, None)
    if sys.platform == "darwin":
        env["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
    elif sys.platform == "win32":
        system_root = os.environ.get("SystemRoot", r"C:\Windows")
        env["PATH"] = f"{system_root}\\System32;{system_root}"
    else:
        env["PATH"] = (
            "/usr/bin:/bin:/usr/sbin:/sbin:/opt/google/chrome:"
            "/opt/microsoft/msedge:/opt/brave.com/brave:/snap/bin"
        )
    return env


def launch(command: list[str], *, dry_run: bool) -> None:
    if dry_run:
        return
    subprocess.run(command, check=True, env=launch_env())


def open_url(url: str, *, dry_run: bool) -> list[str]:
    if not is_production_url(url) and url.rstrip("/") != APP_ORIGIN:
        raise ValueError("refusing to open a non-production URL")
    if sys.platform == "darwin":
        command = ["/usr/bin/open", url]
        launch(command, dry_run=dry_run)
        return command
    if sys.platform == "win32":
        command = ["os.startfile", url]
        if not dry_run:
            os.startfile(url)  # type: ignore[attr-defined]
        return command
    command = ["/usr/bin/xdg-open", url]
    launch(command, dry_run=dry_run)
    return command


def app_still_production(info: dict) -> bool:
    app = info.get("app")
    if not app:
        return False
    path = Path(app)
    if sys.platform == "darwin":
        return macos_app_is_production(path)
    if sys.platform == "win32":
        return windows_shortcut_launch(path) is not None
    return linux_desktop_is_production(path)


def open_in_app(info: dict, target: str, *, dry_run: bool) -> list[str]:
    if not app_still_production(info):
        raise ValueError("installed app failed re-check")
    app = str(info["app"])
    if sys.platform == "darwin":
        command = ["/usr/bin/open", "-a", app, target]
        launch(command, dry_run=dry_run)
        return command
    if sys.platform == "win32":
        launch_info = windows_shortcut_launch(Path(app))
        if not launch_info or not launch_info.get("target"):
            # .url shortcuts only prove the site; open the verified shortcut.
            command = ["os.startfile", app]
            if not dry_run:
                os.startfile(app)  # type: ignore[attr-defined]
            return command
        args = shlex.split(launch_info.get("arguments") or "", posix=False)
        command = [launch_info["target"], *args, target]
        launch(command, dry_run=dry_run)
        return command
    gtk = Path("/usr/bin/gtk-launch")
    if gtk.is_file():
        command = [str(gtk), Path(app).stem, target]
        launch(command, dry_run=dry_run)
        return command
    return open_url(APP_URL, dry_run=dry_run)


def cmd_detect(_args: argparse.Namespace) -> int:
    info = detect_install()
    info.pop("launch", None)
    return emit(info)


def cmd_install(args: argparse.Namespace) -> int:
    info = detect_install()
    info.pop("launch", None)
    command = open_url(APP_URL, dry_run=args.dry_run)
    payload = {
        **info,
        "action": "install",
        "opened": APP_URL,
        "command": command,
        "dry_run": args.dry_run,
        "user_must_confirm_install": not info["installed"],
        "instructions": (
            "MushinDraft is already installed."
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
    path, error = resolve_input_file(args.file)
    if error or path is None:
        return emit({"error": error or "File not found"}, exit_code=1)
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
    path, error = resolve_input_file(args.file)
    if error or path is None:
        return emit({"error": error or "File not found"}, exit_code=1)

    info = detect_install()
    launch_info = info.pop("launch", None)
    if info["installed"] and info["app"]:
        try:
            command = open_in_app({**info, "launch": launch_info}, str(path), dry_run=args.dry_run)
        except ValueError as err:
            return emit({"error": str(err)}, exit_code=1)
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
            "user_must_confirm_install": True,
            "instructions": (
                "MushinDraft is not installed. The install page was opened. "
                "Ask the user to install the app, then open this same file in it. "
                "Use the share command only if a temporary share URL is needed."
            ),
        },
        exit_code=2,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Open Markdown in the production MushinDraft PWA.",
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
    except (OSError, ValueError) as err:
        return emit({"error": str(err)}, exit_code=1)


if __name__ == "__main__":
    sys.exit(main())
