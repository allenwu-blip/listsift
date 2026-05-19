/**
 * feedback.js — verbatim, append-only feedback capture.
 *
 * Contract (mirrors FEEDBACK.md):
 *   - Whatever the user writes is stored EXACTLY as written. No summarizing,
 *     no paraphrasing, no "cleaning up". Tuning a dedupe/triage heuristic on
 *     second-hand paraphrases corrupts the signal, so the raw text is the
 *     artifact.
 *   - Append-only and order-preserving (newest appended last).
 *   - A single corrupt record never drops the rest (resilient read).
 *   - Pure serialization helpers here; the CLI does the actual file append.
 *
 * NO NETWORK. The feedback file is local-only and never transmitted anywhere
 * (consistent with listsift's no-phone-home posture).
 *
 * On-disk format: newline-delimited JSON (one record per line). The `body`
 * field holds the user's text byte-for-byte (newlines are JSON-escaped by
 * JSON.stringify, so multi-line input round-trips exactly).
 */

/**
 * @typedef {Object} FeedbackRecord
 * @property {string} ts        ISO timestamp (capture time; metadata only).
 * @property {string} kind      Short tag, e.g. "false-merge" | "missed-dup"
 *                               | "misleading-rank" | "dropped-message".
 * @property {string} body      The user's text, VERBATIM.
 */

/**
 * Serialize one record to a single NDJSON line. The body is preserved
 * verbatim — no trimming, no normalization of the user's text.
 * @param {FeedbackRecord} rec
 * @returns {string} one line, no trailing newline
 */
export function serializeRecord(rec) {
  const safe = {
    ts: typeof rec.ts === "string" ? rec.ts : new Date(0).toISOString(),
    kind: typeof rec.kind === "string" ? rec.kind : "unspecified",
    // VERBATIM: do not trim or alter. Coerce non-strings defensively only.
    body: typeof rec.body === "string" ? rec.body : String(rec.body ?? ""),
  };
  return JSON.stringify(safe);
}

/**
 * Build a record from raw inputs. `body` is taken verbatim.
 * @param {string} kind
 * @param {string} body
 * @param {string} [ts]
 * @returns {FeedbackRecord}
 */
export function makeRecord(kind, body, ts) {
  return {
    ts: ts || new Date().toISOString(),
    kind: typeof kind === "string" && kind ? kind : "unspecified",
    body: typeof body === "string" ? body : String(body ?? ""),
  };
}

/**
 * Append a serialized record to existing NDJSON content (pure; the CLI writes
 * the returned string back to disk). Order-preserving: existing first, new
 * appended last. Guarantees the file ends with exactly one newline.
 * @param {string} existing  Current file contents ("" if new).
 * @param {FeedbackRecord} rec
 * @returns {string} new file contents
 */
export function appendRecord(existing, rec) {
  const base = typeof existing === "string" ? existing : "";
  const prefix = base.length === 0 ? "" : base.endsWith("\n") ? base : base + "\n";
  return prefix + serializeRecord(rec) + "\n";
}

/**
 * Parse NDJSON feedback content resiliently. A single corrupt/garbage line is
 * skipped (and reported) without dropping the rest. Order is preserved.
 * @param {string} content
 * @returns {{ records: FeedbackRecord[], skipped: number }}
 */
export function parseFeedback(content) {
  const records = [];
  let skipped = 0;
  const lines = String(content || "").split("\n");
  for (const line of lines) {
    if (line.trim() === "") continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === "object" && typeof obj.body === "string") {
        records.push({
          ts: typeof obj.ts === "string" ? obj.ts : "",
          kind: typeof obj.kind === "string" ? obj.kind : "unspecified",
          body: obj.body, // verbatim, exactly as stored
        });
      } else {
        skipped++;
      }
    } catch {
      skipped++; // one corrupt record never drops the rest
    }
  }
  return { records, skipped };
}
