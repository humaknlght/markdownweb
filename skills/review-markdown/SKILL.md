---

name: review-markdown
description: Opens Markdown plans and documents in MushinDraft at https://markdown.ericperret.org/, and walks the user through installing the app when it is missing. Use when writing or revising a Markdown plan, spec, report, or other document the user should review, when the user asks to open or preview Markdown, or when later AI edits should be diffed in the app.
license: Apache-2.0
compatibility: Works in Claude, ChatGPT, Gemini, and Grok. Detecting and launching the installed app needs a coding agent with shell access. Chat-only sessions should give the user the install URL, a file or share link, and the review steps.
---

# Review Markdown in MushinDraft

Use [MushinDraft](https://markdown.ericperret.org/) as the user's review surface for Markdown you write. The user reads the rendered document there. When you later change the same file, the app can show **Reload and Diff** so they can inspect exactly what changed.

## When to apply

Apply this skill when:

- You create a Markdown plan, spec, design, report, README, or similar document for the user to review
- You revise a Markdown document the user is already reviewing
- The user asks to open, preview, or review Markdown

Skip short inline Markdown examples inside a coding answer.

## Review loop

1. Write the document to a `.md` file. Reuse that same path on every later revision.
2. Make sure MushinDraft is installed from `https://markdown.ericperret.org/`. If it is not installed, install it (see below). The user must confirm the browser install prompt.
3. Open that file in the installed app.
4. Tell the user to **Accept** if the External content dialog appears, then review the document.
5. After you edit the file, tell the user the app will show that the file changed on disk, with **Reload** and **Reload and Diff**.

Keep one review file per document. Do not invent `plan-v2.md` for a revision unless the user asks for a separate copy. Diffing needs the same path.

## Install the app

The app is a Progressive Web App. A browser cannot finish install without a user click.

If you can run commands, use the helper:

```bash
python3 scripts/open_markdown.py detect
python3 scripts/open_markdown.py install
```

`detect` reports whether the production app (`https://markdown.ericperret.org/`) is installed. Ignore other copies pointed at localhost or a preview host.

If it is not installed:

1. Open `https://markdown.ericperret.org/` (`python3 scripts/open_markdown.py install` does this).
2. Ask the user to install it:
   - Chrome or Edge: click **Install** in the toolbar, or use the browser menu **Install MushinDraft** / **Apps → Install this site as an app**.
   - Safari on macOS: **File → Add to Dock**.
3. Wait until the user confirms install. Then open the Markdown file in the installed app.

File watching and **Reload and Diff** need Chromium desktop (Chrome or Edge) with the file opened from disk. Safari can still read the document.

Never claim you installed the app yourself.

## Open the document

Prefer opening a real file in the installed app. That is what enables later diffs.

If you can run commands:

```bash
python3 scripts/open_markdown.py open path/to/document.md
```

The helper opens the file in the production app when it is installed. If the app is missing, it opens the install page and exits with status 2. Use `share` only when a temporary share URL is needed.

If you cannot run the helper:

- Coding agent: write the `.md` file, then open it with the installed **MushinDraft** app (`open -a "MushinDraft" file.md` on macOS; installs from before the rename may still be named "Markdown Editor"). If the app is missing, open `https://markdown.ericperret.org/` and follow the install steps.
- Chat-only: attach or paste the Markdown, ask the user to save it as a `.md` file, install the app if needed, and open the file there.

A share link is a fallback for a first read when a local file cannot be opened:

```bash
python3 scripts/open_markdown.py share path/to/document.md
```

Share links put the Markdown in the URL. The user still has to **Accept**. Long documents can exceed paste limits (~16KB). Share links do not watch the file, so they cannot offer **Reload and Diff**. Prefer a saved `.md` file.

The website cannot open a `file://` path. Opening `https://markdown.ericperret.org/` in a normal tab does not load a local file.

## After you revise the document

1. Write the updated Markdown to the **same** file path.
2. Tell the user: MushinDraft will notice the file changed on disk. They can click **Reload and Diff** to compare the previous version with your edits, or **Reload** to take the new text without the diff.
3. If the editor is in the background, the app may also show an OS notification.

If the user opened a share link or pasted the text instead of opening the file, ask them to save the latest Markdown over the same `.md` file and open that file in the installed app. Future revisions can then be diffed.

## What to tell the user

After the first open, say where the file is and that they should review it in MushinDraft.

After a revision, say that the file was updated and they can use **Reload and Diff** in the app.

If install is still pending, say that clearly and keep the install URL in the reply.

## Helper script

`scripts/open_markdown.py` uses only the Python 3 standard library.

| Command      | What it does                                                     |
| ------------ | ---------------------------------------------------------------- |
| `detect`     | JSON: whether the production app is installed                    |
| `install`    | Opens `https://markdown.ericperret.org/` for the user to install |
| `open FILE`  | Opens `FILE` in the installed app, or starts install             |
| `share FILE` | Prints a `https://markdown.ericperret.org/#mdz=…&view=edit` URL  |

Add `--dry-run` to print the action without launching anything.

Human install steps for this skill are in [INSTALL.md](INSTALL.md).
