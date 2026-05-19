# Usage examples

All examples are local-only and need no API key. They assume `npm ci` has been
run in the repo root.

## 1. One-off triage of an archived mbox

```bash
node bin/listsift.js digest ./list-archive.mbox
```

Produces a ranked, human-readable digest: clusters of near-duplicate reports
(with "N duplicates collapsed"), most-likely-substantive first, low-signal
last — **every message preserved**.

## 2. Maildir (e.g. a list mirror fetched with getmail/fetchmail)

```bash
node bin/listsift.js digest ~/Maildir/lists.security
```

`new/` and `cur/` are read; each file is one message.

## 3. Pipe from a tool / cron, machine-readable output

```bash
cat /var/spool/mail/seclist | node bin/listsift.js digest - --json > digest.json
```

`digest.json` has `totalMessages`, `totalClusters`, `duplicatesCollapsed`,
`llmUsed`, and `entries[]` (each with `rank`, `score`, `label`, `rationale`,
and every member message's Message-ID/from/date — nothing omitted).

## 4. Stricter or looser near-duplicate merging

```bash
# Stricter: only very-similar bodies merge (fewer false merges, more clusters)
node bin/listsift.js digest list.mbox --similarity 0.7

# Looser: catch more reworded duplicates (risk: more false merges)
node bin/listsift.js digest list.mbox --similarity 0.4
```

Start strict, inspect the digest, loosen only if true duplicates are slipping
through. Report misfires (see ../FEEDBACK.md).

## 5. Optional: sharpen ranking with the LLM layer (your own key)

```bash
export ANTHROPIC_API_KEY=sk-ant-...
node bin/listsift.js digest list.mbox --llm
# pick a cheaper/faster model if you like:
node bin/listsift.js digest list.mbox --llm --model claude-sonnet-4-5
```

Off by default. Re-ranks only — never discards. Only the representative
message of each cluster is sent, truncated, only to Anthropic.

## 6. Self-hosted "relay" sketch (digest a list periodically)

listsift is a CLI, not a daemon — the simplest honest deployment is a cron job
that turns a fetched mailbox into a digest a maintainer reads. Example
(adjust paths; this calls no network unless you add `--llm`):

```sh
#!/bin/sh
# /etc/periodic/daily/listsift-digest  (example only)
set -e
MBOX=/var/spool/listsift/seclist.mbox          # populated by your MDA/fetchmail
OUT=/var/spool/listsift/digest-$(date +%F).txt
node /opt/listsift/bin/listsift.js digest "$MBOX" > "$OUT"
# then: mail "$OUT" to the triage owner, or drop it in a reviewed folder.
```

There is intentionally no built-in mailer, scheduler, or hosted service —
listsift does one thing (dedupe + rank + digest) and leaves delivery/policy to
the maintainer, who is the one who decides what to do with each report.

## 7. Recording feedback on a misfire (verbatim, local-only)

```bash
node bin/listsift.js feedback false-merge \
  "Cluster 3 merged a libfoo heap-overflow with an unrelated libbar build failure"
# -> appended verbatim to ./FEEDBACK.local.ndjson (never transmitted anywhere)
```
