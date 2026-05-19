import { describe, it, expect } from "vitest";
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
const find = (mid) =>
  clusters.find((c) => c.members.some((m) => m.msg.messageId === mid));

describe("assessCluster — advisory validity heuristics", () => {
  it("scores a concrete report (ASAN trace + CWE + repro) as substantive", () => {
    const a = assessCluster(find("<real-100@example.invalid>"));
    expect(a.score).toBeGreaterThanOrEqual(0.6);
    expect(a.label).toBe("likely-substantive");
    expect(a.signals.positive.length).toBeGreaterThan(0);
  });

  it("scores a grandiose, evidence-free report low (but NOT zero)", () => {
    const v = assessCluster(find("<vague-200@example.invalid>"));
    expect(v.score).toBeLessThan(0.35);
    expect(v.label).toBe("low-signal");
    expect(v.signals.suspect).toContain("grandiose-no-detail");
    // Down-ranked, never discarded -> score is a finite number > 0.
    expect(v.score).toBeGreaterThan(0);
    expect(
      v.rationale.some((r) => /NOT discarded/.test(r)),
    ).toBe(true);
  });

  it("ranks the concrete report strictly above the vague one", () => {
    expect(assessCluster(find("<real-100@example.invalid>")).score).toBeGreaterThan(
      assessCluster(find("<vague-200@example.invalid>")).score,
    );
  });

  it("uses the richest member of a duplicate cluster as representative", () => {
    const libfoo = find("<dup-001@example.invalid>");
    const a = assessCluster(libfoo);
    // The libfoo report has versions + repro steps -> positive signals.
    expect(a.signals.positive).toContain("repro-steps");
    expect(a.rationale.join(" ")).toMatch(/messages cluster on this issue/);
  });

  it("is deterministic", () => {
    const c = find("<unique-300@example.invalid>");
    expect(JSON.stringify(assessCluster(c))).toBe(
      JSON.stringify(assessCluster(c)),
    );
  });
});
