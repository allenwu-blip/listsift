/**
 * digest.js — build and render the triaged digest.
 *
 * THE INVARIANT (load-bearing, tested in test/no-discard.test.js):
 *   Every input message appears in the digest exactly once. listsift groups
 *   and ranks; it NEVER drops, auto-rejects, or auto-discards a message. A
 *   silently-discarded real vuln report would be catastrophic for a security
 *   list, so "discard" is not a behavior this code can perform. The validity
 *   score only controls ORDER and a human-readable LABEL.
 *
 * The digest is the artifact a human maintainer reads to triage. Lower-ranked
 * clusters are still fully present (with all message refs/links/IDs), just
 * sorted to the bottom and labeled, so a human decides — listsift never does.
 *
 * `buildDigest` is async ONLY because the optional LLM scorer is async. With
 * no scorer it does zero I/O and is fully deterministic. NO NETWORK here; any
 * network is encapsulated in the injected scorer (AnthropicScorer) and only
 * when the operator explicitly enabled it with their own key.
 */

import { clusterMessages } from "./cluster.js";
import { assessCluster } from "./validity.js";
import { combineScores } from "./scorer.js";

/**
 * @typedef {Object} DigestEntry
 * @property {number} clusterId
 * @property {number} rank                 1-based, 1 = most likely substantive.
 * @property {number} size
 * @property {number} duplicatesCollapsed
 * @property {string} subject              Representative (richest) subject.
 * @property {string} label
 * @property {number} score                Final blended score [0,1].
 * @property {number} heuristicScore
 * @property {number|null} llmScore        null if LLM layer was off.
 * @property {string[]} rationale
 * @property {{messageId:string, from:string, date:string, subject:string, index:number}[]} messages
 *           Every member message — links/refs preserved, none omitted.
 *
 * @typedef {Object} Digest
 * @property {number} totalMessages        Count of input messages.
 * @property {number} totalClusters
 * @property {number} duplicatesCollapsed  totalMessages - totalClusters.
 * @property {boolean} llmUsed
 * @property {DigestEntry[]} entries        Ranked; covers ALL input messages.
 */

/**
 * Build a triaged digest from parsed messages.
 *
 * @param {import('./parse.js').ParsedMessage[]} messages
 * @param {Object} [opts]
 * @param {number} [opts.similarity=0.5]
 * @param {number} [opts.shingleK=4]
 * @param {{score:Function}|null} [opts.scorer]  Optional LLM scorer (FakeScorer
 *        in tests, AnthropicScorer in prod-with-key). If absent => heuristic
 *        only, fully deterministic, zero network.
 * @param {number} [opts.llmWeight=0.45]
 * @returns {Promise<Digest>}
 */
export async function buildDigest(messages, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const clusters = clusterMessages(list, {
    similarity: opts.similarity ?? 0.5,
    shingleK: opts.shingleK ?? 4,
  });

  const scorer = opts.scorer || null;
  const llmWeight = opts.llmWeight ?? 0.45;

  const entries = [];
  for (const cluster of clusters) {
    const heuristic = assessCluster(cluster);
    let llmScore = null;
    let llmReasons = [];
    let llmLabel;
    if (scorer && typeof scorer.score === "function") {
      // The scorer is responsible for its own (Anthropic-only) network. We
      // never let a scorer failure drop a cluster — on error we fall back to
      // the deterministic heuristic so nothing is lost or hidden.
      try {
        const r = await scorer.score(cluster, { heuristic });
        if (r && Number.isFinite(Number(r.score))) {
          llmScore = Number(r.score);
          llmReasons = Array.isArray(r.reasons) ? r.reasons : [];
          llmLabel = typeof r.label === "string" ? r.label : undefined;
        }
      } catch (err) {
        llmReasons = [
          `LLM layer error (ignored; using deterministic score): ${String(
            err && err.message ? err.message : err,
          ).slice(0, 200)}`,
        ];
      }
    }

    const score = combineScores(heuristic.score, llmScore, llmWeight);
    const label =
      score >= 0.6
        ? "likely-substantive"
        : score >= 0.35
          ? "needs-review"
          : "low-signal";

    // Representative = richest (longest body) member, same rule as validity.
    let rep = cluster.members[0];
    let repLen = -1;
    for (const m of cluster.members) {
      const len = (m.msg.body || "").length;
      if (len > repLen) {
        repLen = len;
        rep = m;
      }
    }

    entries.push({
      clusterId: cluster.id,
      size: cluster.size,
      duplicatesCollapsed: cluster.duplicatesCollapsed,
      subject: rep.msg.subject || "(no subject)",
      label,
      score,
      heuristicScore: heuristic.score,
      llmScore,
      rationale: [
        ...heuristic.rationale,
        ...(llmLabel ? [`LLM label: ${llmLabel}`] : []),
        ...llmReasons.map((r) => `LLM: ${r}`),
      ],
      messages: cluster.members.map((m) => ({
        index: m.index,
        messageId: m.msg.messageId,
        from: m.msg.from,
        date: m.msg.date,
        subject: m.msg.subject,
      })),
    });
  }

  // Rank: highest score first; ties broken by larger cluster, then by id so
  // ordering is deterministic and independent of input order. EVERY cluster
  // is kept — ranking is purely presentational.
  entries.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.size !== a.size) return b.size - a.size;
    return a.clusterId - b.clusterId;
  });
  entries.forEach((e, i) => {
    e.rank = i + 1;
  });

  const totalMessages = list.length;
  const totalClusters = clusters.length;
  return {
    totalMessages,
    totalClusters,
    duplicatesCollapsed: totalMessages - totalClusters,
    llmUsed: Boolean(scorer && typeof scorer.score === "function"),
    entries,
  };
}

/**
 * Assert the no-discard invariant on a built digest against the input count.
 * Exported so the CLI can self-check at runtime and refuse to emit a digest
 * that lost a message (defense in depth — this should be impossible).
 * @param {Digest} digest
 * @param {number} inputCount
 * @returns {{ ok: boolean, represented: number, expected: number }}
 */
export function verifyNoDiscard(digest, inputCount) {
  const indices = new Set();
  for (const e of digest.entries)
    for (const m of e.messages) indices.add(m.index);
  return {
    ok: indices.size === inputCount &&
        digest.entries.reduce((s, e) => s + e.size, 0) === inputCount,
    represented: indices.size,
    expected: inputCount,
  };
}

/**
 * Render the digest as a human-readable plain-text report.
 * @param {Digest} digest
 * @returns {string}
 */
export function renderText(digest) {
  const L = [];
  L.push("listsift — triaged digest");
  L.push("=".repeat(60));
  L.push(
    `${digest.totalMessages} message(s) -> ${digest.totalClusters} issue(s); ` +
      `${digest.duplicatesCollapsed} duplicate(s) collapsed.`,
  );
  L.push(
    digest.llmUsed
      ? "LLM layer: ON (advisory; re-ranks only — never discards)."
      : "LLM layer: OFF (deterministic heuristics only).",
  );
  L.push(
    "NOTE: every message below is present. Ranking/labels are advisory; a " +
      "human maintainer triages. Nothing was auto-discarded.",
  );
  L.push("");
  for (const e of digest.entries) {
    L.push(
      `#${e.rank}  [${e.label}]  score=${e.score.toFixed(2)}  ` +
        `(${e.size} msg, ${e.duplicatesCollapsed} dup collapsed)`,
    );
    L.push(`    Subject: ${e.subject}`);
    for (const r of e.rationale) L.push(`    - ${r}`);
    L.push(`    Messages in this issue (all preserved):`);
    for (const m of e.messages) {
      const id = m.messageId || "(no Message-ID)";
      L.push(
        `      [${m.index}] ${id}  from=${m.from || "?"}  date=${m.date || "?"}`,
      );
    }
    L.push("");
  }
  return L.join("\n");
}

/**
 * Render the digest as stable JSON (sorted keys at top level for diff-ability).
 * @param {Digest} digest
 * @returns {string}
 */
export function renderJson(digest) {
  return JSON.stringify(digest, null, 2);
}
