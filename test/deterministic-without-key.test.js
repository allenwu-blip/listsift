/**
 * Asserts the brief's core promise: listsift is FULLY FUNCTIONAL with NO
 * ANTHROPIC_API_KEY and NO network. The deterministic pipeline (parse ->
 * normalize -> cluster -> validity -> digest) produces a complete, useful,
 * byte-stable digest without a key and without a scorer.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { parseMbox } from "../src/parse.js";
import { buildDigest, renderText, renderJson } from "../src/digest.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);

describe("deterministic, key-free operation", () => {
  beforeAll(() => {
    // Prove no key is present in this environment.
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("builds a complete digest with NO scorer and NO key", async () => {
    const messages = parseMbox(MBOX);
    const digest = await buildDigest(messages); // explicitly no scorer
    expect(digest.llmUsed).toBe(false);
    expect(digest.totalMessages).toBe(9);
    expect(digest.totalClusters).toBe(4);
    expect(digest.duplicatesCollapsed).toBe(5);
    // Every entry has an llmScore of null (LLM was off) but a real heuristic.
    for (const e of digest.entries) {
      expect(e.llmScore).toBeNull();
      expect(e.score).toBe(e.heuristicScore);
      expect(Number.isFinite(e.score)).toBe(true);
    }
  });

  it("the digest still ranks the substantive report above the vague one", async () => {
    const digest = await buildDigest(parseMbox(MBOX));
    const real = digest.entries.find((e) =>
      e.messages.some((m) => m.messageId === "<real-100@example.invalid>"),
    );
    const vague = digest.entries.find((e) =>
      e.messages.some((m) => m.messageId === "<vague-200@example.invalid>"),
    );
    expect(real.score).toBeGreaterThan(vague.score);
  });

  it("text and JSON renderings are byte-stable across runs (deterministic)", async () => {
    const t1 = renderText(await buildDigest(parseMbox(MBOX)));
    const t2 = renderText(await buildDigest(parseMbox(MBOX)));
    expect(t1).toBe(t2);
    const j1 = renderJson(await buildDigest(parseMbox(MBOX)));
    const j2 = renderJson(await buildDigest(parseMbox(MBOX)));
    expect(j1).toBe(j2);
    // Sanity: the text digest states the collapse count and the human note.
    expect(t1).toContain("5 duplicate(s) collapsed");
    expect(t1).toContain("Nothing was auto-discarded");
    expect(t1).toContain("LLM layer: OFF");
  });
});
