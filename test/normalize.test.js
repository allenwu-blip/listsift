import { describe, it, expect } from "vitest";
import {
  normalizeSubject,
  stripSignature,
  stripQuotedReply,
  maskVolatileTokens,
  normalizeBody,
  tokenize,
  shingles,
  jaccard,
} from "../src/normalize.js";

describe("normalizeSubject", () => {
  it("strips Re:/Fwd:/list-tag prefixes repeatedly and lowercases", () => {
    expect(normalizeSubject("Re: [security] Fwd: Buffer Overflow")).toBe(
      "buffer overflow",
    );
    expect(normalizeSubject("RE[2]: thing")).toBe("thing");
    expect(normalizeSubject("  Plain Subject ")).toBe("plain subject");
    expect(normalizeSubject("")).toBe("");
  });
});

describe("stripSignature", () => {
  it("strips after a strict '-- ' delimiter", () => {
    expect(stripSignature("real content\n-- \nMy Name\nMy Title")).toBe(
      "real content",
    );
  });
  it("leaves body untouched when there is no delimiter", () => {
    expect(stripSignature("a\nb\nc")).toBe("a\nb\nc");
  });
});

describe("stripQuotedReply", () => {
  it("drops > quoted lines", () => {
    expect(stripQuotedReply("my reply\n> old text\n> more old")).toBe(
      "my reply",
    );
  });
  it("drops an attribution line + a predominantly-quoted tail", () => {
    const body = [
      "Here is my new comment.",
      "On Mon, 1 Jan 2024, Someone <s@x> wrote:",
      "> previous message",
      "> more previous",
      "",
    ].join("\n");
    expect(stripQuotedReply(body).trim()).toBe("Here is my new comment.");
  });
  it("does NOT nuke a long original report that merely says 'wrote:'", () => {
    const body = [
      "The function foo() wrote: corrupt data to disk in this scenario.",
      "Here are ten more lines of genuine detail about the bug.",
      "Line 3 of real content.",
      "Line 4 of real content.",
    ].join("\n");
    const out = stripQuotedReply(body);
    expect(out).toContain("genuine detail");
    expect(out).toContain("Line 4 of real content");
  });
});

describe("maskVolatileTokens", () => {
  it("masks hashes, addresses, ips, dates, times, positions", () => {
    const out = maskVolatileTokens(
      "commit deadbeefcafe at 0x4011 a3 on 2026-01-06 12:30:00 ip 10.0.0.1 :412:7",
    );
    expect(out).toContain("⟨hash⟩");
    expect(out).toContain("⟨addr⟩");
    expect(out).toContain("⟨date⟩");
    expect(out).toContain("⟨ip⟩");
    expect(out).toContain("⟨pos⟩");
  });
});

describe("normalizeBody + shingles + jaccard", () => {
  it("makes two trivially-different dup reports cross the default link threshold", () => {
    // These differ ONLY in volatile tokens (4096->8192, v2.3.0->v2.4.1)
    // which normalizeBody masks to placeholders. With the default k=4
    // shingles the Jaccard lands comfortably above the 0.5 default link
    // threshold the clusterer uses — i.e. they WILL be treated as
    // near-duplicates. (It is intentionally not ~1.0: a couple of shingle
    // windows still straddle the masked tokens. Honest, not oversold.)
    const a =
      "I have discovered a critical buffer overflow in libfoo parse_header. " +
      "Send a 4096-byte X-Test header to trigger memory corruption in v2.3.0.";
    const b =
      "I have discovered a critical buffer overflow in libfoo parse_header. " +
      "Send a 8192-byte X-Test header to trigger memory corruption in v2.4.1.";
    const sa = shingles(tokenize(normalizeBody(a)));
    const sb = shingles(tokenize(normalizeBody(b)));
    expect(jaccard(sa, sb)).toBeGreaterThan(0.5);
  });

  it("keeps unrelated reports dissimilar", () => {
    const a = "buffer overflow in libfoo parse_header send a long header";
    const b =
      "integer overflow in libbaz alloc_table size multiply wraps on a build";
    const sa = shingles(tokenize(normalizeBody(a)));
    const sb = shingles(tokenize(normalizeBody(b)));
    expect(jaccard(sa, sb)).toBeLessThan(0.3);
  });

  it("jaccard of empty sets is 0 (never blindly 'identical')", () => {
    expect(jaccard(new Set(), new Set())).toBe(0);
  });

  it("shingles handles short texts", () => {
    expect(shingles(tokenize("hi there"))).toEqual(new Set(["hi there"]));
    expect(shingles([])).toEqual(new Set());
  });
});
