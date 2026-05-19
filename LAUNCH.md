# LAUNCH — mailing-list-dedupe (listsift)

**DRAFT — operator reviews and posts. Public technical claims are yours to send.**
All claims below are drawn from the reviewed README only. The HN discussion
reference is cited in the README — attribute it correctly. Do not add benchmark
figures or numbers not already in the README.

---

## Show HN title

```
Show HN: listsift – self-hostable dedupe/triage relay for high-volume security mailing lists
```

## Show HN body

```
A few very high-traffic security and bug mailing lists are, in their
maintainers' own public words, becoming "almost entirely unmanageable" under a
flood of mass-duplicated, often-made-up AI bug reports. There is an HN thread
on this exact problem (linked in the README).

AI is good at spotting and grouping duplicates. Mailing-list software has no
built-in duplicate detection. listsift is a small, honest tool you run
yourself that fills exactly that gap: it bundles the near-identical copies of
each report together and hands a maintainer one tidy digest to read.

node bin/listsift.js digest /path/to/list.mbox

The core runs entirely on your machine, the same way every time, and needs no
API key and no network:
- Threading: messages linked by References/In-Reply-To are one issue.
- Near-duplicate clustering: mass-submitted copies (trivially reworded,
  different subjects) collapse into one cluster. All original Message-IDs,
  senders, and dates are preserved.
- Advisory validity ranking: each cluster gets a transparent score from
  visible heuristics (stack traces / CVE refs / repro steps / version pins
  push up; grandiose-but-detail-free, AI-tell, pure boilerplate push down).
  Every contributing signal is printed so a human can see why and overrule it.

It never auto-discards anything. It groups, ranks, and labels. A human
decides. This is enforced in code and tested in test/no-discard.test.js.

An optional Anthropic LLM layer (your own key) sharpens validity scoring
without changing what gets included. Without a key the output is already
complete and usable.

This is an honest scope statement: the realistic universe of "lists big enough
to need this" is small. It is a viable OSS/reputation tool; it is explicitly
weak as a standalone business, and the README says so.

87 tests green from a clean install. No telemetry. MIT.

GitHub: [link]
```

---

## One-paragraph repo description

```
listsift is a self-hosted tool that de-duplicates and triages high-traffic
security and bug mailing lists. It bundles near-identical reports together,
sorts the bundles by a transparent "is this real" score, and emits one digest
for a human to review. It never auto-deletes any report. The core runs
entirely on your machine the same way every time, with no API key or network;
an optional Anthropic AI layer (your own key) sharpens the scoring. Reads
mbox, maildir, or stdin. MIT license.
```

---

## Honest 2-3 line blurb
(For a pinned issue or README TL;DR)

```
listsift is a narrow tool for a small audience: high-volume security and bug
mailing lists. The README is explicit that the realistic universe of lists big
enough to need this is small, and that it is weak as a standalone business.
The validity scores are advisory heuristics — transparent, overruleable by a human,
and never used to auto-discard.
```

---

## Notes for operator before posting

- Replace `<owner>` and `[link]` placeholders with real values once the repo is public.
- The HN discussion reference is cited in the README; include the citation if
  quoting it in replies.
- If published to npm before posting, substitute the real `npx listsift` invocation.
- Do not add precision/recall numbers or duplicate-detection-rate claims —
  the README makes none, and adding them would be unsubstantiated.
- A terminal screenshot of a real digest output (cluster headers, duplicate counts,
  validity scores with contributing signals) is the most useful visual to add
  before posting.
