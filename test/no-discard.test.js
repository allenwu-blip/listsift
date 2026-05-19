/**
 * THE load-bearing safety test.
 *
 * listsift must NEVER auto-discard, auto-reject, or silently drop a message.
 * A hallucinated low validity score silently dropping a real vuln report
 * would be catastrophic for a security list. These tests assert that EVERY
 * input message is represented in the digest, regardless of how low its
 * (heuristic or LLM) score is — including an adversarial scorer that returns 0
 * for everything, and one that throws.
 */
import { describe, it, expect } from "vitest";
import { parseMbox, parseMessage } from "../src/parse.js";
import { buildDigest, verifyNoDiscard } from "../src/digest.js";
import { FakeScorer } from "../src/scorer.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);

/** Collect every message index present anywhere in the digest. */
function representedIndices(digest) {
  const s = new Set();
  for (const e of digest.entries) for (const m of e.messages) s.add(m.index);
  return s;
}

describe("no message is ever auto-discarded", () => {
  it("every input message appears exactly once (heuristic-only)", async () => {
    const messages = parseMbox(MBOX);
    const digest = await buildDigest(messages); // no scorer => deterministic
    const idx = representedIndices(digest);
    expect(idx.size).toBe(messages.length);
    for (let i = 0; i < messages.length; i++) expect(idx.has(i)).toBe(true);

    // Sum of cluster sizes must equal input count: no double-count, no loss.
    const total = digest.entries.reduce((s, e) => s + e.size, 0);
    expect(total).toBe(messages.length);

    const check = verifyNoDiscard(digest, messages.length);
    expect(check.ok).toBe(true);
    expect(check.represented).toBe(messages.length);
  });

  it("an adversarial scorer that returns 0 for EVERYTHING discards nothing", async () => {
    const messages = parseMbox(MBOX);
    const zeroScorer = new FakeScorer({ score: 0, reasons: ["forced zero"] });
    const digest = await buildDigest(messages, { scorer: zeroScorer });

    // All clusters still present...
    expect(representedIndices(digest).size).toBe(messages.length);
    // ...and the deterministic floor means the blended score is NOT 0 even
    // though the "LLM" said 0 — a hallucinating model cannot bury to zero.
    for (const e of digest.entries) {
      expect(e.llmScore).toBe(0);
      expect(e.score).toBeGreaterThan(0);
    }
    expect(verifyNoDiscard(digest, messages.length).ok).toBe(true);
  });

  it("the vague low-signal report is RANKED LOW but still present", async () => {
    const messages = parseMbox(MBOX);
    const digest = await buildDigest(messages);
    const vague = digest.entries.find((e) =>
      e.messages.some((m) => m.messageId === "<vague-200@example.invalid>"),
    );
    expect(vague).toBeTruthy();
    expect(vague.label).toBe("low-signal");
    // Present in the digest despite being low-signal — NOT discarded.
    const substantive = digest.entries.find((e) =>
      e.messages.some((m) => m.messageId === "<unique-300@example.invalid>"),
    );
    expect(substantive.rank).toBeLessThan(vague.rank); // ranked below the real one
  });

  it("a scorer that THROWS never drops a cluster (falls back to heuristic)", async () => {
    const messages = parseMbox(MBOX);
    const throwing = {
      async score() {
        throw new Error("simulated model/network failure");
      },
    };
    const digest = await buildDigest(messages, { scorer: throwing });
    expect(representedIndices(digest).size).toBe(messages.length);
    expect(verifyNoDiscard(digest, messages.length).ok).toBe(true);
    // The error is surfaced in the rationale, not swallowed silently.
    const anyErr = digest.entries.some((e) =>
      e.rationale.some((r) => /LLM layer error/.test(r)),
    );
    expect(anyErr).toBe(true);
  });

  it("even an all-empty-body mailbox loses nothing", async () => {
    const messages = [
      parseMessage("Subject: a\nMessage-ID: <e1@x>\n\n"),
      parseMessage("Subject: b\nMessage-ID: <e2@x>\n\n"),
      parseMessage("Subject: c\nMessage-ID: <e3@x>\n\n"),
    ];
    const digest = await buildDigest(messages);
    expect(representedIndices(digest).size).toBe(3);
    expect(verifyNoDiscard(digest, 3).ok).toBe(true);
  });
});
