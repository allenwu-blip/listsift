# Reporting a misfire

`listsift` is a heuristic tool for a narrow problem and it **will** get
clustering or ranking wrong sometimes — two unrelated reports merged into one
cluster (false merge), obvious duplicates not collapsed (missed duplicate), or
a real/serious report ranked low (it is still in the digest, just buried).
Reporting misfires is the single most useful thing you can do to make it
better.

## The one-line, zero-friction way

Add the **`listsift-feedback`** label to a related issue. Maintainers adopting
listsift: create that label once. (Or, locally, append a verbatim record with
`listsift feedback <kind> "<your blunt text>"` — it writes to
`FEEDBACK.local.ndjson`, which is local-only and never transmitted.)

## The structured way

Open a **"listsift misfire / feedback report"** issue
(`.github/ISSUE_TEMPLATE/listsift-misfire.yml`). It asks for the misfire type,
the messages/IDs involved, and what happened in your own words.

> Do **not** paste sensitive or embargoed vulnerability details into a public
> issue. Describe the *clustering/ranking* problem; redact the vuln itself.

## The verbatim guarantee

Whatever you write is **captured and read exactly as written** — no
summarization, no paraphrasing, no "cleaning up". Tuning a dedupe/triage
heuristic on second-hand paraphrases corrupts the signal, so the raw text is
the artifact. This mirrors the same verbatim-at-capture contract implemented
in [`src/feedback.js`](src/feedback.js) (and tested in
[`test/feedback.test.js`](test/feedback.test.js)): append-only,
order-preserving, and a single corrupt record never drops the rest.

## A reminder about what listsift does NOT do

listsift **never auto-discards a message.** Every input message appears in the
digest — grouped and ranked, never deleted. If you believe a message was
dropped entirely (did not appear in the digest at all), that is a correctness
bug, not a tuning issue — please say so explicitly and loudly. The CLI is
designed to refuse to emit a digest that lost a message, so a real
"dropped message" report is high priority.

## What helps most

- The Message-IDs / subjects of the messages involved.
- The relevant section of the digest it produced.
- Your blunt opinion on *why* it was wrong.
- Your invocation if non-default (`--similarity`, `--shingle-k`, whether
  `--llm` was on, version).
