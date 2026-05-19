/**
 * LLM-layer tests. The real AnthropicScorer is NEVER called here — CI has no
 * key and no network. We test:
 *   - the scorer CONTRACT via the deterministic FakeScorer,
 *   - the pure prompt builder,
 *   - defensive response parsing (garbage -> neutral, never a silent zero),
 *   - combineScores' safety floor (LLM cannot single-handedly bury to 0),
 *   - that AnthropicScorer refuses to run without a key (no network attempt).
 */
import { describe, it, expect } from "vitest";
import {
  FakeScorer,
  AnthropicScorer,
  buildScoringPrompt,
  parseScorerResponse,
  combineScores,
} from "../src/scorer.js";
import { parseMbox } from "../src/parse.js";
import { clusterMessages } from "../src/cluster.js";
import { assessCluster } from "../src/validity.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);
const clusters = clusterMessages(parseMbox(MBOX));

describe("FakeScorer (the test/LLM-off scorer)", () => {
  it("returns the configured score and records calls", async () => {
    const f = new FakeScorer({ score: 0.8, reasons: ["looks real"] });
    const r = await f.score(clusters[0], { heuristic: { score: 0.5 } });
    expect(r.score).toBe(0.8);
    expect(r.reasons).toEqual(["looks real"]);
    expect(f.calls.length).toBe(1);
    expect(f.calls[0].clusterId).toBe(clusters[0].id);
  });

  it("supports a per-cluster scoreFor predicate", async () => {
    const f = new FakeScorer({
      scoreFor: (c) => (c.size >= 3 ? 0.9 : 0.2),
    });
    for (const c of clusters) {
      const r = await f.score(c, {});
      expect(r.score).toBe(c.size >= 3 ? 0.9 : 0.2);
    }
  });

  it("clamps out-of-range scores", async () => {
    expect((await new FakeScorer({ score: 5 }).score(clusters[0])).score).toBe(1);
    expect((await new FakeScorer({ score: -3 }).score(clusters[0])).score).toBe(0);
  });
});

describe("buildScoringPrompt (pure, no network)", () => {
  it("includes the representative subject/body and the no-discard guardrail", () => {
    const c = clusters.find((x) =>
      x.members.some((m) => m.msg.messageId === "<real-100@example.invalid>"),
    );
    const prompt = buildScoringPrompt(c, { heuristic: assessCluster(c) });
    expect(prompt).toContain("use-after-free");
    expect(prompt).toMatch(/NEVER discards|never discards|It NEVER/i);
    expect(prompt).toContain("Local heuristic prior:");
    expect(prompt).toContain("near-duplicate message");
  });
});

describe("parseScorerResponse (defensive, never a silent zero)", () => {
  it("parses a clean JSON object", () => {
    const r = parseScorerResponse('{"score":0.7,"label":"needs-review","reasons":["x"]}');
    expect(r.score).toBe(0.7);
    expect(r.label).toBe("needs-review");
    expect(r.reasons).toEqual(["x"]);
  });
  it("extracts JSON embedded in prose", () => {
    const r = parseScorerResponse('Sure! {"score": 0.3} hope that helps');
    expect(r.score).toBe(0.3);
  });
  it("garbage -> NEUTRAL 0.5 (never silently 0, which would bury a report)", () => {
    expect(parseScorerResponse("totally not json").score).toBe(0.5);
    expect(parseScorerResponse("{bad json").score).toBe(0.5);
    expect(parseScorerResponse("").score).toBe(0.5);
  });
  it("non-numeric score -> neutral 0.5", () => {
    expect(parseScorerResponse('{"score":"high"}').score).toBe(0.5);
  });
});

describe("combineScores safety floor", () => {
  it("returns heuristic alone when LLM score is nullish", () => {
    expect(combineScores(0.6, null)).toBe(0.6);
    expect(combineScores(0.6, undefined)).toBe(0.6);
    expect(combineScores(0.6, NaN)).toBe(0.6);
  });
  it("a 0 from the LLM cannot push a decent report to 0 (floor preserved)", () => {
    const blended = combineScores(0.8, 0, 0.45);
    expect(blended).toBeGreaterThan(0);
    expect(blended).toBeCloseTo(0.8 * 0.55, 6);
  });
  it("blends within [0,1] and clamps", () => {
    expect(combineScores(0.5, 0.5)).toBeCloseTo(0.5, 6);
    expect(combineScores(2, 2)).toBe(1);
    expect(combineScores(-1, -1)).toBe(0);
  });
});

describe("AnthropicScorer refuses to run without a key (no network attempt)", () => {
  it("throws a clear error and never invokes fetch when apiKey is empty", async () => {
    let fetchCalled = false;
    const scorer = new AnthropicScorer({
      apiKey: "",
      fetch: async () => {
        fetchCalled = true;
        throw new Error("network must not be reached in this test");
      },
    });
    await expect(scorer.score(clusters[0], {})).rejects.toThrow(
      /ANTHROPIC_API_KEY is not set/,
    );
    expect(fetchCalled).toBe(false);
  });

  it("targets ONLY the Anthropic endpoint with the documented headers (mocked fetch)", async () => {
    // We DO NOT hit the network: fetch is a local stub. This verifies the
    // adapter shape (Anthropic-only host, x-api-key header) without a key
    // leaving the machine or any real request.
    let seen = null;
    const scorer = new AnthropicScorer({
      apiKey: "test-local-not-real",
      fetch: async (url, init) => {
        seen = { url, init };
        return {
          ok: true,
          json: async () => ({
            content: [{ type: "text", text: '{"score":0.66,"reasons":["ok"]}' }],
          }),
        };
      },
    });
    const r = await scorer.score(clusters[0], {});
    expect(r.score).toBe(0.66);
    expect(seen.url).toBe("https://api.anthropic.com/v1/messages");
    expect(seen.init.headers["x-api-key"]).toBe("test-local-not-real");
    expect(seen.init.headers["anthropic-version"]).toBe("2023-06-01");
    // Anthropic-only: the host is never anything else, never OpenAI.
    expect(seen.url).not.toMatch(/openai|googleapis|azure/i);
  });
});
