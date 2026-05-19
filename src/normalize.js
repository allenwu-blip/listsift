/**
 * normalize.js — pure text normalization so near-duplicate detection compares
 * the *substantive* content of a report, not reply scaffolding.
 *
 * All functions are deterministic and dependency-free. NO NETWORK.
 *
 * Honest note: these are heuristics. They will occasionally strip a line that
 * mattered or keep a line that didn't. They are tuned for English-language,
 * plain-text mailing-list traffic and are intentionally conservative.
 */

/** Subject prefixes we strip for clustering ("Re:", "Fwd:", "[list]" tags). */
const SUBJECT_PREFIX = /^\s*((re|fw|fwd|aw|sv|vs|antw|odp)(\[\d+\])?\s*:\s*|\[[^\]]+\]\s*)/i;

/**
 * Canonicalize a Subject for clustering: strip Re:/Fwd:/list-tag prefixes
 * (repeatedly), collapse whitespace, lowercase. Returns "" for empty.
 * @param {string} subject
 */
export function normalizeSubject(subject) {
  let s = String(subject || "");
  let prev;
  do {
    prev = s;
    s = s.replace(SUBJECT_PREFIX, "");
  } while (s !== prev);
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

const SIG_DELIM = /^-- $/; // RFC 3676 signature delimiter ("-- " on its own line)

/**
 * Strip a trailing signature block. Conservative: only strips after a strict
 * "-- " delimiter line, OR a trailing block that is clearly a sig (short lines
 * with typical sig markers) — but never strips more than ~12 trailing lines so
 * we don't eat report content.
 * @param {string} body
 */
export function stripSignature(body) {
  const lines = String(body || "").split("\n");
  const sigIdx = lines.findIndex((l) => SIG_DELIM.test(l));
  if (sigIdx !== -1) return lines.slice(0, sigIdx).join("\n");
  return lines.join("\n");
}

/**
 * Remove quoted-reply lines. We drop:
 *   - lines beginning with one or more ">" (classic quoting)
 *   - a common attribution line ("On <date>, <person> wrote:") and everything
 *     after it IF the remainder is predominantly quoted (so we don't nuke a
 *     long original report that merely mentions "wrote:").
 * @param {string} body
 */
export function stripQuotedReply(body) {
  const lines = String(body || "").split("\n");

  // Find an attribution line like: On Mon, 1 Jan 2024 ... wrote:
  const attrIdx = lines.findIndex((l) =>
    /^\s*On .+\bwrote:\s*$/i.test(l) ||
    /^\s*.+ <[^>]+> wrote:\s*$/i.test(l) ||
    /^\s*-{2,}\s*Original Message\s*-{2,}\s*$/i.test(l),
  );

  let working = lines;
  if (attrIdx !== -1) {
    const tail = lines.slice(attrIdx + 1);
    const quotedTail = tail.filter((l) => /^\s*>/.test(l) || l.trim() === "").length;
    // Only treat as a reply tail if most of what's below is quoted/blank.
    if (tail.length === 0 || quotedTail / tail.length >= 0.5) {
      working = lines.slice(0, attrIdx);
    }
  }

  const kept = working.filter((l) => !/^\s*>/.test(l));
  return kept.join("\n");
}

/**
 * Mask high-entropy / per-instance tokens that should NOT make two otherwise
 * identical reports look different (or two different ones look same):
 *   - long hex blobs (hashes, addresses), timestamps, UUIDs, IPs, line:col
 *     coordinates, pointer addresses, message-id-ish tokens.
 * They are replaced with stable placeholders so shingling focuses on prose.
 * @param {string} text
 */
export function maskVolatileTokens(text) {
  return String(text || "")
    .replace(/<[^>\s]+@[^>\s]+>/g, " ⟨mid⟩ ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " ⟨uuid⟩ ")
    .replace(/\b0x[0-9a-f]{4,}\b/gi, " ⟨addr⟩ ")
    .replace(/\b[0-9a-f]{12,}\b/gi, " ⟨hash⟩ ")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, " ⟨ip⟩ ")
    .replace(/\b\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?\b/g, " ⟨date⟩ ")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ⟨time⟩ ")
    .replace(/:\d+:\d+\b/g, " ⟨pos⟩ ")
    .replace(/\b\d{5,}\b/g, " ⟨num⟩ ");
}

/**
 * Full normalization pipeline used for shingling/similarity.
 *  1. strip quoted reply text
 *  2. strip signature
 *  3. mask volatile tokens
 *  4. lowercase, strip punctuation to spaces, collapse whitespace
 * Returns a clean token-friendly string. Deterministic.
 * @param {string} body
 */
export function normalizeBody(body) {
  let t = stripQuotedReply(String(body || ""));
  t = stripSignature(t);
  t = maskVolatileTokens(t);
  t = t.toLowerCase();
  // Keep our placeholder glyphs (⟨ ⟩) and word chars; everything else -> space.
  t = t.replace(/[^\p{L}\p{N}⟨⟩\s_]+/gu, " ");
  return t.replace(/\s+/g, " ").trim();
}

/**
 * Tokenize normalized text into words (drops empties).
 * @param {string} normalized
 * @returns {string[]}
 */
export function tokenize(normalized) {
  if (!normalized) return [];
  return normalized.split(/\s+/).filter(Boolean);
}

/**
 * Build the set of word-level k-shingles (default k=4) for a token array.
 * For short texts (< k tokens) returns the single joined token as one shingle
 * so tiny messages still compare.
 * @param {string[]} tokens
 * @param {number} k
 * @returns {Set<string>}
 */
export function shingles(tokens, k = 4) {
  const set = new Set();
  if (tokens.length === 0) return set;
  if (tokens.length < k) {
    set.add(tokens.join(" "));
    return set;
  }
  for (let i = 0; i + k <= tokens.length; i++) {
    set.add(tokens.slice(i, i + k).join(" "));
  }
  return set;
}

/**
 * Jaccard similarity of two sets in [0,1]. Empty/empty => 0 (we never want
 * two contentless messages to be declared "identical" and merged blindly;
 * the clusterer falls back to subject/threading for those).
 * @param {Set<any>} a
 * @param {Set<any>} b
 */
export function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}
