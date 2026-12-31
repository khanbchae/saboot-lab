import './style.css';
import { initMotion } from './motion.js';
import { CLAIMS } from './claims.js';
import {
  BOTANIKA_CHECKED_DATE,
  BOTANIKA_NOT_AVAILABLE,
  BOTANIKA_PUBLIC_FACTS,
} from './botanika-public.js';
import {
  SIGNATURE_EXPLANATION,
  redactReportPayload,
  reportToHtml,
  signReport,
  verifyReportText,
  type SignedReport,
} from './report.js';
import type { Manifest } from './core/index.js';
import {
  buildShardMap,
  computeControlState,
  parseShardMap,
  projectCost,
  scoreDrill,
  type FileHealth,
} from './features.js';
import type {
  CompressionFileResult,
  ShardState,
} from './worker.js';

/**
 * Verishard UI (Phase 3). Every number on screen comes from the engine
 * worker, which calls the real functions in src/core on the real bytes.
 * The AES key never reaches this thread: it stays in worker memory only.
 */

const TESTED_LIMIT_BYTES = 100 * 1024 * 1024; // 100 MB, measured in Chrome

// ---------------------------------------------------------------- worker RPC
const worker = new Worker(new URL('./worker.ts', import.meta.url), {
  type: 'module',
});

interface Pending {
  resolve: (value: never) => void;
  reject: (err: Error) => void;
  onProgress: (stage: string) => void;
}
const pending = new Map<number, Pending>();
let nextId = 1;

worker.onmessage = (event: MessageEvent) => {
  const msg = event.data as {
    id: number;
    type: 'progress' | 'result' | 'error';
    stage?: string;
    result?: unknown;
    error?: string;
  };
  const entry = pending.get(msg.id);
  if (!entry) return;
  if (msg.type === 'progress') entry.onProgress(msg.stage ?? '');
  else if (msg.type === 'result') {
    pending.delete(msg.id);
    entry.resolve(msg.result as never);
  } else {
    pending.delete(msg.id);
    entry.reject(new Error(msg.error ?? 'Unknown worker error'));
  }
};
worker.onerror = (event) => {
  const err = new Error(`Worker error: ${event.message || 'failed to load'}`);
  for (const entry of pending.values()) entry.reject(err);
  pending.clear();
  showError(err.message);
};

function callWorker<T>(
  request: Record<string, unknown>,
  transfer: Transferable[],
  onProgress: (stage: string) => void,
): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: resolve as (value: never) => void,
      reject,
      onProgress,
    });
    try {
      worker.postMessage({ ...request, id }, transfer);
    } catch (err) {
      pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

// ------------------------------------------------------------------- helpers
function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] as string,
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i++) {
    value /= 1024;
    unit = units[i];
  }
  return `${value.toFixed(value >= 100 ? 1 : 2)} ${unit} (${bytes.toLocaleString('en-US')} B)`;
}

function formatRatio(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio === 0) return '—';
  return `${ratio.toFixed(3)} : 1`;
}

function formatMs(ms: number): string {
  return ms < 1000 ? `${ms.toFixed(1)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

// --------------------------------------------------------------------- state
let compressionResults: CompressionFileResult[] = [];
let manifest: Manifest | null = null;
let shardStates: ShardState[] = Array.from({ length: 10 }, () => 'alive');
let recoveredUrl: string | null = null;
interface RecoveryAttempt {
  at: string;
  states: ShardState[];
  ok: boolean;
  missingShards?: number[];
  corruptShards?: number[];
  error?: string;
}
let recoveryAttempts: RecoveryAttempt[] = [];
let lastReport: SignedReport | null = null;
let busy = false;
let busyCount = 0;
let busyTimer: number | null = null;
let busyStart = 0;
let busyStage = '';

// Refcounted: overlapping jobs (compression + fingerprint, say) must not
// re-enable controls or leak timers when the first one finishes.
function setBusy(on: boolean, stage = ''): void {
  busyCount = Math.max(0, busyCount + (on ? 1 : -1));
  busy = busyCount > 0;
  const status = el('status');
  if (on && stage) busyStage = stage;
  if (busy) {
    if (busyTimer === null) {
      busyStart = performance.now();
      const tick = () => {
        const elapsed = ((performance.now() - busyStart) / 1000).toFixed(1);
        el('status-text').textContent =
          `${busyStage || 'Working in Web Worker…'} (${elapsed} s elapsed)`;
      };
      tick();
      busyTimer = window.setInterval(tick, 100);
    }
    status.hidden = false;
  } else {
    if (busyTimer !== null) window.clearInterval(busyTimer);
    busyTimer = null;
    busyStage = '';
    status.hidden = true;
  }
  document
    .querySelectorAll<HTMLButtonElement | HTMLInputElement>('[data-busy-disable]')
    .forEach((control) => {
      // Download buttons stay disabled until a report exists.
      if ((control.id === 'download-json' || control.id === 'download-html') && !lastReport) {
        control.disabled = true;
      } else {
        control.disabled = busy;
      }
    });
}

function updateStage(stage: string): void {
  if (!busy) return;
  busyStage = stage;
  const elapsed = ((performance.now() - busyStart) / 1000).toFixed(1);
  el('status-text').textContent = `${stage} (${elapsed} s elapsed)`;
}

function showError(message: string): void {
  const box = el('error-box');
  box.hidden = false;
  box.textContent = message;
}
function clearError(): void {
  el('error-box').hidden = true;
}

function sizeWarning(files: File[]): string | null {
  const big = files.filter((f) => f.size > TESTED_LIMIT_BYTES);
  if (big.length === 0) return null;
  return (
    `Warning: ${big.map((f) => `“${f.name}”`).join(', ')} ` +
    `${big.length === 1 ? 'is' : 'are'} larger than 100 MB. Files up to ` +
    `100 MB. A 100 MB incompressible file took about 50 s to encode in ` +
    `desktop Chrome with heavy memory use; larger files are NOT TESTED ` +
    `and may run out of memory or take a very long time.`
  );
}

// ---------------------------------------------------------------------- view
const journeyShards = Array.from({ length: 10 }, (_, i) =>
  `<span class="j-shard ${i < 6 ? 'data' : 'parity'}" style="--i:${i}"><b>${i + 1} </b><small>${i < 6 ? 'data' : 'parity'}</small></span>`,
).join('');
const mapNodes = Array.from({ length: 10 }, (_, i) => {
  const x = 10 + (i % 5) * 20;
  const y = i < 5 ? 16 : 78;
  return `<button type="button" class="map-node" data-map-node="${i}" style="left:${x}%;top:${y}%" aria-label="${i + 1} ${i < 6 ? 'DATA' : 'PARITY'} node"><span class="map-node-dot" aria-hidden="true"></span><b>${i + 1} </b><small>${i < 6 ? 'DATA' : 'PARITY'}</small></button>`;
}).join('');
const mapPipes = Array.from({ length: 10 }, (_, i) => {
  const x = 10 + (i % 5) * 20;
  const y = i < 5 ? 16 : 78;
  return `<line class="pipe" data-pipe="${i}" x1="50" y1="47" x2="${x}" y2="${y}" />`;
}).join('');
const app = el('app');
app.innerHTML = `
<a class="skip-link" href="#control-room">Skip to control room</a>
<header class="topbar">
  <div class="topbar-inner">
    <div class="brand-mini"><span class="logo-mini" aria-hidden="true"></span><strong>Verishard</strong><span class="brand-tag">independent storage-claim lab</span></div>
    <button id="theme-toggle" type="button" aria-label="Dark / Light — toggle theme">Dark / Light</button>
  </div>
</header>
<section class="hero" aria-label="Verishard introduction">
  <div class="hero-mesh" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
  <div class="hero-grid" aria-hidden="true"></div>
  <div class="hero-inner">
    <div class="hero-copy">
      <p class="hero-eyebrow"><span class="pulse-dot"></span> 100% in-browser · no upload · no login</p>
      <h1 class="hero-title"><span class="word">Prove</span> <span class="word grad">storage</span><br/><span class="word">claims</span> <span class="word outline">yourself.</span></h1>
      <p class="hero-sub">Verishard compresses, encrypts and shatters <strong>your own file</strong> into 10 shards — then lets you kill nodes and watch it come back, byte for byte, SHA-256 verified.</p>
      <p class="badges"><span>gzip</span><span>Zstandard</span><span>AES-256-GCM</span><span>Reed-Solomon 6+4</span><span>SHA-256</span><span>Signed reports</span></p>
      <div class="hero-cta">
        <button type="button" class="primary hero-btn" data-goto="shard">Break a file into shards</button>
        <button type="button" class="hero-btn ghost" data-goto="compression">Test compression</button>
      </div>
    </div>
    <div class="hero-visual" aria-hidden="true">
      <div class="shard-orbit"><span class="orbit-ring r1"></span><span class="orbit-ring r2"></span><span class="orbit-ring r3"></span>
      <div class="shard-core">6<span>/10</span></div>
      ${''}
      </div>
      <div class="hero-tiles"><span class="tile t0" style="--i:0"><b>1</b><small>data</small></span><span class="tile t1" style="--i:1"><b>2</b><small>data</small></span><span class="tile t2" style="--i:2"><b>3</b><small>data</small></span><span class="tile t3" style="--i:3"><b>4</b><small>data</small></span><span class="tile t4" style="--i:4"><b>5</b><small>data</small></span><span class="tile t5" style="--i:5"><b>6</b><small>data</small></span><span class="tile t6" style="--i:6"><b>7</b><small>parity</small></span><span class="tile t7" style="--i:7"><b>8</b><small>parity</small></span><span class="tile t8" style="--i:8"><b>9</b><small>parity</small></span><span class="tile t9" style="--i:9"><b>10</b><small>parity</small></span></div>
    </div>
  </div>
  <div class="marquee" aria-hidden="true"><div class="marquee-track"><span>COMPRESS</span><i>◆</i><span>ENCRYPT</span><i>◆</i><span>SHATTER INTO 10</span><i>◆</i><span>KILL 4 NODES</span><i>◆</i><span>RECOVER</span><i>◆</i><span>SHA-256 VERIFIED</span><i>◆</i><span>COMPRESS</span><i>◆</i><span>ENCRYPT</span><i>◆</i><span>SHATTER INTO 10</span><i>◆</i><span>KILL 4 NODES</span><i>◆</i><span>RECOVER</span><i>◆</i><span>SHA-256 VERIFIED</span><i>◆</i></div></div>
</section>

<section class="journey" aria-label="The file journey">
  <div class="journey-pin">
    <p class="journey-kicker">SCROLL — ONE FILE, ONE SHOT</p>
    <div class="journey-stage">
      <div class="journey-world">
        <div class="j-ring r-a" aria-hidden="true"></div>
        <div class="j-ring r-b" aria-hidden="true"></div>
        <div class="j-file" aria-hidden="true"><span class="j-file-tag">YOUR FILE</span><i></i><i></i><i></i><i class="short"></i></div>
        <div class="j-vault" aria-hidden="true">AES-256</div>
        ${journeyShards}
        <div class="j-sha" aria-hidden="true">SHA-256 ✓</div>
      </div>
      <p class="j-cap cap-a">Your file arrives.</p>
      <p class="j-cap cap-b">Compressed. Then encrypted.</p>
      <p class="j-cap cap-c">Shattered into ten shards.</p>
      <p class="j-cap cap-d">Four nodes die. Six remain.</p>
      <p class="j-cap cap-e">The file returns. SHA-256 proves it.</p>
      <div class="j-dots" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span></div>
    </div>
  </div>
</section>
<main class="wrap">

  <section class="control-room" id="control-room" aria-label="Shard control room">
    <div class="cr-head">
      <div><p class="cr-kicker">LIVE CONTROL ROOM</p><h2>Shard Line Monitor</h2></div>
      <div class="cr-head-right"><span id="cr-status" class="cr-status idle">IDLE — NO FILE</span><span id="cr-clock" class="cr-clock"></span></div>
    </div>
    <div id="cr-alarm" class="cr-alarm" role="alert" hidden></div>
    <div class="cr-grid">
      <aside class="cr-left" aria-label="Line metrics">
        <p class="cr-file" id="cr-file">No file encoded yet</p>
        <div class="cr-metric big"><span id="cr-usable">— / 10</span><label>usable shards</label></div>
        <div class="cr-metric"><span id="cr-margin">—</span><label>margin before failure</label></div>
        <div class="cr-metric"><span id="cr-score">—</span><label>recovery readiness score</label>
          <span class="cr-score-track"><span id="cr-score-bar"></span></span></div>
        <div class="cr-metric"><span id="cr-stored">—</span><label>usable stored bytes</label></div>
        <div class="cr-metric"><span id="cr-atrisk">—</span><label>unavailable bytes</label></div>
        <div class="cr-metric"><span id="cr-ratio">—</span><label>measured compression</label></div>
        <div class="cr-metric"><span id="cr-attempts">0 / 0</span><label>recoveries passed</label></div>
        <div class="cr-metric"><span id="cr-report">not built</span><label>signed report</label></div>
        <div class="cr-mini" aria-hidden="true"><span id="cr-mini-box"></span><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>
      </aside>
      <div class="cr-center">
        <div class="map-viewport" id="map-viewport" tabindex="0" aria-label="Node floor map. Drag to move, Ctrl plus scroll or plus and minus keys to zoom, arrow keys to pan, tap a node to control it.">
          <div class="map-world" id="map-world">
            <svg class="map-pipes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${mapPipes}</svg>
            <div class="map-core" id="map-core"><b>6 / 10</b><small>REED-SOLOMON</small></div>
            ${mapNodes}
          </div>
          <p class="map-hint">Drag floor to move · Ctrl+scroll to zoom · tap a node to control it</p>
          <div class="map-zoom"><button type="button" id="zoom-in" aria-label="Zoom in">+</button><button type="button" id="zoom-out" aria-label="Zoom out">−</button><button type="button" id="zoom-reset">Reset view</button></div>
        </div>
        <div id="node-popover" class="node-popover" hidden></div>
        <div class="cr-controls">
          <button type="button" id="cr-encode" data-busy-disable class="primary">Encode a file</button>
          <button type="button" id="cr-kill4" data-busy-disable>Kill 4</button>
          <button type="button" id="cr-kill5" data-busy-disable>Kill 5</button>
          <button type="button" id="cr-reset" data-busy-disable>Reset nodes</button>
          <button type="button" id="cr-recover" data-busy-disable class="primary">Recover</button>
        </div>
        <div class="cr-price">
          <label for="price-slider">Storage price <b id="price-val">$0.020</b>/GB/mo</label>
          <input id="price-slider" type="range" min="0" max="0.1" step="0.001" value="0.02" />
          <span id="cr-monthly" class="muted">Encode a file to see its real monthly cost at your price.</span>
        </div>
      </div>
      <aside class="cr-right" aria-label="Process and alarms">
        <h3>Process</h3>
        <ol id="process-list" class="process-list"></ol>
        <h3>Redundancy</h3>
        <canvas id="cr-graph" width="520" height="180" aria-label="Usable shards over time; safe zone is 6 or more"></canvas>
        <p class="muted cr-graph-note">Safe zone: 6+ usable shards. Every point is a real node change.</p>
        <h3>Batch log</h3>
        <ul id="batch-list" class="batch-list"></ul>
        <h3>Event log</h3>
        <ul id="event-log" class="event-log"></ul>
      </aside>
    </div>
    <nav class="cr-nav" aria-label="Control room shortcuts">
      <button type="button" data-cr-goto="compression">Intake</button>
      <button type="button" data-cr-goto="shard">Shard Lab</button>
      <button type="button" data-cr-goto="math">Storage Math</button>
      <button type="button" data-cr-goto="scorecard">Scorecard</button>
      <button type="button" data-cr-goto="report">Report</button>
      <button type="button" data-cr-goto="health">File Health</button>
    </nav>
    <div id="cr-toast" class="cr-toast" role="status" aria-live="polite" hidden></div>
  </section>
  <section class="notice" aria-label="Honesty notice">
    <p class="notice-short">
      <strong>Independent tool</strong>, not an official Botanika product.
      Files never leave your browser. B-Code is not public and is not
      tested here; standard methods are measured on your real bytes.
    </p>
    <details id="notice-more">
      <summary>Read more</summary>
      <p>
        This is an <strong>independent tool</strong>, not an official
        Botanika product. Files never leave your browser; all work runs
        locally in a Web Worker. Botanika's B-Code is not public, so this
        tool does not test it — it measures standard methods (gzip,
        Zstandard, AES-256-GCM, Reed-Solomon) on your real bytes. A browser
        test cannot verify a real NIMBUS device or network. Every number
        below is measured, never estimated or faked. The encryption key
        stays only in worker memory and is never put in a report.
      </p>
    </details>
  </section>


  <div class="stats" aria-label="How Verishard splits your file">
    <div class="stat-card"><span class="stat-num count-up" data-count="10">10</span><span class="stat-label">shards created</span></div>
    <div class="stat-card"><span class="stat-num count-up" data-count="6">6</span><span class="stat-label">shards needed to recover</span></div>
    <div class="stat-card"><span class="stat-num count-up" data-count="4">4</span><span class="stat-label">shards you can lose</span></div>
    <div class="stat-card"><span class="stat-num count-up" data-count="256" data-suffix="-bit">256-bit</span><span class="stat-label">AES-GCM encryption</span></div>
  </div>

  <div class="bento" aria-label="What Verishard does">
    <article class="bento-card big"><h3>Kill 4 nodes. File still returns.</h3><p>Reed-Solomon 6+4: any 6 of 10 shards rebuild the exact bytes. Kill a 5th and it honestly fails — that limit is the point.</p><span class="bento-num">6 / 10</span></article>
    <article class="bento-card"><h3>Real compression</h3><p>gzip vs Zstandard on your bytes, smallest wins, ratio measured — never promised.</p></article>
    <article class="bento-card"><h3>Fresh key, every file</h3><p>AES-256-GCM key lives only in worker memory. Never in the report.</p></article>
    <article class="bento-card"><h3>Signed proof</h3><p>ECDSA-signed report; change one visible number and Verify fails.</p></article>
    <article class="bento-card"><h3>Honest verdicts</h3><p>B-Code is not public, so claims read “Cannot be tested here” — standard methods shown separately.</p></article>
  </div>

  <nav class="tabs" role="tablist" aria-label="Screens">
    <button role="tab" id="tab-compression" aria-controls="screen-compression" aria-selected="true" data-screen="compression">Compression Test</button>
    <button role="tab" id="tab-shard" aria-controls="screen-shard" aria-selected="false" data-screen="shard">Shard Lab</button>
    <button role="tab" id="tab-math" aria-controls="screen-math" aria-selected="false" data-screen="math">Storage Math</button>
    <button role="tab" id="tab-scorecard" aria-controls="screen-scorecard" aria-selected="false" data-screen="scorecard">Claim Scorecard</button>
    <button role="tab" id="tab-report" aria-controls="screen-report" aria-selected="false" data-screen="report">Report</button>
    <button role="tab" id="tab-verify" aria-controls="screen-verify" aria-selected="false" data-screen="verify">Verify</button>
    <button role="tab" id="tab-fingerprint" aria-controls="screen-fingerprint" aria-selected="false" data-screen="fingerprint">File Fingerprint</button>
    <button role="tab" id="tab-health" aria-controls="screen-health" aria-selected="false" data-screen="health">File Health</button>
    <button role="tab" id="tab-learn" aria-controls="screen-learn" aria-selected="false" data-screen="learn">Learn &amp; Method</button>
  </nav>

  <div id="status" class="status" role="status" aria-live="polite" hidden>
    <span class="spinner" aria-hidden="true"></span>
    <span id="status-text">Working…</span>
  </div>
  <div id="error-box" class="error-box" role="alert" hidden></div>

  <section id="screen-compression" role="tabpanel" aria-labelledby="tab-compression">
    <h2>Compression Test</h2>
    <p>
      Drop one or more files. Each file is really compressed with
      <strong>none</strong> (stored as-is), <strong>gzip</strong> (level 9)
      and <strong>Zstandard</strong> (level 19), and the real size, ratio
      and time are measured. A ratio below 1 : 1 means the file grew.
    </p>
    <div id="drop-zone" class="drop-zone">
      <p class="drop-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4m0 0l-4 4m4-4l4 4"/><path d="M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"/></svg></p><p class="drop-title">Drag and drop files here, or <button type="button" id="choose-compression" data-busy-disable>choose files</button>.</p>
      <p class="hint">Measured limit: a 100 MB incompressible file took
      about 48 s in this compression test and about 50 s to encode in the
      Shard Lab in desktop Chrome, with heavy memory use. Larger files are
      NOT TESTED and may run out of memory, especially on a phone.</p>
    </div>
    <input id="compression-input" type="file" multiple hidden data-busy-disable />
    <div id="compression-warning" class="warning" hidden></div>
    <div class="row"><button type="button" id="clear-compression" data-busy-disable>Clear compression results</button></div>
    <div id="compression-results">
      <p class="empty">No files tested yet.</p>
    </div>
  </section>

  <section id="screen-shard" role="tabpanel" aria-labelledby="tab-shard" hidden>
    <h2>Shard Lab</h2>
    <p>
      One file is compressed (smallest of none / gzip / Zstandard),
      encrypted with AES-256-GCM using a fresh key, then split with
      Reed-Solomon into <strong>6 data + 4 parity = 10 shards</strong>.
      Any 6 shards rebuild the file. Kill or corrupt nodes, then press
      Recover. The result is verified with SHA-256.
    </p>
    <p class="key-note">
      The encryption key stays only in the worker's memory. It is never
      shown, saved to browser storage, or put in the manifest — because
      anyone holding the key plus any 6 shards can read the file. Closing
      this tab destroys the key and the shards.
    </p>
    <div class="row">
      <label class="file-label" for="shard-input">Choose a file to encode</label>
      <input id="shard-input" type="file" data-busy-disable />
    </div>
    <div id="shard-warning" class="warning" hidden></div>
    <div id="shard-empty"><p class="empty">No file encoded yet.</p></div>
    <div id="shard-main" hidden>
      <div id="shard-summary"></div>
      <div class="row shard-actions">
        <button type="button" id="kill-4" data-busy-disable>Kill 4 nodes</button>
        <button type="button" id="kill-5" data-busy-disable>Kill 5 nodes</button>
        <button type="button" id="reset-nodes" data-busy-disable>Reset all nodes</button>
        <button type="button" id="recover" class="primary" data-busy-disable>Recover</button>
      </div>
      <p id="usable-count" aria-live="polite"></p>
      <div class="drill-box">
        <h3>Recovery Drill</h3>
        <p>Verishard randomly kills 4 nodes and starts a timer. Press
        Recover as fast as you can — your score is computed from the real
        recovery result and your real elapsed time.</p>
        <div class="row">
          <button type="button" id="start-drill" data-busy-disable>Start drill (kill 4 random nodes)</button>
          <span id="drill-timer" class="drill-timer" aria-live="polite"></span>
        </div>
        <div id="drill-result" aria-live="polite"></div>
      </div>
      <div class="drill-box">
        <h3>Shard Map — export / import</h3>
        <p>Export the manifest + node states as JSON to share or archive.
        It contains <strong>no key and no shard bytes</strong>, so it cannot
        recover the file by itself. Import a shard map to inspect it and,
        when it matches the encoded file, restore its node states.</p>
        <div class="row">
          <button type="button" id="export-map" data-busy-disable>Export shard map JSON</button>
          <label class="file-label" for="import-map">Import shard map</label>
          <input id="import-map" type="file" accept=".json,application/json" data-busy-disable />
        </div>
        <div id="map-result" aria-live="polite"></div>
      </div>
      <div id="nodes" class="nodes"></div>
      <div id="recover-result" aria-live="polite"></div>
      <details>
        <summary>Manifest (contains no key)</summary>
        <pre id="manifest-json"></pre>
      </details>
    </div>
  </section>

  <section id="screen-math" role="tabpanel" aria-labelledby="tab-math" hidden>
    <h2>Storage Math</h2>
    <p>
      Total stored size divided by original size, including compression
      and erasure-coding overhead — computed from the real manifest of the
      file encoded in the Shard Lab.
    </p>
    <div class="row">
      <label for="price-per-gb">Your storage price (USD per GB per month, optional)</label>
      <input id="price-per-gb" type="number" min="0" step="0.001" placeholder="e.g. 0.02" />
      <label for="cost-years">Years</label>
      <input id="cost-years" type="number" min="1" max="30" step="1" value="3" />
      <label for="cost-growth">Data growth % / year</label>
      <input id="cost-growth" type="number" min="0" max="500" step="1" value="0" />
    </div>
    <p class="muted">Cost calculator: enter your own price to project monthly,
    yearly and multi-year cost of all shards + manifest versus one plain copy.
    Arithmetic on your price and measured bytes — not a provider quote, and
    not a Botanika price.</p>
    <div id="math-results">
      <p class="empty">Encode a file in the Shard Lab first; its real numbers will appear here.</p>
    </div>
  </section>

  <section id="screen-scorecard" role="tabpanel" aria-labelledby="tab-scorecard" hidden>
    <h2>Claim Scorecard</h2>
    <p>
      Each claim below is about Botanika's proprietary B-Code or its
      network. B-Code is not public, so every verdict here is
      <strong>“Cannot be tested here”</strong> — including the 99.999%
      uptime claim. Standard-method results from your own files are shown
      separately, clearly labelled, and are never a verdict on B-Code.
      No verdict is drawn from demo or repetitive data: if your data is
      highly compressible, that is flagged and no conclusion is drawn.
    </p>
    <div id="botanika-public"></div>
    <div id="scorecard-results"></div>
  </section>

  <section id="screen-report" role="tabpanel" aria-labelledby="tab-report" hidden>
    <h2>Signed Report</h2>
    <p>
      Build a report from what you actually measured in this session:
      compression results, the Shard Lab manifest, recovery attempts and
      the claim scorecard. The encryption key is never included.
    </p>
    <p class="key-note">${SIGNATURE_EXPLANATION}</p>
    <div class="warning" role="alert">
      <strong>Warning before you download:</strong> the report includes
      your <strong>file names</strong> and <strong>SHA-256 hashes</strong>
      of your files and shards. Anyone you share the report with can see
      them. If you do not want that, tick the box below — file names and
      hashes are removed and the redacted copy is signed again before
      download (its key fingerprint will be different).
    </div>
    <div class="row">
      <label>
        <input type="checkbox" id="redact-report" />
        Remove file names and hashes from the downloaded report
      </label>
    </div>
    <div class="row">
      <button type="button" id="build-report" class="primary" data-busy-disable>Build and sign report</button>
      <button type="button" id="download-json" data-busy-disable disabled>Download JSON report</button>
      <button type="button" id="download-html" data-busy-disable disabled>Download HTML report</button>
    </div>
    <div id="report-result" aria-live="polite">
      <p class="empty">No report built yet. Run a compression test or encode a file first, then build the report.</p>
    </div>
  </section>

  <section id="screen-verify" role="tabpanel" aria-labelledby="tab-verify" hidden>
    <h2>Verify a Report</h2>
    <p>
      Choose a downloaded Verishard report (JSON or HTML). The signature
      is checked locally in your browser. For HTML reports, the page is
      also rebuilt from the embedded signed JSON and compared with your
      file exactly — if any visible content was changed, verification
      fails.
    </p>
    <p class="key-note">${SIGNATURE_EXPLANATION}</p>
    <div class="row">
      <label class="file-label" for="verify-input">Choose report file</label>
      <input id="verify-input" type="file" accept=".json,.html,.htm,application/json,text/html" />
    </div>
    <div class="row">
      <label for="expected-fingerprint">Expected key fingerprint (optional)</label>
      <input id="expected-fingerprint" type="text" size="40" autocomplete="off"
        placeholder="Paste the fingerprint you expected" />
    </div>
    <p>
      A report can be re-signed with a new key after its numbers are
      changed, and that new signature will still verify. The fingerprint
      is how you tell: it will not match the original key.
    </p>
    <div id="verify-result" aria-live="polite">
      <p class="empty">No report chosen yet.</p>
    </div>
  </section>

  <section id="screen-fingerprint" role="tabpanel" aria-labelledby="tab-fingerprint" hidden>
    <h2>File Fingerprint</h2>
    <p>Compute the real <strong>SHA-256 fingerprint</strong> of any file, entirely
    in your browser. Paste an expected fingerprint to check whether your copy
    is bit-for-bit identical — useful before trusting a download, a backup, or
    a file someone sent you. Nothing is uploaded.</p>
    <div class="row">
      <label class="file-label" for="fingerprint-input">Choose a file</label>
      <input id="fingerprint-input" type="file" data-busy-disable />
    </div>
    <div class="row">
      <label for="expected-hash">Expected SHA-256 (optional)</label>
      <input id="expected-hash" type="text" size="40" autocomplete="off" placeholder="Paste expected fingerprint" />
      <button type="button" id="check-hash" class="primary">Check match</button>
    </div>
    <div id="fingerprint-result" aria-live="polite"><p class="empty">No file chosen yet.</p></div>
  </section>

  <section id="screen-health" role="tabpanel" aria-labelledby="tab-health" hidden>
    <h2>File Health Report</h2>
    <p>Before you store anything, know your file: real Shannon entropy,
    byte diversity, zero-byte share and SHA-256 — computed from the actual
    bytes in a Web Worker. Entropy near 8 bits/byte means the file already
    looks compressed or encrypted, so storage compression will save little;
    low entropy means it should compress well. The Compression Test then
    proves the real ratio.</p>
    <div class="row">
      <label class="file-label" for="health-input">Choose files to analyse</label>
      <input id="health-input" type="file" multiple data-busy-disable />
    </div>
    <div class="row"><button type="button" id="clear-health" data-busy-disable>Clear health results</button></div>
    <div id="health-results"><p class="empty">No files analysed yet.</p></div>
  </section>

  <section id="screen-learn" role="tabpanel" aria-labelledby="tab-learn" hidden>
    <h2>Learn &amp; Method</h2>
    <div class="steps">
      <article class="step"><span>1</span><h3>Compress first</h3><p>gzip and Zstandard really run on your bytes; the smallest result wins. Photos and videos are usually already compressed, so expect ratios near 1 : 1 — that is the honest answer, not a failure.</p></article>
      <article class="step"><span>2</span><h3>Encrypt second</h3><p>AES-256-GCM with a fresh key per file. Encryption makes data look random, which is why compression must happen before it.</p></article>
      <article class="step"><span>3</span><h3>Erasure-code third</h3><p>Reed-Solomon 6+4 turns the encrypted bytes into 10 shards. Any 6 rebuild the file, so 4 nodes can die — 40% loss — and your file still returns.</p></article>
      <article class="step"><span>4</span><h3>Verify always</h3><p>Every shard carries a SHA-256 hash. A corrupt shard is caught by its hash and treated as missing; the recovered file must match the original hash exactly.</p></article>
    </div>
    <h3>For Botanika users — what this does and does not prove</h3>
    <p>Verishard is an <strong>independent</strong> tool, not an official
    Botanika product. Botanika's B-Code is not public, so this tool does
    <strong>not</strong> test B-Code, a NIMBUS device, or the live network —
    every such claim on the Scorecard reads “Cannot be tested here”, and the
    whitepaper behind those claims describes the older B1 device, not
    NIMBUS. What you <em>can</em> learn here is how standard storage methods
    behave on <em>your</em> files: your real compression ratio, your real
    stored size, and whether recovery after losing 4 of 10 shards works.
    Use those measured numbers to ask sharper questions before you buy or
    store anything.</p>
    <h3>Frequently asked questions</h3>
    <details class="faq"><summary>Does my file leave my browser?</summary><p>No. There is no backend, no upload, no login and no tracking. Heavy work runs in a Web Worker on your device; closing the tab destroys the shards and the key.</p></details>
    <details class="faq"><summary>Why did my photo barely compress?</summary><p>JPEG, MP4 and most media are already compressed. Entropy near 8 bits/byte in File Health predicts this, and the Compression Test measures it. Text, logs and documents usually compress far more.</p></details>
    <details class="faq"><summary>What happens if 5 nodes die?</summary><p>Recovery honestly fails: 5 usable shards are fewer than the 6 required. That limit is mathematical, not a bug — try Kill 5 in the Shard Lab and see the real error.</p></details>
    <details class="faq"><summary>Can the signed report prove who made it?</summary><p>No. The signature only proves the report was not changed after signing by that key fingerprint. Anyone can re-sign changed numbers with a new key; the fingerprint changes, which is why Verify shows MATCH / NO MATCH against an expected fingerprint.</p></details>
    <details class="faq"><summary>Is the shard map enough to recover my file?</summary><p>No, by design. The shard map holds the manifest and node states only — no key, no shard bytes. It is for sharing the layout and checking hashes, not for recovery.</p></details>
    <details class="faq"><summary>What are the limits?</summary><p>Files up to 100 MB were measured in desktop Chrome (about 48 s compression, about 50 s encode for incompressible data, heavy memory). Larger files and 100 MB on a phone are NOT TESTED and may run out of memory.</p></details>
    <h3>Method &amp; licences</h3>
    <p>Order is always compress → encrypt → erasure-code. gzip via fflate
    (MIT), Zstandard via @bokuweb/zstd-wasm (glue MIT, Zstandard
    BSD-3-Clause), Reed-Solomon via
    @digitaldefiance/reed-solomon-erasure.wasm (MIT), AES-256-GCM, SHA-256
    and ECDSA P-256 via WebCrypto. Every number on this site is measured
    from real bytes at runtime; nothing is hard-coded or simulated.</p>
  </section>

  <footer>
    <p>
      Standard methods only: gzip (fflate, MIT), Zstandard
      (@bokuweb/zstd-wasm; TypeScript glue MIT, Zstandard itself
      BSD-3-Clause), Reed-Solomon
      (@digitaldefiance/reed-solomon-erasure.wasm, MIT), AES-256-GCM,
      SHA-256 and ECDSA P-256 (WebCrypto). No backend, no login, no
      tracking.
    </p>
  </footer>
</main>
`;

// --------------------------------------------------------------------- theme
let storedTheme: string | null = null;
try { storedTheme = localStorage.getItem('saboot-theme'); } catch { storedTheme = null; }
if (storedTheme === 'dark' || storedTheme === 'light') {
  document.documentElement.dataset.theme = storedTheme;
}
el('theme-toggle').addEventListener('click', () => {
  const current =
    document.documentElement.dataset.theme ??
    (window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('saboot-theme', next); } catch { /* private mode: theme still applies for this visit */ }
});

// Mobile: notice stays short with "Read more". Wider screens: full text open.
const noticeMore = el<HTMLDetailsElement>('notice-more');
const noticeQuery = window.matchMedia('(min-width: 481px)');
const syncNotice = () => {
  noticeMore.open = noticeQuery.matches;
};
syncNotice();
noticeQuery.addEventListener('change', syncNotice);

// ---------------------------------------------------------------------- tabs
const SCREENS = ['compression','shard','math','scorecard','report','verify','fingerprint','health','learn'];
function showScreen(name: string): void {
  if (!SCREENS.includes(name)) name = 'compression';
  for (const screen of [
    'compression',
    'shard',
    'math',
    'scorecard',
    'report',
    'verify',
    'fingerprint',
    'health',
    'learn',
  ]) {
    const panel = el(`screen-${screen}`);
    panel.hidden = screen !== name;
    if (screen === name) { panel.classList.remove('panel-in'); void panel.offsetWidth; panel.classList.add('panel-in'); }
    const tab = el(`tab-${screen}`);
    tab.setAttribute('aria-selected', String(screen === name));
    tab.setAttribute('tabindex', screen === name ? '0' : '-1');
  }
  if (name === 'math') renderMath();
  if (name === 'scorecard') renderScorecard();
}
const tabButtons = [...document.querySelectorAll<HTMLButtonElement>('.tabs [data-screen]')];
tabButtons.forEach((button, index) => {
  button.setAttribute('tabindex', index === 0 ? '0' : '-1');
  button.addEventListener('click', () =>
    showScreen(button.dataset.screen ?? 'compression'),
  );
  button.addEventListener('keydown', (event) => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabButtons.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabButtons.length - 1;
    if (next !== null) {
      event.preventDefault();
      const target = tabButtons[next] as HTMLButtonElement;
      showScreen(target.dataset.screen ?? 'compression');
      target.focus();
    }
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-goto]').forEach((b)=>{
  b.addEventListener('click',()=>{ showScreen(b.dataset.goto ?? 'compression');
    el(`screen-${b.dataset.goto}`).scrollIntoView({behavior:'smooth',block:'start'}); });
});

// ------------------------------------------- v7 live control room (dairy std)
// One derived state (computeControlState) drives metrics, floor map,
// process list, graph, score, storage and alarm together: kill or
// corrupt a node anywhere and every panel answers at once.
const crEvents: string[] = [];
const crHistory: { t: number; usable: number }[] = [];
let crPrev: ReturnType<typeof computeControlState> | null = null;
let crSelectedNode: number | null = null;
let crToastTimer = 0;
const sessionStart = Date.now();

function crToast(message: string): void {
  const toast = el('cr-toast');
  toast.textContent = message;
  toast.hidden = false;
  toast.classList.remove('show'); void toast.offsetWidth; toast.classList.add('show');
  window.clearTimeout(crToastTimer);
  crToastTimer = window.setTimeout(() => { toast.hidden = true; }, 4200);
}
function crLog(message: string): void {
  const time = new Date().toLocaleTimeString('en-GB');
  crEvents.unshift(`${time} — ${message}`);
  if (crEvents.length > 8) crEvents.length = 8;
  el('event-log').innerHTML = crEvents.map((e) => `<li>${escapeHtml(e)}</li>`).join('');
}
function drawCrGraph(): void {
  const canvas = el<HTMLCanvasElement>('cr-graph');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const W = canvas.width, H = canvas.height, pad = 26;
  ctx.clearRect(0, 0, W, H);
  const y = (v: number) => H - pad - (v / 10) * (H - pad * 2);
  // Safe zone >= 6.
  ctx.fillStyle = 'rgba(30,158,87,.14)';
  ctx.fillRect(pad, y(10), W - pad * 2, y(6) - y(10));
  ctx.strokeStyle = 'rgba(211,58,44,.75)';
  ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.moveTo(pad, y(6)); ctx.lineTo(W - pad, y(6)); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--muted') || '#666';
  ctx.font = '600 17px system-ui';
  ctx.fillText('10', 2, y(10) + 6); ctx.fillText('6', 8, y(6) + 6); ctx.fillText('0', 8, y(0) + 6);
  if (crHistory.length === 0) return;
  const t0 = crHistory[0]?.t ?? 0;
  const span = Math.max(1000, (crHistory[crHistory.length - 1]?.t ?? t0) - t0);
  const x = (t: number) => pad + ((t - t0) / span) * (W - pad * 2 - 8);
  ctx.strokeStyle = '#0d9488'; ctx.lineWidth = 3.5; ctx.lineJoin = 'round';
  ctx.beginPath();
  crHistory.forEach((pt, i) => { if (i === 0) ctx.moveTo(x(pt.t), y(pt.usable)); else ctx.lineTo(x(pt.t), y(pt.usable)); });
  ctx.stroke();
  for (const pt of crHistory) {
    ctx.fillStyle = pt.usable >= 6 ? '#0d9488' : '#d33a2c';
    ctx.beginPath(); ctx.arc(x(pt.t), y(pt.usable), 5, 0, Math.PI * 2); ctx.fill();
  }
}
function updateDashboard(): void {
  const c = computeControlState({
    states: [...shardStates],
    shardSize: manifest ? manifest.shardSize : null,
    originalLength: manifest ? manifest.originalLength : 0,
    attempts: recoveryAttempts,
    compressionFiles: compressionResults.length,
    reportBuilt: lastReport !== null,
  });
  const statusEl = el('cr-status');
  const statusText = { idle: 'IDLE — NO FILE', running: 'LINE RUNNING', 'at-risk': 'AT RISK — 6 / 10', stopped: 'LINE STOPPED — ON HOLD' }[c.status];
  statusEl.textContent = statusText;
  statusEl.className = `cr-status ${c.status}`;
  const alarm = el('cr-alarm');
  alarm.hidden = c.alarm === null;
  alarm.textContent = c.alarm ?? '';
  el('cr-file').textContent = manifest
    ? `${manifest.fileName} · ${formatBytes(manifest.originalLength)}`
    : 'No file encoded yet — press Encode a file';
  el('cr-usable').textContent = manifest ? `${c.usable} / 10` : '— / 10';
  el('cr-margin').textContent = manifest ? (c.margin >= 0 ? `+${c.margin}` : `${c.margin}`) : '—';
  el('cr-score').textContent = c.readinessScore === null ? '—' : `${c.readinessScore} / 100`;
  el<HTMLElement>('cr-score-bar').style.width = `${c.readinessScore ?? 0}%`;
  el('cr-stored').textContent = c.usableStoredBytes === null ? '—' : formatBytes(c.usableStoredBytes);
  el('cr-atrisk').textContent = c.unavailableBytes === null ? '—' : formatBytes(c.unavailableBytes);
  el('cr-ratio').textContent = manifest
    ? `${manifest.compression} ${formatRatio(manifest.compressedLength === 0 ? 0 : manifest.originalLength / manifest.compressedLength)}`
    : compressionResults.length ? `${compressionResults.length} file(s) measured` : '—';
  el('cr-attempts').textContent = `${c.attemptsPassed} / ${c.attemptsTotal}`;
  el('cr-report').textContent = lastReport ? 'built + signed' : 'not built';
  el('map-core').innerHTML = `<b>${manifest ? `${c.usable} / 10` : '6 / 10'}</b><small>${manifest ? 'USABLE' : 'REED-SOLOMON'}</small>`;
  // Floor map nodes + pipes follow the same states.
  document.querySelectorAll<HTMLButtonElement>('[data-map-node]').forEach((node) => {
    const i = Number(node.dataset.mapNode);
    node.className = `map-node state-${shardStates[i]}${crSelectedNode === i ? ' selected' : ''}`;
    node.setAttribute('aria-label', `${i + 1} ${i < 6 ? 'DATA' : 'PARITY'} node, ${shardStates[i]}`);
  });
  document.querySelectorAll<SVGLineElement>('[data-pipe]').forEach((pipe) => {
    const i = Number(pipe.dataset.pipe);
    pipe.setAttribute('class', `pipe state-${shardStates[i]}`);
  });
  renderNodePopover();
  // Process list: real pipeline states.
  const steps: [string, string, string][] = [
    ['Intake', manifest ? manifest.fileName : 'waiting for a file', manifest ? 'done' : 'wait'],
    ['Compress', manifest ? `${manifest.compression} · ${formatBytes(manifest.compressedLength)}` : 'not measured', manifest ? 'done' : 'wait'],
    ['Encrypt', manifest ? `AES-256-GCM · ${formatBytes(manifest.encryptedLength)}` : 'fresh key per file', manifest ? 'done' : 'wait'],
    ['Shatter', manifest ? `10 shards × ${formatBytes(manifest.shardSize)} · ${c.usable} usable` : '6 data + 4 parity', manifest ? (c.status === 'stopped' ? 'hold' : 'done') : 'wait'],
    ['Verify', c.attemptsTotal ? `${c.attemptsPassed}/${c.attemptsTotal} recoveries SHA-256 verified` : 'no recovery attempted', c.lastAttemptOk === null ? 'wait' : c.lastAttemptOk ? 'done' : 'hold'],
  ];
  el('process-list').innerHTML = steps.map(([name, detail, st]) =>
    `<li class="proc ${st}"><span class="proc-dot" aria-hidden="true"></span><div><b>${name}</b><small>${escapeHtml(detail)}</small></div><span class="proc-state">${st === 'done' ? 'DONE' : st === 'hold' ? 'ON HOLD' : 'WAITING'}</span></li>`).join('');
  el('batch-list').innerHTML = recoveryAttempts.length === 0
    ? '<li class="muted">No recovery batch yet.</li>'
    : [...recoveryAttempts].reverse().slice(0, 5).map((a, i) => {
        const down = a.states.filter((x) => x !== 'alive').length;
        return `<li class="${a.ok ? 'passed' : 'failed'}"><b>Batch ${String(recoveryAttempts.length - i).padStart(4, '0')}</b> ${a.ok ? 'PASSED' : 'FAILED'} · ${down} node(s) down</li>`;
      }).join('');
  // Price slider -> real monthly cost + Storage Math sync.
  const price = parseFloat(el<HTMLInputElement>('price-slider').value) || 0;
  el('price-val').textContent = `$${price.toFixed(3)}`;
  el('cr-monthly').textContent = manifest && c.totalStoredBytes !== null
    ? `All shards + manifest: $${(((c.totalStoredBytes + new TextEncoder().encode(JSON.stringify(manifest)).length) / (1024 ** 3)) * price).toFixed(6)}/month at your price (arithmetic, not a quote).`
    : 'Encode a file to see its real monthly cost at your price.';
  // History + events + toasts on real transitions.
  if (manifest && (crHistory.length === 0 || crHistory[crHistory.length - 1]?.usable !== c.usable)) {
    crHistory.push({ t: Date.now(), usable: c.usable });
    if (crHistory.length > 60) crHistory.shift();
  }
  drawCrGraph();
  if (crPrev && manifest) {
    if (c.usable !== crPrev.usable) crLog(`Usable shards ${crPrev.usable} → ${c.usable} (${c.lost} lost, ${c.corrupt} corrupt)`);
    if (c.status !== crPrev.status) {
      crLog(`Line status: ${statusText}`);
      crToast(c.status === 'stopped' ? 'Line stopped — recovery impossible below 6 shards.'
        : c.status === 'at-risk' ? 'At the limit — exactly 6 shards usable.'
        : c.status === 'running' ? 'Line running — recovery margin restored.' : statusText);
    }
    if (c.attemptsTotal !== crPrev.attemptsTotal) {
      crLog(c.lastAttemptOk ? 'Recovery PASSED, SHA-256 verified' : 'Recovery FAILED');
      crToast(c.lastAttemptOk ? 'File recovered — SHA-256 verified.' : 'Recovery failed — see Shard Lab.');
    }
  }
  crPrev = c;
}
function renderNodePopover(): void {
  const pop = el('node-popover');
  if (crSelectedNode === null) { pop.hidden = true; return; }
  const i = crSelectedNode;
  const state = shardStates[i];
  pop.hidden = false;
  pop.innerHTML = `<div class="pop-head"><b>Node ${i + 1}</b><span class="pop-state state-${state}">${state.toUpperCase()}</span></div>
    <p>${i < 6 ? 'Data' : 'Parity'} shard${manifest ? ` · ${formatBytes(manifest.shardSize)}<br />SHA-256 <code>${manifest.shardSha256[i]?.slice(0, 24)}…</code>` : ' · encode a file first'}</p>
    <div class="row">
      <button type="button" data-pop="lost" ${manifest ? '' : 'disabled'}>${state === 'lost' ? 'Restore node' : 'Kill node'}</button>
      <button type="button" data-pop="corrupt" ${manifest ? '' : 'disabled'}>${state === 'corrupt' ? 'Repair node' : 'Corrupt node'}</button>
      <button type="button" data-pop="close">Close</button>
    </div>`;
  pop.onkeydown = (e) => {
    if (e.key === 'Escape') { crSelectedNode = null; updateDashboard(); }
  };
  pop.querySelectorAll<HTMLButtonElement>('[data-pop]').forEach((b) => {
    b.addEventListener('click', () => {
      const action = b.dataset.pop;
      if (action === 'close') { crSelectedNode = null; updateDashboard(); return; }
      const next = action as ShardState;
      shardStates[i] = shardStates[i] === next ? 'alive' : next;
      crLog(`Node ${i + 1} ${shardStates[i] === 'alive' ? 'restored' : shardStates[i]}`);
      renderNodes();
    });
  });
}
document.querySelectorAll<HTMLButtonElement>('[data-map-node]').forEach((node) => {
  node.addEventListener('click', () => { crSelectedNode = Number(node.dataset.mapNode); updateDashboard(); });
});
el('cr-encode').addEventListener('click', () => {
  showScreen('shard');
  el('screen-shard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  el<HTMLInputElement>('shard-input').click();
});
el('cr-kill4').addEventListener('click', () => el<HTMLButtonElement>('kill-4').click());
el('cr-kill5').addEventListener('click', () => el<HTMLButtonElement>('kill-5').click());
el('cr-reset').addEventListener('click', () => el<HTMLButtonElement>('reset-nodes').click());
el('cr-recover').addEventListener('click', () => el<HTMLButtonElement>('recover').click());
el<HTMLInputElement>('price-slider').addEventListener('input', (e) => {
  const v = (e.target as HTMLInputElement).value;
  el<HTMLInputElement>('price-per-gb').value = v;
  if (manifest) renderMath();
  updateDashboard();
});
document.querySelectorAll<HTMLButtonElement>('[data-cr-goto]').forEach((b) => {
  b.addEventListener('click', () => {
    showScreen(b.dataset.crGoto ?? 'compression');
    el(`screen-${b.dataset.crGoto}`).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});
// Floor map pan + zoom (dairy standard), mini-map box follows.
let mapScale = 1, mapX = 0, mapY = 0;
function applyMapTransform(): void {
  el('map-world').style.transform = `translate(${mapX}px, ${mapY}px) scale(${mapScale})`;
  const box = el('cr-mini-box');
  box.style.width = `${Math.min(100, 100 / mapScale)}%`;
  box.style.height = `${Math.min(100, 100 / mapScale)}%`;
  box.style.left = `${Math.max(0, Math.min(100 - 100 / mapScale, 50 - 50 / mapScale - mapX / 8))}%`;
  box.style.top = `${Math.max(0, Math.min(100 - 100 / mapScale, 50 - 50 / mapScale - mapY / 8))}%`;
}
{
  const viewport = el('map-viewport');
  let dragging = false, startX = 0, startY = 0, baseX = 0, baseY = 0, moved = 0;
  viewport.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragging = true; moved = 0; startX = e.clientX; startY = e.clientY; baseX = mapX; baseY = mapY;
    viewport.setPointerCapture(e.pointerId);
  });
  viewport.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    moved = Math.max(moved, Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY));
    mapX = baseX + (e.clientX - startX); mapY = baseY + (e.clientY - startY);
    applyMapTransform();
  });
  viewport.addEventListener('pointerup', () => { dragging = false; });
  viewport.addEventListener('pointercancel', () => { dragging = false; });
  viewport.addEventListener('wheel', (e) => {
    // Plain scroll must keep scrolling the page; only Ctrl/Cmd+wheel zooms
    // the floor, so the map never traps the page scroll.
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    mapScale = Math.max(0.7, Math.min(2.4, mapScale * (e.deltaY < 0 ? 1.1 : 0.9)));
    applyMapTransform();
  }, { passive: false });
  viewport.addEventListener('keydown', (e) => {
    const step = 24;
    if (e.key === 'ArrowLeft') mapX += step;
    else if (e.key === 'ArrowRight') mapX -= step;
    else if (e.key === 'ArrowUp') mapY += step;
    else if (e.key === 'ArrowDown') mapY -= step;
    else if (e.key === '+' || e.key === '=') mapScale = Math.min(2.4, mapScale * 1.2);
    else if (e.key === '-' || e.key === '_') mapScale = Math.max(0.7, mapScale / 1.2);
    else if (e.key === '0') { mapScale = 1; mapX = 0; mapY = 0; }
    else return;
    e.preventDefault();
    applyMapTransform();
  });
  el('zoom-in').addEventListener('click', () => { mapScale = Math.min(2.4, mapScale * 1.2); applyMapTransform(); });
  el('zoom-out').addEventListener('click', () => { mapScale = Math.max(0.7, mapScale / 1.2); applyMapTransform(); });
  el('zoom-reset').addEventListener('click', () => { mapScale = 1; mapX = 0; mapY = 0; applyMapTransform(); });
}
window.setInterval(() => {
  const secs = Math.floor((Date.now() - sessionStart) / 1000);
  el('cr-clock').textContent =
    `${new Date().toLocaleTimeString('en-GB')} · session ${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
}, 1000);
crLog('Control room ready — encode a file to start the line');
updateDashboard();
applyMapTransform();

// UI v4 motion layer.
initMotion();

// ------------------------------------------------------------ compression UI
async function runCompression(files: File[]): Promise<void> {
  if (files.length === 0 || busy) return;
  clearError();
  const warning = sizeWarning(files);
  const warningBox = el('compression-warning');
  warningBox.hidden = warning === null;
  warningBox.textContent = warning ?? '';

  setBusy(true, 'Starting compression test…');
  try {
    for (const file of files) {
      const buffer = await file.arrayBuffer();
      const result = await callWorker<CompressionFileResult>(
        { type: 'compress', name: file.name, buffer },
        [buffer],
        updateStage,
      );
      compressionResults.push(result);
      renderCompression();
    }
  } catch (err) {
    showError(
      `Compression failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    setBusy(false);
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] as number)
    : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

function bestOf(result: CompressionFileResult) {
  return result.methods.find((m) => m.method === result.bestMethod);
}

function fileTypeOf(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (['txt', 'md', 'log', 'csv', 'json', 'xml', 'html', 'css', 'js', 'ts'].includes(ext))
    return 'Text / code';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'heic', 'svg'].includes(ext))
    return 'Image';
  if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) return 'Video';
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(ext)) return 'Audio';
  if (['zip', 'gz', 'zst', 'rar', '7z', 'xz', 'bz2'].includes(ext))
    return 'Archive (already compressed)';
  if (['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt'].includes(ext))
    return 'Document';
  return 'Other / unknown';
}

function compressionStatsHtml(): string {
  const results = compressionResults;
  const totalOriginal = results.reduce((s, r) => s + r.originalLength, 0);
  const totalBest = results.reduce(
    (s, r) => s + (bestOf(r)?.compressedLength ?? 0),
    0,
  );
  const medianBest = median(results.map((r) => bestOf(r)?.ratio ?? 0));
  const medianCells = (['none', 'gzip', 'zstd'] as const)
    .map((method) => {
      const value = median(
        results.map(
          (r) => r.methods.find((m) => m.method === method)?.ratio ?? 0,
        ),
      );
      return `<tr><th scope="row">Median per-file ratio (${method})</th><td>${formatRatio(value)}</td></tr>`;
    })
    .join('');

  // Dominance warning: one file can make the total ratio meaningless.
  let warning = '';
  if (results.length > 1 && totalOriginal > 0) {
    const byOriginal = [...results].sort(
      (a, b) => b.originalLength - a.originalLength,
    )[0] as CompressionFileResult;
    const originalShare = byOriginal.originalLength / totalOriginal;
    const byBest = [...results].sort(
      (a, b) =>
        (bestOf(b)?.compressedLength ?? 0) - (bestOf(a)?.compressedLength ?? 0),
    )[0] as CompressionFileResult;
    const bestShare =
      totalBest === 0 ? 0 : (bestOf(byBest)?.compressedLength ?? 0) / totalBest;
    if (originalShare >= 0.5 || bestShare >= 0.5) {
      const dominant = originalShare >= bestShare ? byOriginal : byBest;
      const share = Math.max(originalShare, bestShare);
      warning = `
      <div class="warning" role="alert">
        <strong>Warning: the total ratio is dominated by one file.</strong>
        “${escapeHtml(dominant.name)}” is ${(share * 100).toFixed(1)}% of the
        ${originalShare >= bestShare ? 'original' : 'compressed'} total, so the
        total ratio mostly describes that one file, not the set. Use the
        median per-file ratio and the per-type ratios below instead.
      </div>`;
    }
  }

  const byType = new Map<string, CompressionFileResult[]>();
  for (const r of results) {
    const type = fileTypeOf(r.name);
    byType.set(type, [...(byType.get(type) ?? []), r]);
  }
  const typeRows = [...byType.entries()]
    .map(([type, files]) => {
      const original = files.reduce((s, r) => s + r.originalLength, 0);
      const best = files.reduce(
        (s, r) => s + (bestOf(r)?.compressedLength ?? 0),
        0,
      );
      const med = median(files.map((r) => bestOf(r)?.ratio ?? 0));
      return `<tr>
        <th scope="row">${escapeHtml(type)}</th>
        <td>${files.length}</td>
        <td>${formatBytes(original)}</td>
        <td>${formatBytes(best)}</td>
        <td>${formatRatio(best === 0 ? 0 : original / best)}</td>
        <td>${formatRatio(med)}</td>
      </tr>`;
    })
    .join('');

  return `
    ${warning}
    <h3>Ratio summary (standard methods, your files)</h3>
    <div class="table-scroll">
    <table>
      <caption>Total ratio can mislead when one file dominates; the median treats every file equally.</caption>
      <tbody>
        <tr><th scope="row">Total ratio (each file's smallest method)</th>
            <td>${formatRatio(totalBest === 0 ? 0 : totalOriginal / totalBest)} — ${formatBytes(totalOriginal)} to ${formatBytes(totalBest)}</td></tr>
        <tr><th scope="row"><strong>Median per-file ratio (smallest method)</strong></th>
            <td><strong class="count-up" data-count="${medianBest}" data-decimals="3" data-suffix=" : 1">${formatRatio(medianBest)}</strong></td></tr>
        ${medianCells}
      </tbody>
    </table>
    </div>
    <h3>Ratio by file type</h3>
    <div class="table-scroll">
    <table>
      <thead><tr>
        <th scope="col">File type</th><th scope="col">Files</th>
        <th scope="col">Original</th><th scope="col">Smallest total</th>
        <th scope="col">Type total ratio</th><th scope="col">Type median ratio</th>
      </tr></thead>
      <tbody>${typeRows}</tbody>
    </table>
    </div>`;
}

function renderCompression(): void {
  const container = el('compression-results');
  if (compressionResults.length === 0) {
    container.innerHTML = '<p class="empty">No files tested yet.</p>';
    return;
  }
  const rows = compressionResults
    .map((result) => {
      const cells = result.methods
        .map(
          (m) => `
          <td class="${m.method === result.bestMethod ? 'best' : ''}">
            ${formatBytes(m.compressedLength)}<br />
            <span class="muted">${formatRatio(m.ratio)} · ${formatMs(m.timeMs)}</span>
          </td>`,
        )
        .join('');
      return `<tr>
        <th scope="row">${escapeHtml(result.name)}</th>
        <td>${formatBytes(result.originalLength)}</td>
        ${cells}
        <td><strong>${result.bestMethod}</strong></td>
      </tr>`;
    })
    .join('');

  const totalOriginal = compressionResults.reduce(
    (sum, r) => sum + r.originalLength,
    0,
  );
  const totalBest = compressionResults.reduce((sum, r) => {
    const best = r.methods.find((m) => m.method === r.bestMethod);
    return sum + (best?.compressedLength ?? 0);
  }, 0);
  const totalCells = (['none', 'gzip', 'zstd'] as const)
    .map((method) => {
      const total = compressionResults.reduce(
        (sum, r) =>
          sum +
          (r.methods.find((m) => m.method === method)?.compressedLength ??
            0),
        0,
      );
      const ratio = total === 0 ? 0 : totalOriginal / total;
      return `<td>${formatBytes(total)}<br /><span class="muted">${formatRatio(ratio)}</span></td>`;
    })
    .join('');

  container.innerHTML = `
    <div class="table-scroll">
    <table>
      <caption>Measured compression per file. The smallest result per file is highlighted.</caption>
      <thead>
        <tr>
          <th scope="col">File</th><th scope="col">Original</th>
          <th scope="col">None</th><th scope="col">gzip</th>
          <th scope="col">Zstandard</th><th scope="col">Smallest</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr>
          <th scope="row">Total (${compressionResults.length} file${compressionResults.length === 1 ? '' : 's'})</th>
          <td>${formatBytes(totalOriginal)}</td>
          ${totalCells}
          <td>${formatBytes(totalBest)}<br /><span class="muted">${formatRatio(totalBest === 0 ? 0 : totalOriginal / totalBest)} using each file's smallest</span></td>
        </tr>
      </tfoot>
    </table>
    </div>
    ${compressionDashboardHtml()}${compressionStatsHtml()}`;
  updateDashboard();
}

el('clear-compression').addEventListener('click', () => {
  compressionResults = [];
  renderCompression();
  updateDashboard();
});
const dropZone = el('drop-zone');
const compressionInput = el<HTMLInputElement>('compression-input');
dropZone.addEventListener('click', (event) => {
  if ((event.target as HTMLElement).closest('button')) return;
  compressionInput.click();
});
el('choose-compression').addEventListener('click', () => compressionInput.click());
dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', () =>
  dropZone.classList.remove('drag-over'),
);
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('drag-over');
  void runCompression([...(event.dataTransfer?.files ?? [])]);
});
compressionInput.addEventListener('change', () => {
  void runCompression([...(compressionInput.files ?? [])]);
  compressionInput.value = '';
});

// ---------------------------------------------------------------- shard lab
async function runEncode(file: File): Promise<void> {
  if (busy) return;
  clearError();
  const warning = sizeWarning([file]);
  const warningBox = el('shard-warning');
  warningBox.hidden = warning === null;
  warningBox.textContent = warning ?? '';

  setBusy(true, 'Starting encode…');
  try {
    const buffer = await file.arrayBuffer();
    const result = await callWorker<{ manifest: Manifest; timeMs: number }>(
      { type: 'encode', name: file.name, buffer },
      [buffer],
      updateStage,
    );
    manifest = result.manifest;
    cancelDrill('Drill cancelled: a new file was encoded.');
    recoveryAttempts = [];
    shardStates = Array.from({ length: 10 }, () => 'alive');
    if (recoveredUrl) URL.revokeObjectURL(recoveredUrl);
    recoveredUrl = null;
    el('recover-result').innerHTML = '';
    renderShardLab(result.timeMs);
    renderMath();
  } catch (err) {
    showError(
      `Encode failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    setBusy(false);
  }
}

function usableCount(): number {
  return shardStates.filter((s) => s === 'alive').length;
}

function renderShardLab(encodeTimeMs?: number): void {
  if (!manifest) return;
  el('shard-empty').hidden = true;
  el('shard-main').hidden = false;
  const totalStored = manifest.shardSize * 10;
  el('shard-summary').innerHTML = `
    <p>
      <strong>${escapeHtml(manifest.fileName)}</strong> —
      original ${formatBytes(manifest.originalLength)},
      compressed with ${manifest.compression} to
      ${formatBytes(manifest.compressedLength)},
      encrypted ${formatBytes(manifest.encryptedLength)},
      10 shards of ${formatBytes(manifest.shardSize)} each
      (total stored ${formatBytes(totalStored)}).
      ${encodeTimeMs !== undefined ? `Encode took ${formatMs(encodeTimeMs)}.` : ''}
    </p>
    <p class="muted">Original SHA-256: <code>${manifest.originalSha256}</code></p>`;
  el('manifest-json').textContent = JSON.stringify(manifest, null, 2);
  renderNodes();
}

function renderNodes(): void {
  if (!manifest) return;
  const nodes = el('nodes');
  nodes.innerHTML = shardStates
    .map((state, i) => {
      const kind = i < 6 ? 'Data' : 'Parity';
      return `
      <div class="node state-${state}" style="--i:${i}">
        <h3>Node ${i + 1}</h3>
        <p class="muted">${kind} shard · ${formatBytes(manifest?.shardSize ?? 0)}</p>
        <p class="muted hash">SHA-256 ${manifest?.shardSha256[i]?.slice(0, 16)}…</p>
        <p class="node-state">${state === 'alive' ? 'Alive' : state === 'lost' ? 'Lost' : 'Corrupt (byte 0 flipped)'}</p>
        <div class="node-buttons">
          <button type="button" data-node="${i}" data-action="lost"
            aria-pressed="${state === 'lost'}" data-busy-disable>
            ${state === 'lost' ? 'Restore' : 'Kill'}
          </button>
          <button type="button" data-node="${i}" data-action="corrupt"
            aria-pressed="${state === 'corrupt'}" data-busy-disable>
            ${state === 'corrupt' ? 'Repair' : 'Corrupt'}
          </button>
        </div>
      </div>`;
    })
    .join('');
  nodes
    .querySelectorAll<HTMLButtonElement>('button[data-node]')
    .forEach((button) => {
      button.addEventListener('click', () => {
        const index = Number(button.dataset.node);
        const action = button.dataset.action as ShardState;
        shardStates[index] =
          shardStates[index] === action ? 'alive' : action;
        renderNodes();
      });
    });
  updateDashboard();
  const usable = usableCount();
  el('usable-count').textContent =
    `${usable} of 10 shards usable (alive). At least 6 are required to recover. ` +
    (usable >= 6
      ? 'Recovery should succeed.'
      : 'Recovery will fail — that is the real limit.');
}

el<HTMLInputElement>('shard-input').addEventListener('change', (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (file) void runEncode(file);
});

el('kill-4').addEventListener('click', () => {
  shardStates = shardStates.map((_, i) => (i < 4 ? 'lost' : 'alive'));
  renderNodes();
});
el('kill-5').addEventListener('click', () => {
  shardStates = shardStates.map((_, i) => (i < 5 ? 'lost' : 'alive'));
  renderNodes();
});
el('reset-nodes').addEventListener('click', () => {
  shardStates = Array.from({ length: 10 }, () => 'alive');
  renderNodes();
});

el('recover').addEventListener('click', () => {
  if (busy || !manifest) return;
  clearError();
  setBusy(true, 'Recovering…');
  void (async () => {
    try {
      const result = await callWorker<{
        ok: true;
        missingShards: number[];
        corruptShards: number[];
        recoveredLength: number;
        sha256: string;
        fileName: string;
        timeMs: number;
        buffer: ArrayBuffer;
      }>({ type: 'recover', states: [...shardStates] }, [], updateStage);
      recoveryAttempts.push({
        at: new Date().toISOString(),
        states: [...shardStates],
        ok: true,
        missingShards: result.missingShards,
        corruptShards: result.corruptShards,
      });
      finishDrill(true);
      if (recoveredUrl) URL.revokeObjectURL(recoveredUrl);
      recoveredUrl = URL.createObjectURL(
        new Blob([result.buffer], { type: 'application/octet-stream' }),
      );
      el('recover-result').innerHTML = `
        <div class="success" role="status">
          <p><strong>Recovery succeeded</strong> in ${formatMs(result.timeMs)}.</p>
          <p>Recovered ${formatBytes(result.recoveredLength)}.
          SHA-256 matches the original: <code>${result.sha256}</code></p>
          <p>Missing shards: ${result.missingShards.length ? result.missingShards.map((i) => i + 1).join(', ') : 'none'}.
          Corrupt shards caught by hash: ${result.corruptShards.length ? result.corruptShards.map((i) => i + 1).join(', ') : 'none'}.</p>
          <p><a href="${recoveredUrl}" download="${escapeHtml(result.fileName)}">Download recovered file</a></p>
        </div>`;
    } catch (err) {
      recoveryAttempts.push({
        at: new Date().toISOString(),
        states: [...shardStates],
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      finishDrill(false);
      el('recover-result').innerHTML = `
        <div class="failure" role="alert">
          <p><strong>Recovery failed.</strong></p>
          <p>${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
        </div>`;
    } finally {
      setBusy(false);
      updateDashboard();
    }
  })();
});

// --------------------------------------------------------------- storage math
function renderMath(): void {
  const container = el('math-results');
  if (!manifest) {
    container.innerHTML =
      '<p class="empty">Encode a file in the Shard Lab first; its real numbers will appear here.</p>';
    return;
  }
  const m = manifest;
  const shardsTotal = m.shardSize * 10;
  // Manifest (metadata) size: the exact JSON bytes of the manifest object.
  const manifestBytes = new TextEncoder().encode(
    JSON.stringify(m),
  ).length;
  const totalStored = shardsTotal + manifestBytes;
  const storedRatio = m.originalLength === 0 ? 0 : totalStored / m.originalLength;
  const shardsOnlyRatio =
    m.originalLength === 0 ? 0 : shardsTotal / m.originalLength;
  const compressionRatio =
    m.compressedLength === 0 ? 0 : m.originalLength / m.compressedLength;
  const encryptionOverhead = m.encryptedLength - m.compressedLength;
  const shardPadding = m.shardSize * 6 - m.encryptedLength;
  const verdict =
    m.originalLength === 0
      ? 'The original file is empty, so a ratio is not meaningful; the stored shards still take the bytes shown above.'
      : storedRatio < 1
        ? `For this file, storing all 10 shards plus the manifest takes ${storedRatio.toFixed(3)}× the original size — compression saved more than erasure coding added.`
        : `For this file, storing all 10 shards plus the manifest takes ${storedRatio.toFixed(3)}× the original size — erasure-coding overhead is larger than what compression saved.`;

  const measurementRows = m.compressionMeasurements
    .map(
      (measurement) => `<tr>
        <th scope="row">${measurement.method}${measurement.method === m.compression ? ' (used)' : ''}</th>
        <td>${formatBytes(measurement.compressedLength)}</td>
        <td>${formatRatio(measurement.ratio)}</td>
      </tr>`,
    )
    .join('');

  container.innerHTML = `
    <p>File: <strong>${escapeHtml(m.fileName)}</strong></p>
    <div class="table-scroll">
    <table>
      <caption>Storage math from the real manifest</caption>
      <tbody>
        <tr><th scope="row">Original size</th><td>${formatBytes(m.originalLength)}</td></tr>
        <tr><th scope="row">Compressed size (${m.compression})</th><td>${formatBytes(m.compressedLength)} — ratio ${formatRatio(compressionRatio)}</td></tr>
        <tr><th scope="row">Encrypted size</th><td>${formatBytes(m.encryptedLength)} (AES-GCM overhead ${encryptionOverhead} B)</td></tr>
        <tr><th scope="row">Shard size</th><td>${formatBytes(m.shardSize)} × 10 shards (6 data + 4 parity)</td></tr>
        <tr><th scope="row">Shard padding</th><td>${formatBytes(shardPadding)} (6 × shard size − encrypted size)</td></tr>
        <tr><th scope="row">Shards total (all 10 shards)</th><td>${formatBytes(shardsTotal)}${m.originalLength === 0 ? '' : ` — ${shardsOnlyRatio.toFixed(3)}× original`}</td></tr>
        <tr><th scope="row">Manifest (metadata) size</th><td>${formatBytes(manifestBytes)} (exact JSON bytes of the manifest; contains no key)</td></tr>
        <tr><th scope="row">Total stored (shards + manifest)</th><td><strong>${formatBytes(totalStored)}</strong> = ${formatBytes(shardsTotal)} + ${formatBytes(manifestBytes)}</td></tr>
        <tr><th scope="row">Total stored ÷ original</th><td><strong>${m.originalLength === 0 ? '— (empty file)' : `<span class="count-up" data-count="${storedRatio}" data-decimals="3" data-suffix="×">${storedRatio.toFixed(3)}×</span>`}</strong> (shards + manifest)</td></tr>
        ${costRows(totalStored, m.originalLength)}
        <tr><th scope="row">Erasure-coding factor alone</th><td>10 ÷ 6 = ${(10 / 6).toFixed(3)}× the encrypted size, before padding</td></tr>
      </tbody>
    </table>
    </div>
    <p class="verdict">${verdict}</p>
    <h3>Compression measurements for this file</h3>
    <div class="table-scroll">
    <table>
      <thead><tr><th scope="col">Method</th><th scope="col">Size</th><th scope="col">Ratio</th></tr></thead>
      <tbody>${measurementRows}</tbody>
    </table>
    </div>
    <p class="muted">
      Note: shards and manifest are counted separately above and added
      together. A real network may also store replicas or proofs; those
      are not measured here.
    </p>`;
}

// ---------------------------------------------------------- claim scorecard
function standardMeasureHtml(kind: string): string {
  if (kind === 'compression') {
    if (compressionResults.length === 0) {
      return 'Standard methods (gzip/Zstandard), your files: <strong>not measured yet</strong> — run the Compression Test first. This is not a B-Code result.';
    }
    const med = median(compressionResults.map((r) => bestOf(r)?.ratio ?? 0));
    const repetitive = med > 50;
    return (
      `Standard methods (gzip/Zstandard), your files: median per-file ` +
      `ratio <strong>${formatRatio(med)}</strong> across ` +
      `${compressionResults.length} file(s), smallest method each. ` +
      (repetitive
        ? '<strong>This data is highly compressible (likely repetitive), so no conclusion is drawn from it.</strong> '
        : '') +
      'This is a standard-method measurement only, not a B-Code result and not a verdict on the claim.'
    );
  }
  if (kind === 'recovery') {
    if (recoveryAttempts.length === 0) {
      return 'Standard method (Reed-Solomon 6+4), your file: <strong>not measured yet</strong> — encode a file in the Shard Lab and press Recover. This is not a B-Code result.';
    }
    const lines = recoveryAttempts.map((a) => {
      const lost = a.states.filter((s) => s !== 'alive').length;
      return a.ok
        ? `recovered with ${lost} of 10 shards unavailable (SHA-256 verified)`
        : `failed with ${lost} of 10 shards unavailable`;
    });
    return (
      `Standard method (Reed-Solomon 6+4), your file: ${lines.join('; ')}. ` +
      'This is a standard-method measurement only, not a B-Code result and not a verdict on the claim.'
    );
  }
  if (kind === 'storage') {
    if (!manifest) {
      return 'Standard methods, your file: <strong>not measured yet</strong> — encode a file in the Shard Lab; Storage Math then shows shards + manifest bytes. This is not a B-Code result.';
    }
    const shardsTotal = manifest.shardSize * 10;
    const manifestBytes = new TextEncoder().encode(
      JSON.stringify(manifest),
    ).length;
    const ratio =
      manifest.originalLength === 0
        ? '— (empty file)'
        : `${((shardsTotal + manifestBytes) / manifest.originalLength).toFixed(3)}×`;
    return (
      `Standard methods, your file: total stored (shards + manifest) is ` +
      `<strong>${ratio}</strong> the original size ` +
      `(${formatBytes(shardsTotal)} shards + ${formatBytes(manifestBytes)} manifest). ` +
      'This is a standard-method measurement only, not a B-Code result and not a verdict on the claim.'
    );
  }
  return 'No standard-method substitute is shown for this claim.';
}

function scorecardData() {
  return CLAIMS.map((claim) => ({
    id: claim.id,
    claim: claim.claim,
    sourceDocument: claim.sourceDocument,
    sourceUrl: claim.sourceUrl,
    sourceNote: claim.sourceNote,
    verdict: claim.verdict,
    whyNotTestable: claim.whyNotTestable,
    standardMethodResult: standardMeasureHtml(claim.standardMeasure).replace(
      /<[^>]+>/g,
      '',
    ),
  }));
}

function renderBotanikaPublic(): void {
  el('botanika-public').innerHTML = `
    <article class="claim botanika-public">
      <h3>Botanika public data — checked ${BOTANIKA_CHECKED_DATE}</h3>
      <p>Only facts from Botanika's own public pages, each with its source.
      No public Botanika API or live network-stats feed was found on the
      checked date, so this is a <strong>dated snapshot, not live
      telemetry</strong>. Where Botanika publishes no number, none is shown.</p>
      ${BOTANIKA_PUBLIC_FACTS.map((f) => `
        <div class="botanika-fact">
          <h4>${escapeHtml(f.title)}</h4>
          <p>${escapeHtml(f.detail)}</p>
          <p class="muted">${escapeHtml(f.kind)} · Checked ${BOTANIKA_CHECKED_DATE} ·
            <a href="${f.sourceUrl}" target="_blank" rel="noopener noreferrer">${escapeHtml(f.sourceName)}</a></p>
        </div>`).join('')}
      <h4>Not publicly available — no number shown</h4>
      <ul>${BOTANIKA_NOT_AVAILABLE.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>
    </article>`;
}

function renderScorecard(): void {
  renderBotanikaPublic();
  el('scorecard-results').innerHTML = CLAIMS.map(
    (claim) => `
    <article class="claim">
      <h3>${escapeHtml(claim.claim)}</h3>
      <p class="muted">Source: ${escapeHtml(claim.sourceDocument)} —
        <a href="${claim.sourceUrl}" target="_blank" rel="noopener noreferrer">source document</a></p>
      <p class="muted">${escapeHtml(claim.sourceNote)}</p>
      <p>Verdict: <strong class="verdict-cannot">${claim.verdict}</strong></p>
      <p>${escapeHtml(claim.whyNotTestable)}</p>
      <p class="standard-result"><span class="standard-label">Standard methods, separately:</span>
        ${standardMeasureHtml(claim.standardMeasure)}</p>
    </article>`,
  ).join('');
}

// ------------------------------------------------------------------- report
function download(nameIn: string, content: string, type: string): void {
  const name = nameIn.replace(/[\\/:*?"<>|]/g, '_');
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

el('build-report').addEventListener('click', () => {
  if (busy) return;
  clearError();
  setBusy(true, 'Signing report…');
  void (async () => {
    try {
      const payload: Record<string, unknown> = {
        tool: 'Verishard',
        independentTool: true,
        officialBotanikaProduct: false,
        generatedAt: new Date().toISOString(),
        methods:
          'Standard methods only: none/gzip (fflate, MIT), Zstandard (@bokuweb/zstd-wasm, MIT + BSD-3-Clause), AES-256-GCM + SHA-256 (WebCrypto), Reed-Solomon 6+4 (@digitaldefiance/reed-solomon-erasure.wasm, MIT). B-Code is not public and was not tested.',
        compressionResults,
        compressionSummary:
          compressionResults.length === 0
            ? null
            : {
                files: compressionResults.length,
                medianPerFileRatioSmallestMethod: median(
                  compressionResults.map((r) => bestOf(r)?.ratio ?? 0),
                ),
                note: 'No verdict is drawn from demo or repetitive data. Highly compressible data is flagged in the scorecard.',
              },
        shardLabManifest: manifest,
        recoveryAttempts,
        claimScorecard: scorecardData(),
        botanikaPublicData: {
          checkedDate: BOTANIKA_CHECKED_DATE,
          note: 'Dated snapshot from official Botanika public pages. No public API or live network-stats feed was found on the checked date; unavailable items carry no number.',
          facts: BOTANIKA_PUBLIC_FACTS,
          notAvailable: BOTANIKA_NOT_AVAILABLE,
        },
        keyNote:
          'The AES encryption key is not in this report. It stayed only in worker memory.',
      };
      lastReport = await signReport(payload);
      updateDashboard();
      el<HTMLButtonElement>('download-json').disabled = false;
      el<HTMLButtonElement>('download-html').disabled = false;
      el('report-result').innerHTML = `
        <div class="success" role="status">
          <p><strong>Report built and signed</strong> at ${escapeHtml(lastReport.signedAt)}.</p>
          <p>${escapeHtml(SIGNATURE_EXPLANATION)}</p>
          <p>Compression files: ${compressionResults.length}.
          Shard Lab file: ${manifest ? escapeHtml(manifest.fileName) : 'none encoded'}.
          Recovery attempts: ${recoveryAttempts.length}.</p>
          <p>Download the JSON or HTML report, then check it on the Verify screen.</p>
        </div>`;
    } catch (err) {
      showError(
        `Report failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setBusy(false);
    }
  })();
});

/**
 * The report to download. With the redaction box ticked, file names and
 * hashes are removed and the redacted copy is signed fresh — editing an
 * already-signed report would break its signature.
 */
async function reportForDownload(): Promise<SignedReport | null> {
  if (!lastReport) return null;
  if (!el<HTMLInputElement>('redact-report').checked) return lastReport;
  const redacted = await signReport(redactReportPayload(lastReport.payload));
  el('report-result').innerHTML = `
    <div class="success" role="status">
      <p><strong>Redacted report downloaded.</strong> File names and hashes
      were removed before this copy was signed.</p>
      <p>Its key fingerprint is <code>${escapeHtml(redacted.keyFingerprint)}</code>
      — different from the original report, because it was signed again.</p>
    </div>`;
  return redacted;
}

el('download-json').addEventListener('click', () => {
  void (async () => {
    const report = await reportForDownload();
    if (!report) return;
    download(
      'verishard-report.json',
      JSON.stringify(report, null, 2),
      'application/json',
    );
  })();
});
el('download-html').addEventListener('click', () => {
  void (async () => {
    const report = await reportForDownload();
    if (!report) return;
    download('verishard-report.html', reportToHtml(report), 'text/html');
  })();
});

// ------------------------------------------------------------------- verify
let lastVerifyText: string | null = null;

async function runVerify(): Promise<void> {
  if (lastVerifyText === null) return;
  try {
    const expected = el<HTMLInputElement>('expected-fingerprint').value;
    // HTML reports are also rebuilt from their embedded signed JSON and
    // compared with the uploaded file exactly; a changed visible number
    // fails even when the embedded signature is untouched.
    const result = await verifyReportText(lastVerifyText, expected);
    // NO MATCH goes first, before any "Not changed" line: a report signed
    // by the wrong key must never read as good news at first glance.
    const noMatchLine =
      result.expectedMatch === false
        ? '<p class="no-match"><strong>NO MATCH</strong> — this report was signed by a different key than the one you expected. Do not trust it as the original.</p>'
        : '';
    const matchLine =
      result.expectedMatch === true
        ? '<p><strong>Expected fingerprint: MATCH</strong></p>'
        : '';
    el('verify-result').innerHTML = `
      <div class="${result.valid && result.expectedMatch !== false ? 'success' : 'failure'}" role="status">
        ${noMatchLine}
        <p>${escapeHtml(result.message)}</p>
        ${matchLine}
        ${result.signedAt ? `<p>Signed at: ${escapeHtml(result.signedAt)}</p>` : ''}
      </div>`;
  } catch (err) {
    el('verify-result').innerHTML = `
      <div class="failure" role="alert">
        <p><strong>Could not verify this file.</strong></p>
        <p>${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
      </div>`;
  }
}

el<HTMLInputElement>('verify-input').addEventListener('change', (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) {
    el('verify-result').innerHTML = '<div class="failure" role="alert"><strong>Report file is larger than 10 MB.</strong> A real Verishard report is far smaller; refusing to parse it.</div>';
    return;
  }
  void (async () => {
    try {
      lastVerifyText = await file.text();
      await runVerify();
    } catch (err) {
      lastVerifyText = null;
      el('verify-result').innerHTML = `
        <div class="failure" role="alert">
          <p><strong>Could not verify this file.</strong></p>
          <p>${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
        </div>`;
    }
  })();
});
el<HTMLInputElement>('expected-fingerprint').addEventListener('input', () => {
  void runVerify();
});

// ---------------------------------------------------------- fingerprint UI
let lastFingerprint: { name: string; size: number; sha256: string } | null = null;
function renderFingerprint(): void {
  const box = el('fingerprint-result');
  if (!lastFingerprint) { box.innerHTML = '<p class="empty">No file chosen yet.</p>'; return; }
  const expected = el<HTMLInputElement>('expected-hash').value.trim().toLowerCase().replace(/[\s:]/g, '');
  const verdict = expected === '' ? '' : !/^[0-9a-f]{64}$/.test(expected)
    ? '<div class="failure" role="alert"><strong>Not a SHA-256 fingerprint</strong> — expected 64 hex characters.</div>'
    : expected === lastFingerprint.sha256
    ? '<div class="success" role="status"><strong>MATCH</strong> — this file is bit-for-bit identical to the expected fingerprint.</div>'
    : '<div class="failure" role="alert"><strong>NO MATCH</strong> — this file differs from the expected fingerprint. Do not trust it as the same file.</div>';
  box.innerHTML = `<div class="claim"><h3>${escapeHtml(lastFingerprint.name)}</h3>
    <p>Size: <strong>${formatBytes(lastFingerprint.size)}</strong> (${lastFingerprint.size.toLocaleString()} bytes)</p>
    <p>SHA-256:<br /><code>${lastFingerprint.sha256}</code></p></div>${verdict}`;
}
el<HTMLInputElement>('fingerprint-input').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file || busy) return;
  setBusy(true, 'Hashing file…');
  try {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    lastFingerprint = { name: file.name, size: file.size, sha256 };
    renderFingerprint();
  } catch (err) {
    showError(`Fingerprint failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally { setBusy(false); }
});
el('check-hash').addEventListener('click', renderFingerprint);

function costRows(totalStored: number, original: number): string {
  const price = parseFloat(el<HTMLInputElement>('price-per-gb').value);
  if (!Number.isFinite(price) || price <= 0) return '';
  const yearsRaw = parseFloat(el<HTMLInputElement>('cost-years').value);
  const years = Number.isFinite(yearsRaw) ? Math.min(30, Math.max(1, Math.floor(yearsRaw))) : 3;
  const growthRaw = parseFloat(el<HTMLInputElement>('cost-growth').value);
  const growth = Number.isFinite(growthRaw) ? Math.min(500, Math.max(-90, growthRaw)) : 0;
  const p = projectCost(totalStored, original, price, years, growth);
  const fmt = (n: number) => `$${n.toFixed(n < 0.01 ? 6 : 4)}`;
  const savingLine = p.saving >= 0
    ? `saves ${fmt(p.saving)} versus one plain copy over that period`
    : `costs ${fmt(-p.saving)} more than one plain copy over that period — erasure overhead beats compression for this file`;
  return `<tr><th scope="row">Monthly cost at your price</th><td><strong>${fmt(p.monthlyShards)}</strong> for all shards + manifest, versus ${fmt(p.monthlyPlainCopy)} for one plain copy.</td></tr>
  <tr><th scope="row">Yearly cost</th><td><strong>${fmt(p.yearlyShards)}</strong> versus ${fmt(p.yearlyPlainCopy)} plain.</td></tr>
  <tr><th scope="row">${years}-year projection (${growth}% growth/yr)</th><td><strong>${fmt(p.totalShards)}</strong> versus ${fmt(p.totalPlainCopy)} plain — ${savingLine}. Computed from your entered price of $${price}/GB/month, not a provider quote.</td></tr>`;
}
for (const id of ['price-per-gb', 'cost-years', 'cost-growth']) {
  el<HTMLInputElement>(id).addEventListener('input', () => {
    if (id === 'price-per-gb') {
      const v = parseFloat(el<HTMLInputElement>(id).value);
      if (Number.isFinite(v)) {
        el<HTMLInputElement>('price-slider').value = String(Math.min(0.1, Math.max(0, v)));
      }
      updateDashboard();
    }
    if (manifest) renderMath();
  });
}

// ------------------------------------------------- v5 compression dashboard
function compressionDashboardHtml(): string {
  if (compressionResults.length === 0) return '';
  const maxRatio = Math.max(...compressionResults.map((r) => bestOf(r)?.ratio ?? 0), 1);
  const wins = { none: 0, gzip: 0, zstd: 0 } as Record<string, number>;
  for (const r of compressionResults) wins[r.bestMethod] = (wins[r.bestMethod] ?? 0) + 1;
  const bars = compressionResults.map((r) => {
    const ratio = bestOf(r)?.ratio ?? 0;
    const width = Math.max(2, Math.min(100, (ratio / maxRatio) * 100));
    return `<div class="bar-row"><span class="bar-name">${escapeHtml(r.name)}</span>
      <span class="bar-track"><span class="bar-fill" style="--w:${width.toFixed(1)}%"></span></span>
      <span class="bar-val">${formatRatio(ratio)} (${r.bestMethod})</span></div>`;
  }).join('');
  return `<h3>Compression dashboard</h3>
    <p class="muted">Best-method wins across ${compressionResults.length} file(s):
    none ${wins.none ?? 0} · gzip ${wins.gzip ?? 0} · Zstandard ${wins.zstd ?? 0}.
    Bars are scaled to the largest measured ratio in this set.</p>
    <div class="bars">${bars}</div>`;
}

// ------------------------------------------------------- v5 file health UI
interface HealthRow { name: string; health: FileHealth; sha256: string; timeMs: number }
let healthRows: HealthRow[] = [];
function renderHealth(): void {
  const box = el('health-results');
  if (healthRows.length === 0) { box.innerHTML = '<p class="empty">No files analysed yet.</p>'; return; }
  box.innerHTML = healthRows.map((row) => {
    const h = row.health;
    const pct = Math.min(100, (h.entropyBitsPerByte / 8) * 100);
    const label = h.compressibility === 'already-compressed-like'
      ? 'Already-compressed-like: expect little storage saving.'
      : h.compressibility === 'mixed'
        ? 'Mixed data: some compression likely; measure it in the Compression Test.'
        : 'Highly compressible-like: expect strong compression; measure the real ratio.';
    return `<article class="claim health-card">
      <h3>${escapeHtml(row.name)}</h3>
      <div class="gauge" style="--p:${pct.toFixed(1)}"><span>${h.entropyBitsPerByte.toFixed(2)}<small>bits/byte entropy</small></span></div>
      <p>${label}</p>
      <div class="table-scroll"><table><tbody>
        <tr><th scope="row">Size</th><td>${formatBytes(h.length)}</td></tr>
        <tr><th scope="row">Unique byte values</th><td>${h.uniqueBytes} / 256</td></tr>
        <tr><th scope="row">Zero bytes</th><td>${h.zeroBytePercent.toFixed(2)}%</td></tr>
        <tr><th scope="row">Most common byte</th><td>0x${h.mostCommonByte.toString(16).padStart(2, '0')} (${h.mostCommonPercent.toFixed(2)}%)</td></tr>
        <tr><th scope="row">Analysed in</th><td>${formatMs(row.timeMs)}</td></tr>
        <tr><th scope="row">SHA-256</th><td><code>${row.sha256}</code></td></tr>
      </tbody></table></div></article>`;
  }).join('');
}
el('clear-health').addEventListener('click', () => {
  healthRows = [];
  renderHealth();
});
el<HTMLInputElement>('health-input').addEventListener('change', (event) => {
  const files = [...((event.target as HTMLInputElement).files ?? [])];
  (event.target as HTMLInputElement).value = '';
  if (files.length === 0 || busy) return;
  clearError();
  setBusy(true, 'Analysing files…');
  void (async () => {
    try {
      for (const file of files) {
        const buffer = await file.arrayBuffer();
        const row = await callWorker<HealthRow>(
          { type: 'health', name: file.name, buffer }, [buffer], updateStage);
        healthRows.push(row);
        renderHealth();
      }
    } catch (err) {
      showError(`Health analysis failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally { setBusy(false); }
  })();
});

// ------------------------------------------- v5 recovery drill + shard map
let drill: { killed: number[]; startedAt: number; timer: number } | null = null;
el('start-drill').addEventListener('click', () => {
  if (!manifest || busy) return;
  const pool = [0,1,2,3,4,5,6,7,8,9];
  const killed: number[] = [];
  const rand = new Uint32Array(4);
  crypto.getRandomValues(rand);
  for (let i = 0; i < 4; i++) {
    const idx = (rand[i] ?? 0) % pool.length;
    killed.push(pool.splice(idx, 1)[0] as number);
  }
  shardStates = shardStates.map((_, i) => (killed.includes(i) ? 'lost' : 'alive'));
  renderNodes();
  if (drill) window.clearInterval(drill.timer);
  const startedAt = performance.now();
  const timer = window.setInterval(() => {
    el('drill-timer').textContent =
      `Drill running: ${((performance.now() - startedAt) / 1000).toFixed(1)} s — nodes ${killed.map((i) => i + 1).join(', ')} are down. Press Recover!`;
  }, 100);
  drill = { killed, startedAt, timer };
  el('drill-result').innerHTML = '';
  el('drill-timer').textContent = `Drill started: nodes ${killed.map((i) => i + 1).join(', ')} killed. Press Recover!`;
});
function cancelDrill(message?: string): void {
  if (!drill) return;
  window.clearInterval(drill.timer);
  drill = null;
  el('drill-timer').textContent = message ?? '';
}
function finishDrill(recovered: boolean): void {
  if (!drill) return;
  // If the node states were changed after the drill started (reset, kill
  // more, import), the score would be a lie: cancel instead of scoring.
  const expected = shardStates.map((_, i) => ((drill?.killed ?? []).includes(i) ? 'lost' : 'alive'));
  if (shardStates.some((s, i) => s !== expected[i])) {
    cancelDrill('Drill cancelled: node states were changed during the drill, so no score was given.');
    return;
  }
  const elapsedMs = performance.now() - drill.startedAt;
  window.clearInterval(drill.timer);
  const result = scoreDrill(drill.killed, elapsedMs, recovered);
  el('drill-timer').textContent = '';
  el('drill-result').innerHTML = `<div class="${recovered ? 'success' : 'failure'}" role="status">
    <p><strong>Drill ${recovered ? 'passed' : 'failed'}: ${result.grade} — score ${result.score}/100.</strong></p>
    <p>Nodes ${result.killedNodes.map((i) => i + 1).join(', ')} were down;
    ${recovered ? 'file recovered and SHA-256 verified' : 'recovery did not succeed'}
    in ${(elapsedMs / 1000).toFixed(1)} s. Score = 70 for recovering + up to 30 for speed under 60 s.</p></div>`;
  drill = null;
}
el('export-map').addEventListener('click', () => {
  if (!manifest) return;
  const map = buildShardMap(
    manifest as unknown as Record<string, unknown>,
    [...shardStates],
    new Date().toISOString(),
  );
  download('verishard-shard-map.json', JSON.stringify(map, null, 2), 'application/json');
  el('map-result').innerHTML = '<div class="success" role="status">Shard map exported. It contains no key and no shard bytes.</div>';
});
el<HTMLInputElement>('import-map').addEventListener('change', (event) => {
  const file = (event.target as HTMLInputElement).files?.[0];
  (event.target as HTMLInputElement).value = '';
  if (!file) return;
  void (async () => {
    try {
      const map = parseShardMap(await file.text());
      const m = map.manifest as unknown as Manifest;
      const alive = map.states.filter((s) => s === 'alive').length;
      let restored = '';
      if (manifest && manifest.originalSha256 === m.originalSha256) {
        shardStates = [...map.states];
        renderNodes();
        restored = ' It matches the encoded file, so its node states were restored in the Shard Lab.';
      }
      el('map-result').innerHTML = `<div class="success" role="status">
        <p><strong>Shard map imported:</strong> ${escapeHtml(String(m.fileName ?? 'unknown file'))},
        original ${formatBytes(Number(m.originalLength ?? 0))}, ${alive} of 10 nodes alive,
        exported ${escapeHtml(map.exportedAt)}.${restored}</p>
        <p class="muted">The map alone cannot recover the file: it has no key and no shard bytes.</p></div>`;
    } catch (err) {
      el('map-result').innerHTML = `<div class="failure" role="alert"><strong>Import failed.</strong> ${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
    }
  })();
});
