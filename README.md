# Verishard

**Verishard** = *verify* + *shard*: prove storage claims on your own files.
Name options considered: **Verishard** (chosen), LotusProof, ShardVerity.
Independent tool, not an official Botanika product.

A free, independent tool to test, on your own files, the kind of claims
made about decentralized storage — for example 5:1 compression, and
recovery after losing 40% of fragments. It is **not** an official
Botanika product.

## Honesty rules

- Every number shown comes from actually running the operation on the
  real bytes. Nothing is estimated or faked.
- Compression is measured for none / gzip / zstd on the actual file;
  if a method makes the file bigger, that is shown as-is.
- Recovery is proven by SHA-256: recovered bytes must match the
  original hash, or the tool reports failure.
- Anything not yet tested is labelled **NOT TESTED**.

## How it works

Per file, in this order:

1. **Compress** — none, gzip (fflate) and zstd (@bokuweb/zstd-wasm)
   are all measured; the smallest result is used.
2. **Encrypt** — AES-256-GCM via WebCrypto, with a **fresh key and a
   fresh IV for every file**. The key is returned separately from the
   manifest; whoever holds the key plus any 6 shards can read the file.
3. **Erasure-code** — Reed-Solomon, 6 data + 4 parity = 10 shards.
   Any 6 shards rebuild the file, so losing any 4 (40%) still recovers.

The manifest records the file name, original length, original SHA-256,
compression measurements, IV, shard size, and the SHA-256 of every
shard. On recovery, a shard whose hash does not match is identified as
corrupt and counted as missing before reconstruction.

## v7 — live control room + WebGL journey

- **Shard Line Monitor**: a living dashboard. Kill or corrupt a node on
  the floor map (drag to pan, scroll to zoom, tap a node for its
  popover) and the status pill, alarm banner, readiness score,
  usable/unavailable bytes, redundancy graph, process list, batch log,
  event log, storage-price slider and Storage Math all update together
  from the same real shard state. Nothing is invented before a file is
  encoded: metrics show "—" and status is IDLE.
- **One file, one shot**: a Three.js WebGL scroll-camera journey —
  the file approaches, compression rings close, it shatters into 10
  numbered shard cubes, 4 parity cubes fall, 6 return and the file
  reforms under a SHA-256 badge. Captions stay bottom-left; text is
  never covered. DOM fallback if WebGL is unavailable, static captions
  under prefers-reduced-motion. The Three.js chunk is lazy-loaded.
- **World-class free tools** (all free/open-source, no paid tool used):
  Three.js 0.188 (MIT), GSAP 3.13 + Lenis (motion), Vite 8 + TypeScript
  7 (build), Vitest 5 (unit), Playwright 1.66 (e2e, `npm run test:e2e`),
  axe-core 4.14 (accessibility), Biome 2.6 + ESLint 10 + Prettier 3
  (lint/format), Lighthouse 13 installed (run blocked in the build
  sandbox — NOT TESTED there).

## Screens (v5, still included)

Compression Test (with per-type dashboard and measured bars), Shard Lab
(with random-node Recovery Drill timer/score and shard-map export/import —
no key, no shard bytes), Storage Math (monthly/yearly/multi-year cost
projection from your own price and growth rate), Claim Scorecard, Signed
Report, Verify, File Fingerprint, File Health Report (real Shannon
entropy, byte diversity, SHA-256), and Learn & Method (how it works, what
it does not prove about B-Code/NIMBUS, FAQ, licences).

## Verified by tests (2026-12-31)

- Removing any 4 of 10 shards: all **210 combinations** recover
  byte-to-byte.
- Removing any 5 of 10 shards: all **252 combinations** fail with a
  clear `InsufficientShardsError`.
- Empty file, 1-byte file, and Urdu file name (`اردو-فائل.txt`)
  round-trip.
- Corrupt shard is caught by hash; 1 corrupt + 3 missing recovers,
  1 corrupt + 4 missing fails clearly.
- Two encodings of the same content get different keys and IVs.

## Phase 3 UI (2026-12-31)

Three screens, all heavy work in a Web Worker calling the same
`src/core` functions: **Compression Test** (many files, none/gzip/zstd
size + ratio + time per file and totals), **Shard Lab** (10 nodes;
kill/corrupt, Recover, SHA-256 verified, recovered file downloadable),
and **Storage Math** (total stored ÷ original from the real manifest).
Dark/light mode, keyboard accessible, works at 360 px width.

The AES key stays only in the worker's memory: it is never posted to
the UI thread, never saved to browser storage, and never included in
the manifest. Closing the tab destroys the key and the shards.

Verified in headless Chromium (production build served from a
`/verishard/` sub-folder, like GitHub Pages): zstd and Reed-Solomon
WASM load and run in the worker; killing 4 nodes recovers with
matching SHA-256; killing 5 fails with a clear message; a corrupt
shard is caught by hash; browser console had no errors. Screenshots
are in `screenshots/`.

Measured 100 MB limit (random, incompressible file, desktop Chrome):
compression test 48.3 s total (gzip 5.0 s, zstd level 19 42.5 s);
Shard Lab encode about 50 s; recovery after losing 4 shards about
1.4–1.8 s with matching SHA-256. Memory use is heavy — the worker
retains all 10 shards (166.7 MB for that file) and peak Chrome
process RSS summed to about 2.3 GB during encode (shared pages are
counted per process, so this overstates unique memory). Files larger
than 100 MB are NOT TESTED and may run out of memory, especially on
a phone; the UI says so on screen.

## Phase 4: Claim Scorecard and signed report (2026-12-31)

Fixes first: total-ratio dominance warning with median per-file ratio and
ratio by file type; Storage Math shows shards and manifest (metadata)
sizes separately and added together; mobile notice is short with
"Read more"; footer names the zstd licence (MIT + BSD-3-Clause).

The Claim Scorecard lists five claims from the Botanika B1 Whitepaper
(5:1 compression, recovery after losing 40% of fragments, up to 80%
cost reduction, 99.999% uptime, near-lossless B-Code), each with its
source document, source link, and the note that the whitepaper describes
the older B1 device, not NIMBUS. Every verdict is **"Cannot be tested
here"** — B-Code is not public and uptime is a network property.
Standard-method results from the user's own files are shown separately,
clearly labelled, and no verdict is drawn from demo or repetitive data
(highly compressible data is flagged).

The signed report (JSON and readable HTML) contains the measured
compression results, the Shard Lab manifest, recovery attempts and the
scorecard. It is signed with a fresh ECDSA P-256 key generated in the
browser. The signature only shows the report was not changed after
signing; it does not prove who made the report. The Verify screen checks
JSON or HTML reports locally; a tampered report fails verification.
The AES key is never in the report, manifest or browser storage.

Verified in headless Chromium against the production build served from a
`/verishard/` sub-folder: dominance warning, median and per-type ratios;
kill 4 recovers with matching SHA-256, kill 5 fails clearly, corrupt
shard caught by hash; shards + manifest math; five "Cannot be tested
here" verdicts; report download, verify valid, tampered verify invalid,
HTML verify valid; dark mode; 360 px table and shard grid with no page
overflow; console errors 0. Screenshots are in `screenshots/`.

## NOT TESTED yet

- Files larger than 100 MB, and 100 MB on a phone — NOT TESTED.
- Any claim about Botanika's own network — NOT TESTED. This tool only
  tests the same *kind* of claims locally, on your own files.

## Run

```bash
npm install
npm test
npm run typecheck
npm run dev     # local development
npm run build   # production build into dist/ (relative base './',
                # works from a GitHub Pages project sub-folder)
```

## Phase 5: signature honesty, final tests (2026-12-31)

A report can be changed and re-signed with a brand-new key, and that new
signature will verify. The Verify screen therefore never says only
"Valid". It says: "Not changed since signing by key <fingerprint>. This
does not prove who made it or that the test was honest." The fingerprint
is the SHA-256 of the signing public key. Paste an expected fingerprint
and the screen shows MATCH or NO MATCH. An automated test proves the
re-sign case: changed numbers re-signed with a new key verify as a
signature, but the fingerprint differs and expected-fingerprint matching
reports NO MATCH.

Final browser tests (headless Chromium, production build): real photo
(167,679 B, zstd 1.038:1), real video (846,780 B, zstd 1.039:1), real
PDF (58,167 B, zstd 1.462:1), Urdu file name `اردو-فائل.txt`
(12,600 B; content was repetitive, so its ratio is not meaningful),
empty file (0 B), and a 100 MB random file (gzip 7.22 s, zstd level 19
47.22 s, smallest = none; JS heap 9.5 MB after). Shard Lab on the photo:
encode 53.2 ms, killing 4 nodes by keyboard only (Tab + Enter) and
recovering by keyboard only succeeded in 9.6 ms with matching SHA-256.
Console messages 0, page errors 0. Screenshots: `screenshots/phase5-*.png`.

### Limits — what this tool does not test

- Botanika's B-Code is not public; it is NOT tested here. Only standard
  methods (gzip, Zstandard, AES-256-GCM, Reed-Solomon) are measured.
- No NIMBUS device or network is verified. 99.999% uptime and every
  other B1-whitepaper claim verdict is "Cannot be tested here".
- The report signature does not prove who made a report or that a test
  was honest; only the fingerprint comparison above helps.
- Files larger than 100 MB: NOT TESTED. 100 MB on a phone: NOT TESTED.
- Android phone: NOT TESTED (no real phone was used).
- GitHub Pages live deployment: NOT TESTED (no GitHub login was
  available). The build uses a relative base (`./`) and was verified
  from a sub-folder path locally.

### Deploy to GitHub Pages

The workflow `.github/workflows/deploy.yml` does it: on every push to
`main` it runs `npm ci`, `npm test`, `npm run build`, then deploys
`dist/` to GitHub Pages. Tests must pass or nothing is deployed.

From a fresh copy of this folder:

```bash
git init
git add .
git commit -m "Verishard"
git branch -M main
```

Then create an empty GitHub repository (for example `verishard`, no
README/gitignore — this project already has them), and push:

```bash
git remote add origin https://github.com/<your-username>/verishard.git
git push -u origin main
```

In the repository on GitHub: **Settings → Pages → Build and deployment
→ Source: "GitHub Actions"**. The push starts the workflow; watch it
under the **Actions** tab. When it is green, open
`https://<your-username>.github.io/verishard/` and run a compression
test to confirm the WASM files load from the sub-folder (the build uses
a relative base `./`, so the project sub-folder path works).

Live deployment from this machine: NOT TESTED (no GitHub login was
available here). The workflow file itself is in the repo ready to run.

## Pre-public fixes (2026-12-31)

- The signature now covers `signedAt`, `format` and `version` as well as
  the payload (and the signature explanation). Changing the signing
  date breaks the signature. Reports signed before this change will no
  longer verify — build a fresh report.
- HTML report verification rebuilds the HTML from the embedded signed
  JSON and compares it with the uploaded file exactly. Editing only a
  visible number in the HTML fails with **"FAIL: Visible content was
  changed."**, even though the embedded signature is untouched.
- When an expected fingerprint does not match, **NO MATCH** is shown
  first, before any "Not changed since signing" line.
- Before download, the Report screen warns that the report includes
  file names and SHA-256 hashes, and offers a checkbox to remove them.
  A redacted copy is signed again before download, so its key
  fingerprint differs from the original report.
- Automated tests cover: changing `signedAt`, changing a visible HTML
  number, and the redacted copy (names/hashes gone, numbers kept,
  signature verifies).

## v7.1 hardening (2026-12-31, local only — not deployed)

- Hidden tab panels no longer sit at opacity 0; tab keyboard navigation
  (arrows/Home/End, roving tabindex), skip link, map keyboard pan/zoom.
- Worker requests are serialized; a worker crash rejects pending work
  instead of hanging the UI; failed WASM loads can retry.
- Untrusted inputs are validated: cost/drill numbers, shard-map hashes,
  manifest geometry, malformed reports fail cleanly, nested key material
  is refused, prototype-polluting keys are dropped on redaction.
- CSP + referrer policy added; drill cancels if nodes are reset mid-run.
- Performance: blur/backdrop-filter trimmed, backdrop canvas pauses
  below the hero, duplicate tab cascade removed.
- Tests: 44 unit + 6 Playwright (all 9 screens axe serious/critical 0,
  real empty/1-byte/Urdu/XSS-name files, mobile 360 reduced motion).
