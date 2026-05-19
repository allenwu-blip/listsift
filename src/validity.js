/**
 * validity.js — deterministic, advisory validity heuristics.
 *
 * Produces a score in [0,1] estimating how likely a cluster is a SUBSTANTIVE,
 * ACTIONABLE bug/vuln report — as opposed to low-content noise or the kind of
 * confidently-worded, detail-free output typical of hallucinated AI reports.
 *
 * READ THIS, IT IS LOAD-BEARING:
 *   - This score is ADVISORY. It is NEVER authoritative.
 *   - It is used ONLY to RANK clusters in the digest. A low score buries a
 *     report lower in the human's queue; it NEVER removes it.
 *   - listsift NEVER auto-discards anything. A hallucinated "this is invalid"
 *     score silently dropping a real vuln report would be catastrophic for a
 *     security list, so "discard" is simply not a code path that exists.
 *   - These are weak, transparent heuristics — NOT a classifier, NO trained
 *     model, NO benchmarked accuracy. Each contributing signal is reported so
 *     a human can see *why* and overrule it instantly.
 *
 * Pure + deterministic + dependency-free. NO NETWORK.
 */

import { normalizeBody, tokenize } from "./normalize.js";

/**
 * Anti-false-certainty bounds. A heuristic MUST NOT express absolute
 * certainty in either direction:
 *   - a 0.0 ("definitely invalid") could bury a real vuln report behind a
 *     veneer of false certainty — catastrophic for a security list;
 *   - a 1.0 ("definitely valid") over-claims for a transparent heuristic.
 * So every advisory score is clamped into (0,1): the worst a report can look
 * is "very low signal — a human should still glance at it", never
 * "conclusively garbage". This is a deliberate, documented design choice.
 */
const SCORE_FLOOR = 0.02;
const SCORE_CEIL = 0.98;

const clamp01 = (x) => (!Number.isFinite(x) ? 0 : x < 0 ? 0 : x > 1 ? 1 : x);

/** Clamp into the anti-false-certainty band (never exactly 0 or 1). */
const clampAdvisory = (x) => {
  const v = clamp01(x);
  return v < SCORE_FLOOR ? SCORE_FLOOR : v > SCORE_CEIL ? SCORE_CEIL : v;
};

/**
 * Concrete-evidence markers that genuine bug/vuln reports tend to contain:
 * stack traces, code, CVE/CWE refs, repro steps, version/commit pins, etc.
 * Presence is a positive signal; absence is NOT proof of invalidity.
 */
// NOTE: mailing-list bodies are hard-wrapped (~72 cols), so multi-word
// phrases routinely span a newline. Every phrase pattern uses \s+ (which
// includes \n) between words rather than a literal space.
const EVIDENCE_PATTERNS = [
  { name: "stack-trace", re: /\b(at\s+[\w$.]+\([^)]*\)|Traceback\s+\(most\s+recent\s+call\s+last\)|segfault|SIGSEGV|panic:|0x[0-9a-fA-F]{6,})\b/ },
  { name: "code-or-diff", re: /(^|\n)\s*(diff\s+--git|@@ -\d|[-+]{3} [ab]\/|#include|def \w+\(|function \w+\(|\w+::\w+\()/ },
  { name: "cve-cwe-ref", re: /\b(CVE-\d{4}-\d{3,}|CWE-\d+|GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4})\b/i },
  { name: "version-or-commit", re: /\b(v?\d+\.\d+\.\d+([.-]\w+)?|commit\s+[0-9a-f]{7,40}|kernel\s+\d|\b[0-9a-f]{12,40}\b)\b/ },
  { name: "repro-steps", re: /(steps\s+to\s+reproduce|reproduc(e|tion|er)|to\s+trigger|minimal\s+example|poc\b|proof[\s-]?of[\s-]?concept|how\s+to\s+reproduce)/i },
  { name: "file-line-ref", re: /[\w./-]+\.(c|h|cpp|cc|rs|go|py|js|ts|java|rb)\b(:\d+)?/ },
  { name: "log-or-config", re: /(^|\n)\s*(\[\s*\d|\w+\s*=\s*\S|\$ |# )/ },
];

/**
 * Signals that correlate with low-value / likely-hallucinated AI submissions:
 * grandiose certainty with no specifics, "as an AI" tells, pure prose with no
 * artifacts, generic security-sounding filler. NONE of these auto-discard.
 */
const SUSPECT_PATTERNS = [
  { name: "ai-self-reference", re: /\b(as\s+an\s+ai\s+language\s+model|i\s+am\s+an\s+ai|generated\s+by\s+(chatgpt|gpt|an\s+ai|claude|gemini)|this\s+report\s+was\s+(auto|ai)[-\s]generated)\b/i },
  { name: "grandiose-no-detail", re: /\b(critical\s+(severity\s+)?vulnerability|severe\s+security\s+(flaw|issue)|major\s+exploit|catastrophic)\b/i },
  { name: "vague-impact", re: /\b(could\s+(potentially|possibly)\s+(allow|lead\s+to)|may\s+(be|allow)|might\s+(be|allow)|in\s+(some|certain)\s+(cases|scenarios))\b/i },
  { name: "boilerplate-intro", re: /\b(i\s+hope\s+this\s+(message|email)\s+finds\s+you\s+well|i\s+am\s+writing\s+to\s+(report|inform)|thank\s+you\s+for\s+your\s+attention\s+to\s+this\s+matter)\b/i },
];

/**
 * Compute an advisory validity assessment for a single cluster.
 *
 * @param {import('./cluster.js').Cluster} cluster
 * @returns {{
 *   score: number,
 *   label: 'likely-substantive'|'needs-review'|'low-signal',
 *   signals: { positive: string[], suspect: string[] },
 *   rationale: string[]
 * }}
 */
export function assessCluster(cluster) {
  // Use the richest member (longest normalized body) as the representative:
  // mass-dupes vary in trim; judge the issue by its best-stated instance.
  let best = cluster.members[0];
  let bestLen = -1;
  for (const m of cluster.members) {
    const len = (m.msg.body || "").length;
    if (len > bestLen) {
      bestLen = len;
      best = m;
    }
  }
  const rawBody = best.msg.body || "";
  const normTokens = tokenize(normalizeBody(rawBody));
  const positive = [];
  const suspect = [];
  const rationale = [];

  for (const p of EVIDENCE_PATTERNS) if (p.re.test(rawBody)) positive.push(p.name);
  for (const s of SUSPECT_PATTERNS) if (s.re.test(rawBody)) suspect.push(s.name);

  // Base score from concrete-evidence density (more independent kinds of
  // evidence -> higher confidence it's a real, actionable report).
  let score = 0.35; // neutral-ish prior: unknown until we see evidence
  score += Math.min(positive.length, 5) * 0.13;
  rationale.push(
    positive.length
      ? `+${positive.length} concrete-evidence signal(s): ${positive.join(", ")}`
      : "no concrete-evidence signals (no trace/code/CVE/repro/versions found)",
  );

  // Substance by length: extremely short bodies carry little actionable info.
  if (normTokens.length < 12) {
    score -= 0.15;
    rationale.push(`very short body (${normTokens.length} content tokens)`);
  } else if (normTokens.length > 60) {
    score += 0.05;
    rationale.push(`substantive length (${normTokens.length} content tokens)`);
  }

  // Suspect markers nudge DOWN (rank lower) — never to zero, never discard.
  if (suspect.length) {
    score -= Math.min(suspect.length, 4) * 0.1;
    rationale.push(`-${suspect.length} suspect marker(s): ${suspect.join(", ")}`);
  }

  // A grandiose claim with ZERO concrete evidence is the classic
  // hallucinated-report shape: down-rank, but still surfaced for a human.
  if (suspect.includes("grandiose-no-detail") && positive.length === 0) {
    score -= 0.12;
    rationale.push("grandiose severity claim with no supporting evidence (down-ranked, NOT discarded)");
  }

  // Many independent duplicates of the SAME issue is weak corroboration that
  // something real is being hit (people pile on real breakage). Small bump.
  if (cluster.size >= 3) {
    score += 0.05;
    rationale.push(`${cluster.size} messages cluster on this issue (mild corroboration)`);
  }

  const rawScore = clamp01(score);
  score = clampAdvisory(rawScore);
  if (score !== rawScore) {
    // The heuristic wanted to go to 0 (or 1). We deliberately refuse to
    // express absolute certainty — a human still decides.
    rationale.push(
      `score floored to ${score} (a heuristic never claims a report is ` +
        `conclusively invalid — a human maintainer still triages it)`,
    );
  }
  const label =
    score >= 0.6 ? "likely-substantive" : score >= 0.35 ? "needs-review" : "low-signal";

  return { score, label, signals: { positive, suspect }, rationale };
}
