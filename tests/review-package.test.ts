import assert from "node:assert/strict";
import test from "node:test";
import { formatReviewPackage } from "../server/review-package.js";

test("Markdown fences enclose literal fences from reviewed files and pasted test output", () => {
  const changes = {
    project: "示例", revision: "staged", files: ["notes.md"],
    diff: "diff --git a/notes.md b/notes.md\n@@ -1,2 +1,2 @@\n ~~~~~\n-old\n+new\n",
  };
  const { markdown, filename, estimatedTokens } = formatReviewPackage(changes, {
    focus: "检查上下文", tests: "node --test\r\n~~~\r\n3 passed",
  });
  assert.ok(markdown.includes("~~~~text\nnode --test\n~~~\n3 passed\n~~~~"));
  assert.ok(markdown.endsWith("~~~~~~diff\n" + changes.diff + "~~~~~~\n"));
  assert.equal(filename, "review-staged.md");
  assert.equal(estimatedTokens, Math.ceil(Buffer.byteLength(markdown, "utf8") / 3));
});

test("an omitted test record is explicit and oversized notes are never silently shortened", () => {
  const changes = { project: "repo", revision: "a".repeat(40), files: ["x"], diff: "+x" };
  const result = formatReviewPackage(changes, {});
  assert.ok(result.markdown.includes("未提供测试记录。"));
  assert.equal(result.filename, "review-aaaaaaaaaaaa.md");
  assert.throws(() => formatReviewPackage(changes, { tests: "a".repeat(16001) }), /测试记录/);
  assert.throws(() => formatReviewPackage(changes, { title: {} }), /任务标题/);
});
