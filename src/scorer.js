/**
 * scorer.js — the OPTIONAL LLM validity-scoring layer.
 *
 * listsift is FULLY FUNCTIONAL WITHOUT THIS. The deterministic pipeline
 * (parse -> normalize -> cluster -> validity heuristics -> digest) needs no
 * key and no network. The LLM layer only *sharpens* the advisory validity
 * score on borderline clusters (e.g. confident-sounding prose with no
 * artifacts). It is OFF unless the operator explicitly enables it with their
 * own key.
 *
 * Scorer contract:
 *   score(cluster, { heuristic }) -> Promise<{ score:number, label?:string,
 *                                              reasons:string[] }>
 *   - score in [0,1]: likelihood the cluster is a substantive, actionable
 *     report. ADVISORY ONLY — it re-ranks the digest, it NEVER discards.
 *
 * HARD RULES (mirrored from the brief, enforced here):
 *   - The real adapter is Anthropic Claude ONLY. Never OpenAI. Never any other
 *     provider. The endpoint and key come from config/env — NEVER hardcoded.
 *   - CI ONLY EVER USES FakeScorer. The real adapter requires the operator's
 *     ANTHROPIC_API_KEY and is never exercised by the test suite (no network,
 *     no key in CI). The *contract* is covered via FakeScorer.
 *   - The LLM is never authoritative and never the sole basis for ranking;
 *     `combineScores` blends it with the deterministic heuristic so a
 *     hallucinating model cannot single-handedly bury a real report at 0.
 *   - PRIVACY: the ONLY network destination this file can ever talk to is the
 *     user-configured Anthropic endpoint, and ONLY when the operator passes a
 *     key. No telemetry. No other host. No phone-home. Ever.
 */

const clamp01 = (x) => (!Number.isFinite(x) ? 0 : x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Deterministic, network-free scorer for tests and for "LLM off" runs.
 * Configure with a fixed `score`/`reasons`, or `scoreFor(cluster)` /
 * `reasonsFor(cluster)` predicates to simulate the model in tests.
 */
export class FakeScorer {
  constructor(opts = {}) {
    this._score = typeof opts.score === "number" ? opts.score : 0.5;
    this._reasons = Array.isArray(opts.reasons) ? opts.reasons : [];
    this._label = typeof opts.label === "string" ? opts.label : undefined;
    this._scoreFor = typeof opts.scoreFor === "function" ? opts.scoreFor : null;
    this._reasonsFor =
      typeof opts.reasonsFor === "function" ? opts.reasonsFor : null;
    this.calls = [];
  }

  async score(cluster, ctx = {}) {
    this.calls.push({ clusterId: cluster?.id, ctx });
    const score = clamp01(
      this._scoreFor ? this._scoreFor(cluster, ctx) : this._score,
    );
    const reasons = this._reasonsFor
      ? this._reasonsFor(cluster, ctx)
      : this._reasons.slice();
    return { score, label: this._label, reasons };
  }
}

/**
 * Build the scoring prompt. Pure + exported so it can be unit-tested and
 * reviewed WITHOUT making any API call. We send only the representative
 * (richest) message of the cluster, truncated — never the whole list.
 *
 * @param {import('./cluster.js').Cluster} cluster
 * @param {{ heuristic?: import('./validity.js').assessCluster }} ctx
 */
export function buildScoringPrompt(cluster, ctx = {}) {
  let best = cluster.members[0];
  let bestLen = -1;
  for (const m of cluster.members) {
    const len = (m.msg.body || "").length;
    if (len > bestLen) {
      bestLen = len;
      best = m;
    }
  }
  const h = ctx.heuristic;
  return [
    "You are helping a maintainer triage a high-volume security/bug mailing",
    "list that is flooded with mass-duplicated, often AI-hallucinated reports.",
    "",
    "Estimate how likely THIS report is a SUBSTANTIVE, ACTIONABLE bug or",
    "vulnerability report a maintainer should spend time on — as opposed to",
    "low-content noise or a confidently-worded but detail-free hallucination.",
    "",
    "CRITICAL: your score only RE-RANKS a human triage queue. It NEVER",
    "discards anything and is NOT authoritative. When unsure, score near 0.5;",
    "do NOT confidently push a plausibly-real report to 0.",
    "",
    `This issue has ${cluster.size} near-duplicate message(s) collapsed.`,
    h
      ? `Local heuristic prior: score=${h.score.toFixed(2)} label=${h.label}; signals=${JSON.stringify(h.signals)}.`
      : "",
    "",
    "=== REPRESENTATIVE MESSAGE ===",
    `Subject: ${best.msg.subject || "(none)"}`,
    `From: ${best.msg.from || "(none)"}`,
    "Body (truncated):",
    String(best.msg.body || "(empty)").slice(0, 8000),
    "",
    'Respond with ONLY a compact JSON object:',
    '{"score": <0..1 float>, "label": "likely-substantive"|"needs-review"|"low-signal", "reasons": ["short reason", ...]}',
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/**
 * Parse the model's JSON reply defensively. Exported + pure so it is
 * unit-test friendly with no network. On garbage it returns a NEUTRAL 0.5 so
 * a flaky/hallucinating model can never silently zero-out (bury) a report.
 * @param {string} text
 */
export function parseScorerResponse(text) {
  const match = String(text).match(/\{[\s\S]*\}/);
  if (!match) return { score: 0.5, reasons: ["unparseable model reply — neutral fallback"] };
  try {
    const obj = JSON.parse(match[0]);
    const score = Number.isFinite(Number(obj.score)) ? clamp01(Number(obj.score)) : 0.5;
    return {
      score,
      label: typeof obj.label === "string" ? obj.label : undefined,
      reasons: Array.isArray(obj.reasons) ? obj.reasons.map(String).slice(0, 8) : [],
    };
  } catch {
    return { score: 0.5, reasons: ["invalid JSON from model — neutral fallback"] };
  }
}

/**
 * Real adapter — calls the Anthropic Messages API. NOT used in CI.
 *
 * Anthropic ONLY. Key is supplied by the caller (wired from ANTHROPIC_API_KEY
 * by the CLI) — never read implicitly, never hardcoded. The endpoint is
 * overridable for self-hosted proxies but defaults to api.anthropic.com and
 * is the ONLY network destination.
 *
 * Limitation (documented in README): requires the operator's own key; without
 * it listsift runs deterministic-heuristic-only. This adapter is deliberately
 * thin and is not covered by automated tests because that would require a live
 * key and network; the scoring *contract* is covered via FakeScorer.
 */
export class AnthropicScorer {
  constructor(opts = {}) {
    this.apiKey = opts.apiKey || "";
    // Default to a capable, cost-reasonable model; overridable via --model.
    this.model = opts.model || "claude-sonnet-4-5";
    this.maxTokens = opts.maxTokens || 512;
    this.baseURL = opts.baseURL || "https://api.anthropic.com";
    this._fetch = opts.fetch || globalThis.fetch;
  }

  async score(cluster, ctx = {}) {
    if (!this.apiKey) {
      throw new Error(
        "listsift: ANTHROPIC_API_KEY is not set — cannot run the optional LLM " +
          "layer. Run without --llm for deterministic-heuristic-only triage " +
          "(fully functional), or set ANTHROPIC_API_KEY to enable it.",
      );
    }
    if (typeof this._fetch !== "function") {
      throw new Error(
        "listsift: global fetch unavailable (Node 20+ required for the LLM layer).",
      );
    }
    const prompt = buildScoringPrompt(cluster, ctx);
    const res = await this._fetch(`${this.baseURL}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: this.maxTokens,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `listsift: Anthropic API error ${res.status}: ${String(detail).slice(0, 300)}`,
      );
    }
    const data = await res.json();
    const textBlock =
      data &&
      Array.isArray(data.content) &&
      data.content.find((b) => b && b.type === "text");
    return parseScorerResponse(textBlock ? textBlock.text : "");
  }
}

/**
 * Blend the deterministic heuristic score with the (optional) LLM score.
 *
 * SAFETY DESIGN: the blend is a weighted mean, so even a model that returns 0
 * cannot push the final rank to 0 on its own — the heuristic floor still
 * counts. Default weight leans on the deterministic signal; the LLM nudges.
 * This is intentional: an over-confident hallucinating model must not be able
 * to single-handedly bury a real vuln report.
 *
 * @param {number} heuristicScore  in [0,1]
 * @param {number|null|undefined} llmScore  in [0,1], or nullish if LLM was off
 * @param {number} [llmWeight=0.45]
 * @returns {number} blended score in [0,1]
 */
export function combineScores(heuristicScore, llmScore, llmWeight = 0.45) {
  const h = clamp01(heuristicScore);
  if (llmScore == null || !Number.isFinite(Number(llmScore))) return h;
  const w = clamp01(llmWeight);
  return clamp01(h * (1 - w) + clamp01(Number(llmScore)) * w);
}
