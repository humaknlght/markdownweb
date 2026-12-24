# Install the review-markdown skill

This skill tells Claude, Gemini, Grok, and ChatGPT to open Markdown in [Markdown Editor](https://markdown.ericperret.org/), install the app when it is missing, and send later edits back to the same file so you can **Reload and Diff**.

The skill folder is `skills/review-markdown/`. Zip that folder so the archive contains `review-markdown/SKILL.md`.

In Markdown Editor, open **More → Install AI skill** to copy the CLI command or download the zip from the app.

Verify the download before installing. Compare the zip SHA-256 shown in that dialog with a hash from this GitHub file, not only from the website. The current helper and skill hashes are:

- `scripts/open_markdown.py`: `ee662a9749a514308fa42c3ccd6a1e374f92e4da3c5783bf171b510b81288322`
- `SKILL.md`: `6c6cd59b13aad2b07777ac090b709189e4568b90a25bf230c9f4b33dead0aeda`

```bash
shasum -a 256 review-markdown.zip
# then, after unzipping:
shasum -a 256 review-markdown/scripts/open_markdown.py review-markdown/SKILL.md
npx skills add ./review-markdown.zip -g
```

## Claude

1. Turn on code execution / file creation in Settings.
2. Open **Customize → Skills** (or **Plugins → Skills**).
3. Upload the zip, then turn the skill on.

Claude Code: copy the folder to `~/.claude/skills/review-markdown/` or to `.claude/skills/review-markdown/` in a project.

## Gemini

1. Open **Customize → Skills → Create → Upload**.
2. Upload `SKILL.md`, the skill folder, or the zip.

Gemini CLI: copy the folder to `~/.gemini/skills/review-markdown/` or `.gemini/skills/review-markdown/`.

## Grok

1. Open **Skills → Import**.
2. Upload the zip or `SKILL.md`.

Grok Build: copy the folder to `~/.grok/skills/review-markdown/`.

## ChatGPT

- Eligible ChatGPT workspaces: **Plugins → Skills → Add → Upload**.
- ChatGPT desktop / Codex: copy the folder to `~/.agents/skills/review-markdown/` or `.agents/skills/review-markdown/`.
- Other ChatGPT plans: paste `SKILL.md` into a Project's instructions, or attach the file and tell the project to follow it.

## After the skill is installed

Ask the assistant for a plan or document in Markdown. It should write a `.md` file, open it in Markdown Editor, and on later edits leave the file in place so you can diff the changes in the app.
