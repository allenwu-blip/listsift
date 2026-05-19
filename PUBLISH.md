# PUBLISH — mailing-list-dedupe / listsift (Allen-only owner gates)

Built & independently reviewed: real Node 20 command-line tool, 87 tests green from a clean install (no-network, no-discard, deterministic-without-key, cluster, normalize, and validity tests all pass), fully usable with no API key or network, never auto-deletes any report (enforced in code and tested), optional Anthropic AI layer for sharper "is this real" scoring (user's own key). **AI never does the steps below — they are identity/publish, only you.**

## Gate 1 — Publish the free CLI (drives adoption; $0 cost)

1. Create a **public GitHub repo** under your account/org (e.g. `<owner>/listsift`).
2. In `products/mailing-list-dedupe/package.json`: set `"private": false` (required before `npm publish`; the `npx` path works regardless, but the registry refuses while private).
3. Replace every `<OWNER>` placeholder in `README.md` with your real GitHub owner handle.
4. Push the `products/mailing-list-dedupe/` contents to that repo root; tag a release (`v0` + a SHA-pinned tag); create a GitHub Release.
5. Create label **`listsift-feedback`** in that repo (the primary channel where real user reports come in, stored word-for-word, for this bet).
6. Publish to npm for true `npx listsift` support: `npm publish --access public`.

→ After this, list maintainers can `node bin/listsift.js digest /path/to/list.mbox` or `npx listsift digest` with no account or config. **This is the real signal start.**

### No GitHub Action for this product

listsift has no `action.yml` — it is a local or self-hosted CLI relay, not a CI step. The GitHub Marketplace step does not apply. Skip it.

### npm name availability note

The package is published as `listsift`. Verify availability at <https://www.npmjs.com/package/listsift> before publishing. If taken, fall back to a scoped name: update `"name"` in package.json to `"@<owner>/listsift"` and `npm publish --access public` — then users run `npx @<owner>/listsift`.

## Gate 2 — payment account (only if/when monetizing; the revenue gate)

**Free launch needs ZERO payment setup.** The free CLI collects $0 by design. The README explicitly states a thin hosted tier *may* come later as a separate operator-wired option — that would need a **merchant-of-record account in your name** (MoR — a service like Paddle / Lemon Squeezy / Polar that sells on your behalf and handles tax). No payment code exists in this product — that is a deliberate later layer.

## Budget note

Free CLI = no hosting cost. Any paid hosted tier = real spend; ratify before committing.

## What stays automated (not you)

Building, tests, reviews, feedback collection — all AI, feedback-paced. You: the gates above + reading RATIFY packets + pressing KILL/SCALE.
