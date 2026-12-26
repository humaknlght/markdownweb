# Install the review-markdown skill

This skill tells Claude, Gemini, Grok, and ChatGPT to open Markdown in [MushinDraft](https://markdown.ericperret.org/), install the app when it is missing, and send later edits back to the same file so you can **Reload and Diff**.

The skill folder is `skills/review-markdown/`. Zip that folder so the archive contains `review-markdown/SKILL.md`.

In MushinDraft, open **More → Install AI skill** to copy the CLI command or download the zip from the app.

Verify the download before installing. Compare the zip SHA-256 shown in that dialog with a hash from this GitHub file, not only from the website. The current helper and skill hashes are:

- `scripts/open_markdown.py`: `ed529bb290131ad6df5a39a7ec64f8a6e6a17537f454b48d04176f98e5d1d654`
- `SKILL.md`: `2dd7b5936084dcacd7919ff4ffe1bfc27133a44f363c64ae030f13eac5ab6b2b`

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

Ask the assistant for a plan or document in Markdown. It should write a `.md` file, open it in MushinDraft, and on later edits leave the file in place so you can diff the changes in the app.
