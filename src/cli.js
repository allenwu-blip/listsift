/**
 * cli.js — argument parsing + command dispatch for the `listsift` binary.
 *
 * Pure-ish: `parseArgs` is a pure function (unit-tested). `run` does I/O via
 * the injected `deps` (fs/stdout/scorer) so it is testable without real disk
 * or network. The real binary (bin/listsift.js) wires the live deps.
 *
 * Commands:
 *   listsift digest <source> [--json] [--similarity N] [--llm] [--model M]
 *   listsift feedback <kind> "<verbatim text>" [--file PATH]
 *   listsift help
 *
 * PRIVACY: by default listsift does ZERO network I/O. The ONLY thing that can
 * make a network call is `--llm`, which additionally REQUIRES the operator's
 * own ANTHROPIC_API_KEY and talks ONLY to the Anthropic endpoint. No
 * telemetry, ever. This is enforced here: without --llm no scorer is
 * constructed at all.
 */

import { buildDigest, renderText, renderJson, verifyNoDiscard } from "./digest.js";
import { makeRecord, appendRecord } from "./feedback.js";
import { AnthropicScorer } from "./scorer.js";

export const HELP = `listsift — self-hostable AI dedupe/triage relay for high-volume
security & bug mailing lists.

This is a narrow tool for a small set of high-volume lists. It clusters
near-duplicate reports, ranks each cluster by an ADVISORY validity heuristic,
and emits a digest for HUMAN triage. It NEVER auto-discards a report.

USAGE
  listsift digest <source> [options]
  listsift feedback <kind> "<verbatim text>" [--file <path>]
  listsift help

SOURCE
  Path to an mbox file, a maildir, or a directory of one-message files.
  Use "-" to read an mbox/message from stdin.

DIGEST OPTIONS
  --json                 Emit JSON instead of text.
  --similarity <0..1>    Body-similarity threshold to merge (default 0.5).
  --shingle-k <int>      Shingle size for similarity (default 4).
  --llm                  Enable the OPTIONAL Anthropic validity-scoring layer.
                         Requires ANTHROPIC_API_KEY in the environment. OFF by
                         default; listsift is fully functional without it.
  --model <name>         Anthropic model for --llm (default claude-sonnet-4-5).
  --llm-weight <0..1>    Weight of the LLM score in the blend (default 0.45);
                         the deterministic heuristic always keeps a floor so a
                         hallucinating model cannot bury a real report.

FEEDBACK
  Appends a VERBATIM, append-only record to ./FEEDBACK.local.ndjson (or
  --file). Your text is stored exactly as written, never summarized.

PRIVACY
  Local-first. No telemetry. No phone-home. The ONLY possible network
  destination is the Anthropic endpoint, ONLY when you pass --llm with your
  own key. Message bodies are never sent anywhere otherwise.
`;

/**
 * Parse argv (excluding node + script). Pure.
 * @param {string[]} argv
 * @returns {{ command:string, source?:string, json?:boolean,
 *   similarity?:number, shingleK?:number, llm?:boolean, model?:string,
 *   llmWeight?:number, feedbackKind?:string, feedbackBody?:string,
 *   file?:string, error?:string }}
 */
export function parseArgs(argv) {
  const a = Array.isArray(argv) ? argv.slice() : [];
  const command = a[0] || "help";
  const out = { command };

  if (command === "help" || command === "-h" || command === "--help") {
    return { command: "help" };
  }

  if (command === "digest") {
    out.source = a[1];
    if (!out.source) return { command, error: "digest: missing <source>" };
    for (let i = 2; i < a.length; i++) {
      const t = a[i];
      if (t === "--json") out.json = true;
      else if (t === "--llm") out.llm = true;
      else if (t === "--similarity") out.similarity = Number(a[++i]);
      else if (t === "--shingle-k") out.shingleK = Number(a[++i]);
      else if (t === "--model") out.model = a[++i];
      else if (t === "--llm-weight") out.llmWeight = Number(a[++i]);
      else return { command, error: `digest: unknown option ${t}` };
    }
    if (out.similarity != null && !(out.similarity >= 0 && out.similarity <= 1))
      return { command, error: "digest: --similarity must be in [0,1]" };
    if (out.llmWeight != null && !(out.llmWeight >= 0 && out.llmWeight <= 1))
      return { command, error: "digest: --llm-weight must be in [0,1]" };
    return out;
  }

  if (command === "feedback") {
    out.feedbackKind = a[1];
    out.feedbackBody = a[2];
    if (!out.feedbackKind || out.feedbackBody == null)
      return {
        command,
        error: 'feedback: usage: listsift feedback <kind> "<verbatim text>"',
      };
    for (let i = 3; i < a.length; i++) {
      if (a[i] === "--file") out.file = a[++i];
      else return { command, error: `feedback: unknown option ${a[i]}` };
    }
    return out;
  }

  return { command, error: `unknown command: ${command}` };
}

/**
 * Execute a parsed command.
 *
 * @param {string[]} argv
 * @param {Object} deps
 * @param {(src:string)=>import('./parse.js').ParsedMessage[]} deps.loadPath
 * @param {()=>Promise<string>} deps.readStdin
 * @param {(b:string)=>import('./parse.js').ParsedMessage[]} deps.loadString
 * @param {(p:string)=>string} deps.readFile     read a file -> string ("" if missing)
 * @param {(p:string,c:string)=>void} deps.writeFile
 * @param {(s:string)=>void} deps.stdout
 * @param {(s:string)=>void} deps.stderr
 * @param {Object} deps.env                       environment (for ANTHROPIC_API_KEY)
 * @param {Function} [deps.makeScorer]            override scorer factory (tests)
 * @returns {Promise<number>} process exit code
 */
export async function run(argv, deps) {
  const opts = parseArgs(argv);

  if (opts.command === "help") {
    deps.stdout(HELP);
    return 0;
  }
  if (opts.error) {
    deps.stderr(`listsift: ${opts.error}\n\n${HELP}`);
    return 2;
  }

  if (opts.command === "feedback") {
    const file = opts.file || "FEEDBACK.local.ndjson";
    const rec = makeRecord(opts.feedbackKind, opts.feedbackBody);
    const existing = deps.readFile(file);
    deps.writeFile(file, appendRecord(existing, rec));
    deps.stdout(
      `Recorded verbatim feedback (kind="${rec.kind}") -> ${file}\n` +
        "Stored exactly as written. This file is local-only and never transmitted.\n",
    );
    return 0;
  }

  if (opts.command === "digest") {
    // Load messages.
    let messages;
    try {
      if (opts.source === "-") {
        const blob = await deps.readStdin();
        messages = deps.loadString(blob);
      } else {
        messages = deps.loadPath(opts.source);
      }
    } catch (err) {
      deps.stderr(
        `listsift: could not read source "${opts.source}": ${
          err && err.message ? err.message : err
        }\n`,
      );
      return 1;
    }

    // Construct the OPTIONAL scorer only if explicitly requested. Without
    // --llm no scorer object exists => zero network, deterministic output.
    let scorer = null;
    if (opts.llm) {
      if (deps.makeScorer) {
        scorer = deps.makeScorer(opts);
      } else {
        const apiKey = deps.env && deps.env.ANTHROPIC_API_KEY;
        if (!apiKey) {
          deps.stderr(
            "listsift: --llm was requested but ANTHROPIC_API_KEY is not set.\n" +
              "Run without --llm for deterministic-heuristic-only triage " +
              "(fully functional), or export ANTHROPIC_API_KEY.\n",
          );
          return 1;
        }
        scorer = new AnthropicScorer({ apiKey, model: opts.model });
      }
    }

    const digest = await buildDigest(messages, {
      similarity: opts.similarity,
      shingleK: opts.shingleK,
      scorer,
      llmWeight: opts.llmWeight,
    });

    // Defense in depth: refuse to emit a digest that lost a message. This
    // should be impossible (clustering only groups), but a security tool
    // should fail loud rather than silently drop a vuln report.
    const check = verifyNoDiscard(digest, messages.length);
    if (!check.ok) {
      deps.stderr(
        `listsift: INTERNAL INVARIANT VIOLATION — digest represents ` +
          `${check.represented}/${check.expected} input messages. Refusing ` +
          `to emit a digest that dropped a message. This is a bug; please ` +
          `report it (see FEEDBACK.md).\n`,
      );
      return 3;
    }

    deps.stdout(opts.json ? renderJson(digest) + "\n" : renderText(digest) + "\n");
    return 0;
  }

  deps.stderr(`listsift: ${opts.error || "unknown command"}\n`);
  return 2;
}
