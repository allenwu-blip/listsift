# listsift — specification

A precise statement of what listsift does, the invariants it guarantees, and
the boundaries it intentionally does not cross.

## Goal

Reduce a high-volume security/bug mailing list's flood of mass-duplicated,
often-hallucinated reports into a triaged digest a human maintainer can act
on — **without ever deciding for them**.

## Inputs

- An **mbox** file (the `From ` separator family; `>From ` mboxrd unquoting
  applied).
- A **maildir** (regular files under `new/` and `cur/`, one message each).
- A **directory** of one-message files.
- A **single message** or an mbox on **stdin** (`-`).

Parsing scope: pragmatic plain-text RFC822. Header unfolding and the common
list headers are handled. **Not** handled: MIME multipart decoding,
base64/quoted-printable bodies, attachments, charset transcoding beyond UTF-8.
Multipart bodies are deduped on raw decoded text.

## Pipeline (deterministic core — pure, no network, no key)

1. **parse** (`src/parse.js`) → `ParsedMessage` { headers, references,
   messageId, subject, from, date, body, raw }.
2. **normalize** (`src/normalize.js`) → strip quoted replies (`>` lines +
   attribution-led predominantly-quoted tails), strip `-- ` signatures, strip
   `Re:`/`Fwd:`/`[list]` subject prefixes, mask volatile tokens
   (hashes/addresses/IPs/dates/times/positions/Message-IDs) so dedupe compares
   prose. Word k-shingles (default k=4) + Jaccard.
3. **cluster** (`src/cluster.js`) → union-find over three link signals (any one
   links; links are transitive):
   - **Threading**: shared Message-ID via `References`/`In-Reply-To`, or a
     direct reply, or a shared ancestor reference. Strongest signal.
   - **Subject + body**: identical normalized subject; a *specific* subject
     (≥ N tokens) needs only light body confirmation, a *generic* subject
     needs strong body similarity.
   - **Body**: word-shingle Jaccard ≥ `--similarity` (default 0.5).
   Output: clusters keyed by the minimum original message index; ordering is
   deterministic and **independent of input order**.
4. **validity** (`src/validity.js`) → an **advisory** score in (0,1) per
   cluster from transparent heuristics. Positive: concrete-evidence markers
   (stack traces, CVE/CWE/GHSA, repro steps, version/commit pins, code/diff,
   file:line). Negative: AI self-reference, grandiose-but-detail-free,
   vague-impact, boilerplate. Multi-word patterns are hard-wrap tolerant.
   Score is clamped into `(0.02, 0.98)` — never absolute certainty.
5. **digest** (`src/digest.js`) → rank by score (ties: larger cluster, then
   id), label (`likely-substantive` ≥ 0.6, `needs-review` ≥ 0.35,
   `low-signal` otherwise), render text or JSON. Ranking is **purely
   presentational**.

## Optional LLM layer (`src/scorer.js`)

- Off unless `--llm` **and** `ANTHROPIC_API_KEY` are both present.
- `Scorer.score(cluster, { heuristic }) -> { score, label?, reasons[] }`.
- `FakeScorer`: deterministic, network-free; the **only** scorer used in
  tests/CI.
- `AnthropicScorer`: thin HTTP call to `https://api.anthropic.com/v1/messages`
  with headers `x-api-key` (from constructor; never hardcoded),
  `anthropic-version: 2023-06-01`. Anthropic only. Not exercised in CI.
- `combineScores(h, llm, w=0.45)`: weighted mean with the deterministic
  heuristic as a floor. Nullish/NaN llm → heuristic alone. Unparseable model
  reply → neutral 0.5 (never a silent 0). Scorer throw → heuristic fallback,
  surfaced in rationale.

## Invariants (enforced + tested)

- **I1 — Nothing is auto-discarded.** Every input message appears in the
  digest exactly once. `Σ cluster.size === input count`. The CLI exits 3
  rather than emit a digest that lost a message. No code path deletes/rejects/
  hides a message by score. Tested incl. an all-zero scorer and a throwing
  scorer. (`test/no-discard.test.js`)
- **I2 — Functional without key/network.** The full pipeline runs and yields a
  complete, byte-stable digest with no `ANTHROPIC_API_KEY` and zero network.
  (`test/deterministic-without-key.test.js`, `test/no-network.test.js`)
- **I3 — Determinism / order-independence.** Same input ⇒ byte-identical
  output; cluster partition is invariant under input reordering.
  (`test/cluster.test.js`)
- **I4 — Anthropic-only, no hardcoded key.** No competing-provider endpoint or
  SDK import in `src/`; no `sk-ant-` literal; the only network host is the
  Anthropic API. (`test/no-network.test.js`)
- **I5 — No false certainty.** Advisory scores are bounded in `(0,1)`; a model
  cannot push a real report to 0 (heuristic floor in the blend).
- **I6 — Verbatim feedback.** Append-only, order-preserving; one corrupt
  record never drops the rest; body stored byte-for-byte.
  (`test/feedback.test.js`)
- **I7 — No silent data mutation / no phone-home.** Original messages are
  preserved verbatim in output; normalization affects only the internal
  comparison copy; the feedback file is local-only.

## Out of scope (parked, by design)

- Payments, accounts, hosted billing, Merchant-of-Record — **no such code in
  this repo.** An optional hosted tier, if it ever exists, is wired separately
  by the operator and is not implied here.
- MIME/multipart/attachment decoding; charset transcoding.
- Non-English boilerplate/quote detection.
- Any automated rejection/closing/deletion of reports.

## Honest framing

This is a narrow OSS/reputation tool for the small set of lists that are
genuinely overwhelmed. No accuracy benchmark is claimed; signals are validated
on a hand-authored fixture. It is weak as a standalone business and is not
presented as one.
