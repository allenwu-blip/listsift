import { describe, it, expect } from "vitest";
import { parseArgs, run, HELP } from "../src/cli.js";
import { loadString } from "../src/io.js";
import { FakeScorer } from "../src/scorer.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);

/** A deps harness that captures output and uses an in-memory filesystem. */
function harness(overrides = {}) {
  const files = overrides.files || {};
  let out = "";
  let err = "";
  return {
    deps: {
      loadPath: () => loadString(MBOX),
      loadString,
      readStdin: async () => overrides.stdin ?? "",
      readFile: (p) => (p in files ? files[p] : ""),
      writeFile: (p, c) => {
        files[p] = c;
      },
      stdout: (s) => {
        out += s;
      },
      stderr: (s) => {
        err += s;
      },
      env: overrides.env || {},
      ...(overrides.makeScorer ? { makeScorer: overrides.makeScorer } : {}),
    },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
    files,
  };
}

describe("parseArgs", () => {
  it("defaults to help", () => {
    expect(parseArgs([]).command).toBe("help");
    expect(parseArgs(["help"]).command).toBe("help");
  });
  it("parses digest options", () => {
    const a = parseArgs(["digest", "in.mbox", "--json", "--similarity", "0.7", "--llm"]);
    expect(a).toMatchObject({
      command: "digest",
      source: "in.mbox",
      json: true,
      similarity: 0.7,
      llm: true,
    });
  });
  it("rejects out-of-range similarity", () => {
    expect(parseArgs(["digest", "x", "--similarity", "2"]).error).toMatch(
      /similarity must be/,
    );
  });
  it("requires a source for digest", () => {
    expect(parseArgs(["digest"]).error).toMatch(/missing <source>/);
  });
  it("parses feedback", () => {
    const a = parseArgs(["feedback", "false-merge", "it broke", "--file", "f.ndjson"]);
    expect(a).toMatchObject({
      command: "feedback",
      feedbackKind: "false-merge",
      feedbackBody: "it broke",
      file: "f.ndjson",
    });
  });
  it("flags unknown commands/options", () => {
    expect(parseArgs(["frobnicate"]).error).toMatch(/unknown command/);
    expect(parseArgs(["digest", "x", "--wat"]).error).toMatch(/unknown option/);
  });
});

describe("run: help", () => {
  it("prints help and exits 0", async () => {
    const h = harness();
    const code = await run(["help"], h.deps);
    expect(code).toBe(0);
    expect(h.out).toBe(HELP);
    expect(h.out).toContain("NEVER auto-discards");
  });
});

describe("run: digest (deterministic, no key, no network)", () => {
  it("emits a text digest covering all 9 messages", async () => {
    const h = harness();
    const code = await run(["digest", "x.mbox"], h.deps);
    expect(code).toBe(0);
    expect(h.out).toContain("9 message(s) -> 4 issue(s)");
    expect(h.out).toContain("5 duplicate(s) collapsed");
    expect(h.out).toContain("LLM layer: OFF");
    expect(h.out).toContain("Nothing was auto-discarded");
  });

  it("emits JSON with --json and represents every input message", async () => {
    const h = harness();
    await run(["digest", "x.mbox", "--json"], h.deps);
    const digest = JSON.parse(h.out);
    const idx = new Set();
    for (const e of digest.entries) for (const m of e.messages) idx.add(m.index);
    expect(idx.size).toBe(9);
    expect(digest.duplicatesCollapsed).toBe(5);
    expect(digest.llmUsed).toBe(false);
  });

  it("reads an mbox from stdin with '-'", async () => {
    const h = harness({ stdin: MBOX });
    const code = await run(["digest", "-", "--json"], h.deps);
    expect(code).toBe(0);
    expect(JSON.parse(h.out).totalMessages).toBe(9);
  });
});

describe("run: --llm gating (no key => refuse, no network)", () => {
  it("refuses --llm when ANTHROPIC_API_KEY is absent and does NOT proceed", async () => {
    const h = harness({ env: {} });
    const code = await run(["digest", "x.mbox", "--llm"], h.deps);
    expect(code).toBe(1);
    expect(h.err).toMatch(/ANTHROPIC_API_KEY is not set/);
    expect(h.out).toBe("");
  });

  it("uses an injected FakeScorer when --llm is given (no real adapter)", async () => {
    const fake = new FakeScorer({ score: 0.95, reasons: ["fake says real"] });
    const h = harness({
      env: { ANTHROPIC_API_KEY: "unused-because-makeScorer-overrides" },
      makeScorer: () => fake,
    });
    const code = await run(["digest", "x.mbox", "--llm", "--json"], h.deps);
    expect(code).toBe(0);
    const digest = JSON.parse(h.out);
    expect(digest.llmUsed).toBe(true);
    // Still every message represented; LLM only re-ranked.
    const idx = new Set();
    for (const e of digest.entries) for (const m of e.messages) idx.add(m.index);
    expect(idx.size).toBe(9);
    expect(fake.calls.length).toBe(digest.totalClusters);
  });
});

describe("run: feedback writes verbatim, append-only, local-only", () => {
  it("appends a record and tells the user it is local-only", async () => {
    const h = harness();
    const code = await run(
      ["feedback", "false-merge", "  raw VERBATIM text  ", "--file", "fb.ndjson"],
      h.deps,
    );
    expect(code).toBe(0);
    expect(h.out).toMatch(/Recorded verbatim feedback/);
    expect(h.out).toMatch(/never transmitted/);
    const stored = JSON.parse(h.files["fb.ndjson"].trim());
    expect(stored.body).toBe("  raw VERBATIM text  ");

    // Second append preserves the first.
    await run(
      ["feedback", "missed-dup", "second one", "--file", "fb.ndjson"],
      h.deps,
    );
    const lines = h.files["fb.ndjson"].trim().split("\n");
    expect(lines.length).toBe(2);
    expect(JSON.parse(lines[0]).body).toBe("  raw VERBATIM text  ");
    expect(JSON.parse(lines[1]).body).toBe("second one");
  });
});

describe("run: source read error is reported, not crashed", () => {
  it("returns exit 1 with a clear message", async () => {
    const h = harness();
    h.deps.loadPath = () => {
      throw new Error("ENOENT: no such file");
    };
    const code = await run(["digest", "missing.mbox"], h.deps);
    expect(code).toBe(1);
    expect(h.err).toMatch(/could not read source/);
  });
});
