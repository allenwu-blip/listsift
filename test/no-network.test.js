/**
 * The suite asserts its OWN guarantees:
 *   1. No ANTHROPIC_API_KEY is set while tests run.
 *   2. The deterministic pipeline performs ZERO network I/O — we trap
 *      globalThis.fetch and run a full digest; it must never be called.
 *   3. No source file imports/uses a non-Anthropic LLM provider, and no
 *      source file hardcodes an API key (the key only ever comes from the
 *      caller/env).
 *
 * This is the in-repo enforcement of the brief's privacy + Anthropic-only +
 * no-network-in-CI requirements.
 */
import { describe, it, expect, afterEach } from "vitest";
import { parseMbox } from "../src/parse.js";
import { buildDigest, renderText } from "../src/digest.js";
import { FakeScorer } from "../src/scorer.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, "..", "src");
const MBOX = fs.readFileSync(
  path.join(here, "fixtures", "security-list.mbox"),
  "utf8",
);

describe("environment guarantees", () => {
  it("no ANTHROPIC_API_KEY is present during the test run", () => {
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
  });
});

describe("zero network I/O in the deterministic path", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("a full digest (no scorer) never touches global fetch", async () => {
    let calls = 0;
    globalThis.fetch = (...args) => {
      calls++;
      throw new Error(`network access attempted in deterministic path: ${args[0]}`);
    };
    const digest = await buildDigest(parseMbox(MBOX));
    renderText(digest); // exercise rendering too
    expect(calls).toBe(0);
  });

  it("the FakeScorer path also never touches global fetch", async () => {
    let calls = 0;
    globalThis.fetch = () => {
      calls++;
      throw new Error("network access attempted with FakeScorer");
    };
    await buildDigest(parseMbox(MBOX), {
      scorer: new FakeScorer({ score: 0.5 }),
    });
    expect(calls).toBe(0);
  });
});

describe("Anthropic-only + no hardcoded key (static source audit)", () => {
  const files = fs
    .readdirSync(srcDir)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ f, text: fs.readFileSync(path.join(srcDir, f), "utf8") }));

  it("no source file uses a non-Anthropic LLM provider (endpoint or SDK import)", () => {
    // The real invariant: no non-Anthropic provider ENDPOINT and no
    // non-Anthropic LLM SDK IMPORT. (The word "OpenAI" legitimately appears
    // in guard comments like "Anthropic ONLY. Never OpenAI." — banning the
    // mere substring would forbid documenting the guarantee. We assert the
    // behavior, not the absence of the word.)
    const forbiddenEndpoints = [
      /\bapi\.openai\.com/i,
      /\bgenerativelanguage\.googleapis\.com/i, // Gemini
      /\bapi\.cohere\.(ai|com)/i,
      /\bapi\.mistral\.ai/i,
      /\bapi\.x\.ai/i, // Grok
    ];
    // ESM/CJS import of a competing LLM SDK.
    const forbiddenImports =
      /\b(?:import|require)\b[^\n;]*['"`](?:openai|@google\/generative-ai|@google-cloud\/aiplatform|cohere-ai|@mistralai\/[\w-]+|@aws-sdk\/client-bedrock[\w-]*)['"`]/i;
    for (const { f, text } of files) {
      for (const re of forbiddenEndpoints) {
        expect(
          re.test(text),
          `${f} must not reference non-Anthropic provider endpoint ${re}`,
        ).toBe(false);
      }
      expect(
        forbiddenImports.test(text),
        `${f} must not import a non-Anthropic LLM SDK`,
      ).toBe(false);
    }
  });

  it("the only network host in src/ is the Anthropic endpoint", () => {
    const urlRe = /https?:\/\/[^\s"'`)]+/g;
    for (const { f, text } of files) {
      const urls = text.match(urlRe) || [];
      for (const u of urls) {
        // Allowed: the Anthropic API base. (No other absolute http(s) URL
        // should appear in source — docs/READMEs are not scanned here.)
        expect(
          /^https:\/\/api\.anthropic\.com/.test(u),
          `${f} contains unexpected URL ${u}`,
        ).toBe(true);
      }
    }
  });

  it("no source file hardcodes an Anthropic API key", () => {
    // Real keys look like sk-ant-... ; assert no such literal exists.
    for (const { f, text } of files) {
      expect(
        /sk-ant-[A-Za-z0-9_\-]{8,}/.test(text),
        `${f} appears to contain a hardcoded Anthropic key`,
      ).toBe(false);
    }
  });

  it("no source file contains NUL or stray control bytes (source hygiene)", () => {
    // A NUL in source makes git treat the file as binary and is a sign of an
    // editor/escape mishap; reject NUL and C0 controls other than \t \n \r.
    for (const { f } of files) {
      const bytes = fs.readFileSync(path.join(srcDir, f));
      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        const isAllowedControl = b === 9 || b === 10 || b === 13; // \t \n \r
        const isControl = b === 0 || (b < 32 && !isAllowedControl) || b === 127;
        expect(
          isControl,
          `${f} contains a control byte 0x${b.toString(16)} at offset ${i}`,
        ).toBe(false);
      }
    }
  });
});
