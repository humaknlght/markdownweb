import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildSkillZip,
  readSkillFiles,
  resolveSkillSourceFile,
  SKILL_NAME,
  skillZipSha256,
} from "../../scripts/skill-pack.mjs";

describe("skill pack", () => {
  it("includes SKILL.md and the opener script", async () => {
    const files = await readSkillFiles();
    const names = files.map((file) => file.name);
    assert.ok(names.includes(`${SKILL_NAME}/SKILL.md`));
    assert.ok(names.includes(`${SKILL_NAME}/scripts/open_markdown.py`));
  });

  it("builds a zip that contains the skill folder", async () => {
    const zip = await buildSkillZip();
    assert.equal(zip.subarray(0, 2).toString("utf8"), "PK");
    assert.ok(zip.includes(Buffer.from(`${SKILL_NAME}/SKILL.md`)));
    assert.ok(
      zip.includes(Buffer.from(`${SKILL_NAME}/scripts/open_markdown.py`)),
    );
    assert.match(skillZipSha256(zip), /^[a-f0-9]{64}$/);
  });

  it("resolves skill files and rejects path escape", async () => {
    const skill = await resolveSkillSourceFile(
      "/skills/review-markdown/SKILL.md",
    );
    assert.ok(skill?.endsWith("SKILL.md"));
    assert.equal(
      await resolveSkillSourceFile("/skills/review-markdown/../SKILL.md"),
      null,
    );
    assert.equal(await resolveSkillSourceFile("/privacy.html"), null);
  });
});
