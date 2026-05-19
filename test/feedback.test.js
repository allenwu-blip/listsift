import { describe, it, expect } from "vitest";
import {
  serializeRecord,
  makeRecord,
  appendRecord,
  parseFeedback,
} from "../src/feedback.js";

describe("verbatim feedback capture", () => {
  it("stores the body byte-for-byte (no trimming/normalization)", () => {
    const body = "  Cluster #3 MERGED two unrelated reports!!!  \n\nrude even: 🤬";
    const rec = makeRecord("false-merge", body, "2026-01-06T00:00:00.000Z");
    const round = JSON.parse(serializeRecord(rec));
    expect(round.body).toBe(body); // exact, including leading/trailing space
    expect(round.kind).toBe("false-merge");
  });

  it("is append-only and order-preserving", () => {
    let file = "";
    file = appendRecord(file, makeRecord("a", "first", "t1"));
    file = appendRecord(file, makeRecord("b", "second", "t2"));
    file = appendRecord(file, makeRecord("c", "third", "t3"));
    const { records } = parseFeedback(file);
    expect(records.map((r) => r.body)).toEqual(["first", "second", "third"]);
    expect(file.endsWith("\n")).toBe(true);
    // Appending never rewrites earlier lines.
    expect(file.split("\n")[0]).toContain('"first"');
  });

  it("a single corrupt record never drops the rest", () => {
    const good1 = serializeRecord(makeRecord("k", "good one", "t1"));
    const good2 = serializeRecord(makeRecord("k", "good two", "t2"));
    const content = [good1, "{ this is corrupt json", "", good2].join("\n");
    const { records, skipped } = parseFeedback(content);
    expect(records.map((r) => r.body)).toEqual(["good one", "good two"]);
    expect(skipped).toBe(1);
  });

  it("preserves multi-line bodies exactly through a round-trip", () => {
    const body = "line 1\nline 2\n\tindented\nline 4";
    const file = appendRecord("", makeRecord("misleading-rank", body));
    const { records } = parseFeedback(file);
    expect(records[0].body).toBe(body);
  });

  it("defensively coerces a non-string body without throwing (still verbatim-ish)", () => {
    const rec = makeRecord("x", /** @type any */ (42));
    expect(JSON.parse(serializeRecord(rec)).body).toBe("42");
  });
});
