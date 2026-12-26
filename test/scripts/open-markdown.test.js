import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const script = path.join(
  root,
  "skills/review-markdown/scripts/open_markdown.py",
);

function runPython(source, env = process.env) {
  return execFileSync("python3", ["-c", source], {
    encoding: "utf8",
    env,
  }).trim();
}

function loadHelper(body, env = process.env) {
  return runPython(
    `
import importlib.util
from pathlib import Path
spec = importlib.util.spec_from_file_location("open_markdown", ${JSON.stringify(script)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
${body}
`,
    env,
  );
}

function runHelper(args, env = process.env) {
  try {
    return execFileSync("python3", [script, ...args], {
      encoding: "utf8",
      env,
    });
  } catch (err) {
    // `open` exits 2 when the production app is missing and install starts.
    if (err.status === 2 && err.stdout) return err.stdout;
    throw err;
  }
}

describe("open_markdown.py production URL checks", () => {
  it("accepts the production origin after parsing the host", () => {
    const accepted = JSON.parse(
      loadHelper(`
import json
print(json.dumps([
  mod.is_production_url("https://markdown.ericperret.org"),
  mod.is_production_url("https://markdown.ericperret.org/"),
  mod.is_production_url("https://markdown.ericperret.org/docs"),
  mod.is_production_url("HTTPS://markdown.ericperret.org/"),
  mod.is_production_url("https://markdown.ericperret.org:443/"),
]))
`),
    );
    assert.deepEqual(accepted, [true, true, true, true, true]);
  });

  it("rejects lookalike hosts and host strings outside the hostname", () => {
    const rejected = JSON.parse(
      loadHelper(`
import json
print(json.dumps([
  mod.is_production_url("http://markdown.ericperret.org/"),
  mod.is_production_url("https://evil.example/markdown.ericperret.org"),
  mod.is_production_url("https://evil.example/?next=https://markdown.ericperret.org/"),
  mod.is_production_url("https://markdown.ericperret.org.evil.example/"),
  mod.is_production_url("https://evil-markdown.ericperret.org/"),
  mod.is_production_url("https://markdown.ericperret.org.attacker.test/"),
  mod.is_production_url("https://user@markdown.ericperret.org/"),
  mod.is_production_url("https://markdown.ericperret.org:8443/"),
  mod.is_production_url("https://localhost/"),
  mod.is_production_url(None),
]))
`),
    );
    assert.deepEqual(rejected, [
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("matches a Linux desktop file only when Exec launches the production host", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-markdown-"));
    try {
      const production = path.join(dir, "mushindraft.desktop");
      const legacyName = path.join(dir, "markdown-editor.desktop");
      const spoofed = path.join(dir, "spoofed.desktop");
      const lookalike = path.join(dir, "lookalike.desktop");
      const commentOnly = path.join(dir, "comment.desktop");
      const appIdOnly = path.join(dir, "appid.desktop");
      fs.writeFileSync(
        production,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=MushinDraft",
          "Exec=google-chrome --app=https://markdown.ericperret.org/",
          "",
        ].join("\n"),
      );
      // Installs from before the MushinDraft rename keep the old display name.
      fs.writeFileSync(
        legacyName,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=Markdown Editor",
          "Exec=google-chrome --app=https://markdown.ericperret.org/",
          "",
        ].join("\n"),
      );
      fs.writeFileSync(
        spoofed,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=MushinDraft",
          "Exec=xdg-open https://evil.example/?next=https://markdown.ericperret.org/",
          "",
        ].join("\n"),
      );
      fs.writeFileSync(
        lookalike,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=MushinDraft",
          "Exec=xdg-open https://markdown.ericperret.org.evil.example/",
          "",
        ].join("\n"),
      );
      fs.writeFileSync(
        commentOnly,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=MushinDraft",
          "Exec=/tmp/payload",
          "Comment=see https://markdown.ericperret.org/",
          "",
        ].join("\n"),
      );
      fs.writeFileSync(
        appIdOnly,
        [
          "[Desktop Entry]",
          "Type=Application",
          "Name=MushinDraft",
          "Exec=google-chrome --app-id=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "StartupWMClass=crx_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          "",
        ].join("\n"),
      );

      const matches = JSON.parse(
        loadHelper(`
import json
print(json.dumps([
  mod.linux_desktop_is_production(Path(${JSON.stringify(production)})),
  mod.linux_desktop_is_production(Path(${JSON.stringify(legacyName)})),
  mod.linux_desktop_is_production(Path(${JSON.stringify(spoofed)})),
  mod.linux_desktop_is_production(Path(${JSON.stringify(lookalike)})),
  mod.linux_desktop_is_production(Path(${JSON.stringify(commentOnly)})),
  mod.linux_desktop_is_production(Path(${JSON.stringify(appIdOnly)})),
]))
`),
      );
      assert.deepEqual(matches, [true, true, false, false, false, false]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts a Chrome or Safari bundle only when the plist proves the production host", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-markdown-app-"));
    try {
      const chrome = path.join(dir, "Chrome.app");
      const safari = path.join(dir, "Safari.app");
      const named = path.join(dir, "MushinDraft.app");
      for (const app of [chrome, safari, named]) {
        fs.mkdirSync(path.join(app, "Contents"), { recursive: true });
      }
      fs.writeFileSync(
        path.join(chrome, "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CrAppModeShortcutURL</key>
<string>https://markdown.ericperret.org/?source=pwa</string>
</dict></plist>`,
      );
      fs.writeFileSync(
        path.join(safari, "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key>
<string>com.apple.Safari.WebApp.AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE</string>
<key>Manifest</key>
<dict>
<key>start_url</key>
<string>https://markdown.ericperret.org/?source=pwa</string>
</dict>
</dict></plist>`,
      );
      fs.writeFileSync(
        path.join(named, "Contents", "Info.plist"),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key>
<string>MushinDraft</string>
</dict></plist>`,
      );

      const matches = JSON.parse(
        loadHelper(`
import json
print(json.dumps([
  mod.macos_app_is_production(Path(${JSON.stringify(chrome)})),
  mod.macos_app_is_production(Path(${JSON.stringify(safari)})),
  mod.macos_app_is_production(Path(${JSON.stringify(named)})),
]))
`),
      );
      assert.deepEqual(matches, [true, true, false]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses non-allowlisted files and omits share URLs from open", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-markdown-file-"));
    try {
      const markdown = path.join(dir, "note.md");
      const secret = path.join(dir, "id_rsa");
      fs.writeFileSync(markdown, "# note\n");
      fs.writeFileSync(secret, "nope\n");

      let shareError = "";
      try {
        runHelper(["share", secret]);
      } catch (err) {
        shareError = String(err.stdout || err.message);
      }
      assert.match(shareError, /unsupported file type/);

      const opened = JSON.parse(runHelper(["--dry-run", "open", markdown]));
      assert.equal(opened.share_url, undefined);
      assert.ok(Array.isArray(opened.command));
      assert.ok(
        opened.action === "open" || opened.action === "install-then-open",
      );
      if (process.platform === "darwin") {
        assert.equal(opened.command[0], "/usr/bin/open");
      } else if (process.platform !== "win32") {
        assert.match(opened.command[0], /^\/usr\/bin\//);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("documents the current helper and SKILL.md hashes", () => {
    const helperHash = createHash("sha256")
      .update(fs.readFileSync(script))
      .digest("hex");
    const skillHash = createHash("sha256")
      .update(
        fs.readFileSync(path.join(root, "skills/review-markdown/SKILL.md")),
      )
      .digest("hex");
    const install = fs.readFileSync(
      path.join(root, "skills/review-markdown/INSTALL.md"),
      "utf8",
    );
    const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
    assert.match(install, new RegExp(helperHash));
    assert.match(install, new RegExp(skillHash));
    assert.match(readme, new RegExp(helperHash));
    assert.match(readme, new RegExp(skillHash));
  });
});
