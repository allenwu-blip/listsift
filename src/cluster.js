/**
 * cluster.js — deterministic near-duplicate clustering.
 *
 * A "cluster" is a group of messages that are very likely the SAME underlying
 * report (mass-duplicated submissions, or a thread about one issue). We never
 * delete anything: clustering only groups; the digest later represents every
 * message. (See digest.js + the "nothing auto-discarded" invariant.)
 *
 * Signals combined (any one links two messages; links are transitive via
 * union-find):
 *   1. THREADING — they share a Message-ID via References/In-Reply-To, or one
 *      replies to the other. Strongest signal: a real reply chain is one issue.
 *   2. SUBJECT — identical normalized subject (Re:/Fwd:/[list] stripped) AND a
 *      non-trivial body similarity OR identical normalized subject that is
 *      "specific" (long enough to not be a generic catch-all).
 *   3. BODY — Jaccard of word-shingles >= `similarity` threshold (default 0.5).
 *
 * Pure + deterministic + dependency-free. Output ordering is stable and does
 * NOT depend on input ordering (clusters keyed by the min original index).
 * NO NETWORK.
 */

import {
  normalizeSubject,
  normalizeBody,
  tokenize,
  shingles,
  jaccard,
} from "./normalize.js";

/**
 * @typedef {import('./parse.js').ParsedMessage} ParsedMessage
 *
 * @typedef {Object} Prepared
 * @property {number} index           Original 0-based position in the input.
 * @property {ParsedMessage} msg
 * @property {string} normSubject
 * @property {Set<string>} shingleSet
 * @property {number} tokenCount
 *
 * @typedef {Object} Cluster
 * @property {number} id              Stable id = min original index in cluster.
 * @property {Prepared[]} members     All messages in the cluster (>=1).
 * @property {number} size
 * @property {number} duplicatesCollapsed  size - 1 (how many were folded in).
 *
 * @typedef {Object} ClusterOptions
 * @property {number} [similarity=0.5]   Body Jaccard threshold to link.
 * @property {number} [shingleK=4]       Shingle size.
 * @property {number} [specificSubjectTokens=4]  Min tokens for a subject to be
 *   trusted as a same-issue signal on its own (with light body confirmation).
 */

class UnionFind {
  constructor(n) {
    this.p = Array.from({ length: n }, (_, i) => i);
    this.r = new Array(n).fill(0);
  }
  find(x) {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]];
      x = this.p[x];
    }
    return x;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (this.r[ra] < this.r[rb]) this.p[ra] = rb;
    else if (this.r[ra] > this.r[rb]) this.p[rb] = ra;
    else {
      this.p[rb] = ra;
      this.r[ra]++;
    }
  }
}

/**
 * Precompute per-message structures used by the clusterer.
 * @param {ParsedMessage[]} messages
 * @param {ClusterOptions} [opts]
 * @returns {Prepared[]}
 */
export function prepare(messages, opts = {}) {
  const k = opts.shingleK ?? 4;
  return messages.map((msg, index) => {
    const normSubject = normalizeSubject(msg.subject);
    const tokens = tokenize(normalizeBody(msg.body));
    return {
      index,
      msg,
      normSubject,
      shingleSet: shingles(tokens, k),
      tokenCount: tokens.length,
    };
  });
}

/**
 * Decide whether two prepared messages refer to the same underlying issue.
 * Exported + pure so the linking rule is independently unit-testable.
 * @param {Prepared} a
 * @param {Prepared} b
 * @param {Required<ClusterOptions>} cfg
 * @returns {{linked:boolean, reason:string, score:number}}
 */
export function shouldLink(a, b, cfg) {
  // 1. THREADING — explicit reply relationship.
  const aId = a.msg.messageId;
  const bId = b.msg.messageId;
  if (aId && b.msg.references.includes(aId))
    return { linked: true, reason: "threading:in-reply-to", score: 1 };
  if (bId && a.msg.references.includes(bId))
    return { linked: true, reason: "threading:in-reply-to", score: 1 };
  if (aId && bId && aId === bId)
    return { linked: true, reason: "threading:same-message-id", score: 1 };
  // Shared ancestor reference (same thread root).
  if (a.msg.references.length && b.msg.references.length) {
    const setB = new Set(b.msg.references);
    if (a.msg.references.some((r) => setB.has(r)))
      return { linked: true, reason: "threading:shared-reference", score: 1 };
  }

  const sim = jaccard(a.shingleSet, b.shingleSet);

  // 2. SUBJECT + light body confirmation.
  if (
    a.normSubject &&
    a.normSubject === b.normSubject &&
    a.normSubject.length > 0
  ) {
    const subjTokens = a.normSubject.split(" ").filter(Boolean).length;
    // A very specific identical subject is a strong same-issue signal even
    // with modest body overlap (mass-dupes often vary boilerplate wording).
    if (subjTokens >= cfg.specificSubjectTokens && sim >= cfg.similarity * 0.5)
      return { linked: true, reason: "subject+body", score: sim };
    // Generic subject ("build fails"): require real body similarity.
    if (sim >= cfg.similarity)
      return { linked: true, reason: "subject+strong-body", score: sim };
  }

  // 3. BODY only — high textual overlap regardless of subject.
  if (sim >= cfg.similarity)
    return { linked: true, reason: "body", score: sim };

  return { linked: false, reason: "", score: sim };
}

/**
 * Cluster an array of parsed messages into near-duplicate groups.
 *
 * GUARANTEE: every input message appears in exactly one returned cluster.
 * `sum(cluster.size) === messages.length`. Nothing is dropped, ever.
 *
 * @param {ParsedMessage[]} messages
 * @param {ClusterOptions} [opts]
 * @returns {Cluster[]} clusters sorted by id (min original index) ascending.
 */
export function clusterMessages(messages, opts = {}) {
  const cfg = {
    similarity: opts.similarity ?? 0.5,
    shingleK: opts.shingleK ?? 4,
    specificSubjectTokens: opts.specificSubjectTokens ?? 4,
  };
  const prepared = prepare(messages, cfg);
  const n = prepared.length;
  const uf = new UnionFind(n);

  // Bucket by normalized subject first to avoid an unconditional O(n^2) over
  // the whole corpus; cross-subject links still happen via a body-similarity
  // pass restricted to a lightweight signature (shared rare-ish shingles).
  // Correctness does not depend on the buckets — within each candidate set we
  // do an exact pairwise check; the buckets only bound the work.
  // Messages with an EMPTY normalized subject are intentionally NOT bucketed
  // together: an empty subject is not a similarity signal, and bucketing them
  // would (a) do pointless O(k^2) work and (b) risk the subject-equality rule
  // firing on "" === "". They still cluster via the threading and body passes.
  const bySubject = new Map();
  for (const p of prepared) {
    const key = p.normSubject;
    if (!key) continue;
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(p);
  }

  // (a) Pairwise within identical-subject buckets.
  for (const group of bySubject.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (shouldLink(group[i], group[j], cfg).linked)
          uf.union(group[i].index, group[j].index);
      }
    }
  }

  // (b) Threading + cross-subject body similarity. We index messages by each
  // shingle and only compare pairs that share at least one shingle (a
  // necessary condition for Jaccard >= threshold>0). This keeps it tractable
  // on big lists while remaining exact for the pairs that could possibly link.
  const byShingle = new Map();
  for (const p of prepared) {
    for (const sh of p.shingleSet) {
      if (!byShingle.has(sh)) byShingle.set(sh, []);
      byShingle.get(sh).push(p.index);
    }
  }
  const checked = new Set();
  const considerPair = (i, j) => {
    if (i === j) return;
    const key = i < j ? i * n + j : j * n + i;
    if (checked.has(key)) return;
    checked.add(key);
    if (uf.find(i) === uf.find(j)) return;
    if (shouldLink(prepared[i], prepared[j], cfg).linked) uf.union(i, j);
  };
  for (const idxs of byShingle.values()) {
    // Cap fan-out per shingle: extremely common shingles (e.g. a shared
    // template line) would otherwise create a quadratic blow-up. We still
    // compare every message to the lowest-index member sharing the shingle,
    // which transitively connects true duplicates via union-find.
    if (idxs.length > 64) {
      const anchor = idxs[0];
      for (let t = 1; t < idxs.length; t++) considerPair(anchor, idxs[t]);
    } else {
      for (let a = 0; a < idxs.length; a++)
        for (let b = a + 1; b < idxs.length; b++)
          considerPair(idxs[a], idxs[b]);
    }
  }
  // (c) Threading links even when there is zero shingle overlap (e.g. a short
  // "+1, same here" reply). Compare every message against thread relatives.
  const byMid = new Map();
  for (const p of prepared) if (p.msg.messageId) byMid.set(p.msg.messageId, p.index);
  for (const p of prepared) {
    for (const ref of p.msg.references) {
      if (byMid.has(ref)) uf.union(p.index, byMid.get(ref));
    }
  }

  // Materialize clusters keyed by representative (min original index).
  const byRoot = new Map();
  for (const p of prepared) {
    const root = uf.find(p.index);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(p);
  }
  const clusters = [];
  for (const members of byRoot.values()) {
    members.sort((x, y) => x.index - y.index);
    const id = members[0].index;
    clusters.push({
      id,
      members,
      size: members.length,
      duplicatesCollapsed: members.length - 1,
    });
  }
  clusters.sort((a, b) => a.id - b.id);
  return clusters;
}
