import * as fs from 'fs';
import * as path from 'path';
import { exec } from 'child_process';
import type { Reporter, TestCase, TestResult as PwTestResult } from '@playwright/test/reporter';
import type { TestResult, TestGroup, Meta } from './types';
import { getLastRemainingBalance } from './check';

export interface BugHuntersVisionReporterOptions {
  snapshotsDir?: string;
  reportDir?: string;
  /** Automatically open the HTML report in the browser after the run. Default: false. */
  open?: boolean;
}

// ─── Group flat step results by Playwright project + test title ───────────────
// The grouping key is "projectName||testTitle" so that the same test running
// on different browser projects (chromium, firefox, android…) produces separate
// groups — each with its own baseline files and its own row in the report.

function groupResults(results: TestResult[]): TestGroup[] {
  const order: string[] = [];
  const map = new Map<string, TestResult[]>();

  for (const r of results) {
    const sep       = r.testName.indexOf(' › ');
    const testTitle = sep >= 0 ? r.testName.slice(0, sep) : r.testName;
    // Composite key keeps project-variants separate while remaining stable
    const key = r.projectName ? `${r.projectName}||${testTitle}` : testTitle;
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key)!.push(r);
  }

  return order.map(key => {
    const steps       = map.get(key)!;
    const firstResult = steps[0];
    const sep         = firstResult.testName.indexOf(' › ');
    const testTitle   = sep >= 0 ? firstResult.testName.slice(0, sep) : firstResult.testName;
    const projectName = firstResult.projectName;
    const specFile    = firstResult.specFile;

    const hasFail = steps.some(s => s.status === 'FAIL');
    const hasError = steps.some(s => s.status === 'ERROR');
    const allBase  = steps.every(s => s.status === 'BASELINE_CREATED');
    const status   = hasFail ? 'FAIL' : hasError ? 'ERROR' : allBase ? 'BASELINE_CREATED' : 'PASS';
    return {
      testTitle,
      specFile,
      projectName,
      status,
      passedSteps:   steps.filter(s => s.status === 'PASS').length,
      failedSteps:   steps.filter(s => s.status === 'FAIL').length,
      erroredSteps:  steps.filter(s => s.status === 'ERROR').length,
      baselineSteps: steps.filter(s => s.status === 'BASELINE_CREATED').length,
      steps,
    };
  });
}

// ─── CSS ─────────────────────────────────────────────────────────────────────

function getCss(): string {
  return `
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

:root {
  --bg:           #f4f4f5;
  --surface:      #ffffff;
  --surface-2:    #f8f8f9;
  --border:       #e4e4e7;
  --text:         #18181b;
  --text-2:       #71717a;
  --text-3:       #a1a1aa;
  --pass:         #16a34a;
  --pass-soft:    #f0fdf4;
  --pass-border:  #bbf7d0;
  --fail:         #dc2626;
  --fail-soft:    #fef2f2;
  --fail-border:  #fca5a5;
  --base:         #2563eb;
  --base-soft:    #eff6ff;
  --base-border:  #bfdbfe;
  --accent:        #6366f1;
  --accent-soft:   #eef2ff;
  --accent-border: rgba(99,102,241,.3);
  --pixel:         #d97706;
  --pixel-soft:   #fffbeb;
  --pixel-border: #fde68a;
  --radius:       8px;
  --shadow:       0 1px 2px rgba(0,0,0,.06), 0 1px 3px rgba(0,0,0,.08);
  --shadow-sm:    0 1px 2px rgba(0,0,0,.05);
}

[data-theme="dark"] {
  --bg:           #09090b;
  --surface:      #111113;
  --surface-2:    #18181b;
  --border:       #27272a;
  --text:         #fafafa;
  --text-2:       #a1a1aa;
  --text-3:       #52525b;
  --pass:         #4ade80;
  --pass-soft:    rgba(74,222,128,.07);
  --pass-border:  rgba(74,222,128,.25);
  --fail:         #f87171;
  --fail-soft:    rgba(248,113,113,.07);
  --fail-border:  rgba(248,113,113,.25);
  --base:         #60a5fa;
  --base-soft:    rgba(96,165,250,.07);
  --base-border:  rgba(96,165,250,.25);
  --accent:        #818cf8;
  --accent-soft:   rgba(129,140,248,.1);
  --accent-border: rgba(129,140,248,.3);
  --pixel:         #fbbf24;
  --pixel-soft:   rgba(251,191,36,.1);
  --pixel-border: rgba(251,191,36,.3);
  --shadow:       0 1px 3px rgba(0,0,0,.4);
  --shadow-sm:    0 1px 2px rgba(0,0,0,.3);
}

html { scroll-behavior: smooth; }

body {
  font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', system-ui, sans-serif;
  font-size: 13px;
  line-height: 1.5;
  background: var(--bg);
  color: var(--text);
  min-height: 100vh;
  -webkit-font-smoothing: antialiased;
}

/* ── Layout ── */
.wrap { max-width: 900px; margin: 0 auto; padding: 0 20px; }

/* ── Header — always brand-dark regardless of theme ── */
.hdr {
  background: #1e1e1e;
  border-bottom: 1px solid #3c3c3c;
  padding: 11px 0;
  position: sticky; top: 0; z-index: 50;
  box-shadow: 0 1px 3px rgba(0,0,0,.4);
}
.hdr-inner { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.logo { display: flex; align-items: center; gap: 8px; margin-right: auto; }
.logo-icon { display: flex; align-items: center; flex-shrink: 0; }
.logo-name { font-size: 14px; font-weight: 700; color: #73c991; letter-spacing: -.3px; }
.run-at { font-size: 11px; color: #6e6e6e; padding: 0 2px; }
/* theme toggle — always dark context */
.hdr .t-toggle { background: #2d2d2d; border-color: #3c3c3c; }
.hdr .t-btn { color: #6e6e6e; }
.hdr .t-btn:hover { color: #cccccc; }
.hdr .t-btn.on { background: #1e1e1e; color: #cccccc; box-shadow: 0 1px 2px rgba(0,0,0,.4); }

/* theme toggle */
.t-toggle { display: flex; background: var(--surface-2); border: 1px solid var(--border); border-radius: 6px; padding: 2px; gap: 1px; }
.t-btn {
  background: none; border: none; cursor: pointer;
  padding: 4px 9px; border-radius: 4px;
  font-size: 11px; font-family: inherit; color: var(--text-2);
  transition: background .12s, color .12s;
  white-space: nowrap;
}
.t-btn:hover { color: var(--text); }
.t-btn.on { background: var(--surface); color: var(--text); box-shadow: var(--shadow-sm); }

/* ── Summary / Filter bar — stat cards are the filter ── */
.summary { display: flex; gap: 10px; margin: 22px 0 18px; flex-wrap: wrap; }
.stat {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 14px 18px; min-width: 88px;
  box-shadow: var(--shadow-sm);
  cursor: pointer; transition: border-color .15s, box-shadow .15s;
  user-select: none;
}
.stat:hover { border-color: var(--text-3); }
.stat.active {
  border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-border), var(--shadow-sm);
}
.stat-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: .9px; color: var(--text-3); font-weight: 500; margin-bottom: 7px; }
.stat-val { font-size: 28px; font-weight: 700; line-height: 1; color: var(--text); }
.stat.s-pass .stat-val { color: var(--pass); }
.stat.s-fail .stat-val { color: var(--fail); }
.stat.s-base .stat-val { color: var(--base); }
.stat.s-warn .stat-val { color: var(--pixel); }
.stat.s-neutral .stat-val { color: var(--text-3); }
/* pixel-perfect PASS — no images, just a small notice */
.pass-pixel-notice {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 11px; color: var(--pass); background: var(--pass-soft);
  border: 1px solid var(--pass-border); border-radius: 5px;
  padding: 4px 10px; margin-top: 2px;
}

/* ── Spec file section ── */
.spec-section { display: flex; flex-direction: column; gap: 6px; margin-bottom: 8px; }
.spec-header {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 4px 6px;
  font-family: ui-monospace, 'SFMono-Regular', 'Fira Code', monospace;
  font-size: 12px; font-weight: 600; color: var(--text-2);
  border-bottom: 1px solid var(--border); margin-bottom: 2px;
  cursor: pointer; user-select: none;
  transition: color .1s;
}
.spec-header:hover { color: var(--text); }
.spec-file-icon { width: 12px; height: 12px; background: var(--border); border-radius: 2px; flex-shrink: 0; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2 1h5l3 3v7H2V1z' fill='%23888' stroke='none'/%3E%3Cpath d='M7 1v3h3' fill='none' stroke='%23bbb' stroke-width='1'/%3E%3C/svg%3E"); background-repeat: no-repeat; background-size: contain; }
.spec-chev { font-size: 14px; color: var(--text-3); line-height: 1; transition: transform .2s; display: inline-block; margin-left: auto; }
.spec-chev.open { transform: rotate(90deg); }
.spec-body { display: flex; flex-direction: column; gap: 6px; }

/* ── Test list ── */
.test-list { display: flex; flex-direction: column; gap: 14px; padding-bottom: 48px; }

/* ── Test group — one Playwright test ── */
.test-group {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow-sm);
}
.test-group.s-fail { border-left: 3px solid var(--fail); }
.test-group.s-base { border-left: 3px solid var(--base); }
.test-group.s-warn { border-left: 3px solid var(--pixel); }

/* ── Group header row (clickable, expands step list) ── */
.group-row {
  display: flex; align-items: center; gap: 11px;
  padding: 12px 14px; cursor: pointer;
  transition: background .1s; user-select: none;
}
.group-row:hover { background: var(--surface-2); }

/* ── Status dot ── */
.s-dot {
  width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0;
  margin-top: 1px;
}
.s-dot-sm { width: 6px; height: 6px; margin-top: 0; }
.s-pass .s-dot { background: var(--pass); }
.s-fail .s-dot { background: var(--fail); }
.s-base .s-dot { background: var(--base); }
.s-warn .s-dot { background: var(--pixel); }
/* Step-level dots override parent group color (higher specificity) */
.step-item.s-pass .s-dot { background: var(--pass); }
.step-item.s-fail .s-dot { background: var(--fail); }
.step-item.s-base .s-dot { background: var(--base); }
.step-item.s-warn .s-dot { background: var(--pixel); }

/* ── Group text ── */
.test-meta { flex: 1; min-width: 0; }
.test-name {
  font-family: ui-monospace, 'SFMono-Regular', 'Fira Code', monospace;
  font-size: 12.5px; font-weight: 600; color: var(--text);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.test-snip {
  font-size: 11.5px; color: var(--text-3); margin-top: 2px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ── Badges ── */
.badges { display: flex; gap: 5px; align-items: center; flex-shrink: 0; }
.badge {
  font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 4px;
  letter-spacing: .4px; font-family: ui-monospace, monospace; white-space: nowrap;
}
.badge.m-method { background: var(--surface-2); color: var(--text-3); border: 1px solid var(--border); }
.badge.m-proj   { background: var(--surface-2); color: var(--text-2); border: 1px solid var(--border); font-family: inherit; letter-spacing: 0; }
.badge.m-ai     { background: var(--accent-soft); color: var(--accent); border: 1px solid var(--accent-border); }
.badge.m-warn   { background: var(--pixel-soft); color: var(--pixel); border: 1px solid var(--pixel-border); }
.badge.m-pixel  { background: var(--pixel-soft); color: var(--pixel); border: 1px solid var(--pixel-border); }
.badge.m-pass   { background: var(--pass-soft); color: var(--pass); border: 1px solid var(--pass-border); }
.badge.m-fail   { background: var(--fail-soft); color: var(--fail); border: 1px solid var(--fail-border); }
.badge.m-base   { background: var(--base-soft); color: var(--base); border: 1px solid var(--base-border); }

.chev { font-size: 16px; color: var(--text-3); flex-shrink: 0; line-height: 1; transition: transform .2s; display: inline-block; }
.chev.open { transform: rotate(90deg); }

/* ── Step list (expands when group is open) ── */
.group-steps { display: none; }

/* ── Individual step ── */
.step-item { border-top: 1px solid var(--border); }

/* ── Step header row (clickable, expands detail) ── */
.step-row {
  display: flex; align-items: center; gap: 9px;
  padding: 9px 14px 9px 34px; cursor: pointer;
  transition: background .1s; user-select: none;
}
.step-row:hover { background: var(--surface-2); }

/* ── Step text ── */
.step-meta { flex: 1; min-width: 0; }
.step-name {
  font-family: ui-monospace, 'SFMono-Regular', 'Fira Code', monospace;
  font-size: 12px; font-weight: 500; color: var(--text-2);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* ── Step detail (verdict + images) ── */
.step-detail {
  display: none; border-top: 1px solid var(--border);
  padding: 16px 14px 16px 34px;
}

/* ── Verdict box ── */
.verdict {
  background: var(--accent-soft); border-left: 3px solid var(--accent);
  border-radius: 0 6px 6px 0; padding: 12px 14px; margin-bottom: 18px;
}
.verdict-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 1.8px; color: var(--accent); font-weight: 600; margin-bottom: 7px; }
.verdict-txt { font-size: 12.5px; color: var(--text-2); line-height: 1.75; }

/* ── Visual comparison tabs ── */
.view-tabs {
  display: flex; gap: 2px; margin-bottom: 12px;
  background: var(--surface-2); border: 1px solid var(--border);
  border-radius: 6px; padding: 2px; width: fit-content;
}
.view-tab {
  background: none; border: none; cursor: pointer;
  padding: 4px 13px; border-radius: 4px;
  font-size: 11px; font-family: inherit; font-weight: 500;
  color: var(--text-2); transition: all .12s; white-space: nowrap;
}
.view-tab:hover { color: var(--text); }
.view-tab.on { background: var(--surface); color: var(--text); box-shadow: var(--shadow-sm); }
.view-tab.diff-tab.on { color: var(--fail); }

/* ── Image views ── */
.img-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 1.2px; color: var(--text-3); font-weight: 500; margin-bottom: 12px; }
.view-img {
  width: 100%; display: block; border-radius: 6px; border: 1px solid var(--border);
  max-height: 360px; object-fit: contain; object-position: top center;
  background: var(--surface-2); cursor: zoom-in;
  transition: border-color .15s;
}
.view-img:hover { border-color: var(--text-3); }
canvas.view-img { image-rendering: pixelated; }

.diff-placeholder {
  padding: 28px 20px; text-align: center;
  color: var(--text-3); font-size: 12px;
  background: var(--surface-2); border-radius: 6px;
  border: 1px dashed var(--border);
}
.diff-generating {
  padding: 28px 20px; text-align: center;
  color: var(--text-3); font-size: 12px;
  background: var(--surface-2); border-radius: 6px;
  border: 1px solid var(--border);
}
.diff-unavailable {
  padding: 18px 20px; font-size: 11.5px; line-height: 1.8;
  color: var(--text-2); background: var(--surface-2);
  border-radius: 6px; border: 1px solid var(--border);
}
.diff-unavailable code {
  font-family: ui-monospace, monospace; font-size: 10.5px;
  background: var(--bg); padding: 1px 5px; border-radius: 3px;
  border: 1px solid var(--border);
}

/* side-by-side comparison for FAIL/ERROR */
.img-sbs { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 4px; }
.img-sbs-col { display: flex; flex-direction: column; gap: 6px; }
.img-sbs-lbl { font-size: 10px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: var(--text-3); }
@media (max-width: 640px) { .img-sbs { grid-template-columns: 1fr; } }

/* pass screenshots — hidden by default, revealed when body.show-pass */
.pass-imgs { display: none; margin-top: 8px; }
body.show-pass .pass-imgs { display: block; }

/* pass-toggle button */
.pass-toggle {
  display: flex; align-items: center; gap: 5px;
  background: none; border: 1px solid rgba(255,255,255,.2); border-radius: 6px;
  padding: 4px 10px; font-size: 11px; font-family: inherit;
  color: #6e6e6e; cursor: pointer; transition: background .12s, color .12s, border-color .12s;
  white-space: nowrap;
}
.pass-toggle:hover { color: #cccccc; border-color: rgba(255,255,255,.35); }
.pass-toggle.on { background: #1e1e1e; color: #cccccc; border-color: rgba(255,255,255,.35); }

/* ── Lightbox ── */
.lb-overlay {
  position: fixed; inset: 0; z-index: 9000;
  background: rgba(0,0,0,.93);
  display: flex; align-items: center; justify-content: center;
  opacity: 0; pointer-events: none;
  transition: opacity .18s ease;
}
.lb-overlay.open { opacity: 1; pointer-events: all; }

.lb-inner {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
}
.lb-img-wrap {
  display: flex; align-items: center; justify-content: center;
  transform-origin: center center;
  cursor: grab; user-select: none;
  will-change: transform;
}
.lb-img-wrap.dragging { cursor: grabbing; }
.lb-img-wrap img,
.lb-img-wrap canvas {
  display: block;
  max-width: none;
  pointer-events: none;
  border-radius: 3px;
}

.lb-close {
  position: absolute; top: 16px; right: 20px; z-index: 10;
  width: 38px; height: 38px; border-radius: 50%;
  background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.18);
  color: #fff; font-size: 20px; line-height: 1;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
  transition: background .15s; backdrop-filter: blur(8px);
}
.lb-close:hover { background: rgba(255,255,255,.22); }

.lb-zoom-label {
  position: absolute; top: 20px; left: 20px; z-index: 10;
  font-size: 11px; font-weight: 600; color: rgba(255,255,255,.7);
  background: rgba(0,0,0,.45); padding: 3px 9px; border-radius: 4px;
  backdrop-filter: blur(8px); pointer-events: none;
  font-family: ui-monospace, monospace;
}
.lb-pair-label {
  position: absolute; top: 20px; left: 50%; transform: translateX(-50%);
  font-size: 11px; font-weight: 600; color: rgba(255,255,255,.8);
  background: rgba(0,0,0,.45); padding: 3px 12px; border-radius: 4px;
  backdrop-filter: blur(8px); pointer-events: none;
  font-family: ui-monospace, monospace; display: none;
}
.lb-hint {
  position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%);
  font-size: 11px; color: rgba(255,255,255,.32); pointer-events: none;
  white-space: nowrap; letter-spacing: .2px;
}

/* ── Footer ── */
.ftr { border-top: 1px solid var(--border); padding: 18px 0; text-align: center; font-size: 11px; color: var(--text-3); }
.ftr strong { color: var(--accent); font-weight: 600; }

/* ── Responsive ── */
@media (max-width: 560px) {
  .stat-val { font-size: 22px; }
  .badges { display: none; }
  .run-at { display: none; }
  .lb-hint { display: none; }
}
`.trim();
}

// ─── JS App ──────────────────────────────────────────────────────────────────
// IMPORTANT: No ${...} template literals inside this string — TypeScript would interpolate them.
// Use string concatenation and unicode escapes instead.

function getJs(): string {
  return `
(function () {
  'use strict';

  var GROUPS = JSON.parse(document.getElementById('bv-g').textContent);
  var META   = JSON.parse(document.getElementById('bv-m').textContent);

  /* ── State ── */
  var state = {
    theme: localStorage.getItem('bv-theme') || 'system'
  };

  /* ── Lightbox state ── */
  var lb = {
    overlay: null, inner: null, wrap: null, zoomLbl: null, pairLbl: null,
    scale: 1, tx: 0, ty: 0,
    minScale: 0.05, maxScale: 20,
    dragging: false, startX: 0, startY: 0, startTx: 0, startTy: 0,
    pinchDist: 0, pinchScale: 1,
    pairImages: null, pairIdx: 0
  };

  /* ── Utils ── */
  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }
  function trunc(s, n) { return s.length > n ? s.slice(0, n) + '\\u2026' : s; }
  function fmtDate(iso) {
    return new Date(iso).toLocaleString(undefined, {
      weekday:'short', year:'numeric', month:'short', day:'numeric',
      hour:'2-digit', minute:'2-digit', second:'2-digit'
    });
  }

  /* ── Theme ── */
  function resolveTheme() {
    return state.theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : state.theme;
  }
  function applyTheme() {
    document.documentElement.setAttribute('data-theme', resolveTheme());
  }

  /* ── Pixel diff engine (100% client-side, zero server calls) ── */

  function colorDist(r1, g1, b1, r2, g2, b2) {
    var rd = r1 - r2, gd = g1 - g2, bd = b1 - b2;
    return rd * rd * 0.299 + gd * gd * 0.587 + bd * bd * 0.114;
  }

  function renderDiff(d1, d2, w, h) {
    var n   = w * h * 4;
    var out = new Uint8ClampedArray(n);
    var thr = 900;
    for (var i = 0; i < n; i += 4) {
      if (colorDist(d1[i], d1[i+1], d1[i+2], d2[i], d2[i+1], d2[i+2]) > thr) {
        out[i] = 220; out[i+1] = 38; out[i+2] = 38; out[i+3] = 255;
      } else {
        var lum = (d1[i] * 77 + d1[i+1] * 150 + d1[i+2] * 29) >> 8;
        out[i] = lum; out[i+1] = lum; out[i+2] = lum; out[i+3] = 210;
      }
    }
    return new ImageData(out, w, h);
  }

  function loadImgPixels(url, cb) {
    var img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = function () {
      var c   = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      var ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      try {
        cb(null, ctx.getImageData(0, 0, c.width, c.height), c.width, c.height);
      } catch (e) {
        cb(e, null, 0, 0);
      }
    };
    img.onerror = function () { cb(new Error('img-load'), null, 0, 0); };
    img.src = url;
  }

  var diffCache = {};

  function genDiff(idx, baseUrl, curUrl, container) {
    if (diffCache[idx]) {
      var cached = diffCache[idx];
      var clone  = document.createElement('canvas');
      clone.width  = cached.width;
      clone.height = cached.height;
      clone.getContext('2d').drawImage(cached, 0, 0);
      clone.className = 'view-img';
      clone.setAttribute('data-lb', 'diff');
      clone.setAttribute('data-lb-idx', String(idx));
      container.innerHTML = '';
      container.appendChild(clone);
      return;
    }

    container.innerHTML = '<div class="diff-generating">Generating diff\u2026</div>';

    loadImgPixels(baseUrl, function (e1, d1, w1, h1) {
      if (e1) {
        container.innerHTML = '<div class="diff-unavailable">'
          + '<strong>\uD83D\uDD12 Diff unavailable</strong> \u2014 canvas pixel access is blocked when opening as a local file.<br>'
          + 'Serve the report via HTTP to enable it:<br>'
          + '<code>cd bhv-report &amp;&amp; npx serve .</code>'
          + '</div>';
        return;
      }
      loadImgPixels(curUrl, function (e2, d2, w2, h2) {
        if (e2) {
          container.innerHTML = '<div class="diff-unavailable">Could not load current screenshot.</div>';
          return;
        }
        var fw   = Math.min(w1, w2);
        var fh   = Math.min(h1, h2);
        var diff = renderDiff(d1.data, d2.data, fw, fh);
        var cv   = document.createElement('canvas');
        cv.width = fw; cv.height = fh;
        cv.getContext('2d').putImageData(diff, 0, 0);
        diffCache[idx] = cv;
        cv.className = 'view-img';
        cv.setAttribute('data-lb', 'diff');
        cv.setAttribute('data-lb-idx', String(idx));
        container.innerHTML = '';
        container.appendChild(cv);
      });
    });
  }

  /* ── Lightbox ── */

  function lbApply() {
    lb.wrap.style.transform = 'translate(' + lb.tx + 'px,' + lb.ty + 'px) scale(' + lb.scale + ')';
    if (lb.zoomLbl) lb.zoomLbl.textContent = Math.round(lb.scale * 100) + '%';
  }

  function lbReset() { lb.scale = 1; lb.tx = 0; lb.ty = 0; lbApply(); }

  function lbZoom(factor, mx, my) {
    var ns  = Math.max(lb.minScale, Math.min(lb.maxScale, lb.scale * factor));
    var r   = ns / lb.scale;
    lb.tx   = mx * (1 - r) + lb.tx * r;
    lb.ty   = my * (1 - r) + lb.ty * r;
    lb.scale = ns;
    lbApply();
  }

  function lbAutoFit(w, h) {
    var vw = lb.inner.clientWidth  - 48;
    var vh = lb.inner.clientHeight - 48;
    lb.scale = Math.min(1, vw / w, vh / h);
    lb.tx = 0; lb.ty = 0;
    lbApply();
  }

  function lbLoadImg(src) {
    lb.scale = 1; lb.tx = 0; lb.ty = 0;
    lb.wrap.innerHTML = '';
    var el = new Image();
    el.draggable  = false;
    el.style.maxWidth = 'none';
    el.style.display  = 'block';
    el.onload = function () { lbAutoFit(el.naturalWidth, el.naturalHeight); };
    el.src = src;
    lb.wrap.appendChild(el);
  }

  function lbUpdatePairLabel() {
    if (!lb.pairLbl) return;
    if (lb.pairImages && lb.pairImages.length === 2) {
      lb.pairLbl.textContent = lb.pairIdx === 0 ? 'Baseline' : 'Current';
      lb.pairLbl.style.display = 'block';
    } else {
      lb.pairLbl.style.display = 'none';
    }
  }

  function lbOpen(type, payload, pairImages, pairIdx) {
    lb.pairImages = pairImages || null;
    lb.pairIdx    = pairIdx   || 0;
    if (type === 'img') {
      lbLoadImg(payload);
      lb.overlay.classList.add('open');
      document.body.style.overflow = 'hidden';
      lbApply();
    } else {
      lb.scale = 1; lb.tx = 0; lb.ty = 0;
      lb.wrap.innerHTML = '';
      var src = diffCache[payload];
      if (!src) return;
      var el = document.createElement('canvas');
      el.width  = src.width;
      el.height = src.height;
      el.style.maxWidth = 'none';
      el.style.display  = 'block';
      el.getContext('2d').drawImage(src, 0, 0);
      lb.wrap.appendChild(el);
      lb.overlay.classList.add('open');
      document.body.style.overflow = 'hidden';
      lbAutoFit(src.width, src.height);
    }
    lbUpdatePairLabel();
  }

  function lbClose() {
    lb.overlay.classList.remove('open');
    document.body.style.overflow = '';
    setTimeout(function () { if (lb.wrap) lb.wrap.innerHTML = ''; }, 220);
  }

  function lbCenterPos(e) {
    var r = lb.inner.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  }

  function initLightbox() {
    var ov = document.createElement('div');
    ov.id        = 'lb-overlay';
    ov.className = 'lb-overlay';
    ov.innerHTML = '<div class="lb-inner"><div class="lb-img-wrap"></div></div>'
      + '<button class="lb-close" title="Close (Esc)">\u00D7</button>'
      + '<div class="lb-zoom-label">100%</div>'
      + '<div class="lb-pair-label"></div>'
      + '<div class="lb-hint">\u2190 \u2192 compare \u00B7 Scroll/pinch to zoom \u00B7 Drag to pan \u00B7 Dbl-click to reset \u00B7 Esc to close</div>';
    document.body.appendChild(ov);

    lb.overlay  = ov;
    lb.inner    = ov.querySelector('.lb-inner');
    lb.wrap     = ov.querySelector('.lb-img-wrap');
    lb.zoomLbl  = ov.querySelector('.lb-zoom-label');
    lb.pairLbl  = ov.querySelector('.lb-pair-label');

    ov.querySelector('.lb-close').addEventListener('click', lbClose);
    lb.inner.addEventListener('click', function (e) {
      if (e.target === lb.inner) lbClose();
    });
    lb.inner.addEventListener('dblclick', function (e) {
      e.preventDefault();
      lbReset();
    });
    lb.inner.addEventListener('wheel', function (e) {
      e.preventDefault();
      var p = lbCenterPos(e);
      lbZoom(e.deltaY < 0 ? 1.12 : 1 / 1.12, p.x, p.y);
    }, { passive: false });
    lb.inner.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      lb.dragging = true;
      lb.startX = e.clientX; lb.startY = e.clientY;
      lb.startTx = lb.tx;    lb.startTy = lb.ty;
      lb.wrap.classList.add('dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!lb.dragging) return;
      lb.tx = lb.startTx + (e.clientX - lb.startX);
      lb.ty = lb.startTy + (e.clientY - lb.startY);
      lbApply();
    });
    window.addEventListener('mouseup', function () {
      if (!lb.dragging) return;
      lb.dragging = false;
      lb.wrap.classList.remove('dragging');
    });
    lb.inner.addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) {
        var dx = e.touches[0].clientX - e.touches[1].clientX;
        var dy = e.touches[0].clientY - e.touches[1].clientY;
        lb.pinchDist  = Math.sqrt(dx * dx + dy * dy);
        lb.pinchScale = lb.scale;
        lb.dragging   = false;
      } else {
        lb.dragging = true;
        lb.startX  = e.touches[0].clientX; lb.startY  = e.touches[0].clientY;
        lb.startTx = lb.tx;                lb.startTy = lb.ty;
      }
    }, { passive: true });
    lb.inner.addEventListener('touchmove', function (e) {
      if (e.touches.length === 2) {
        e.preventDefault();
        var dx = e.touches[0].clientX - e.touches[1].clientX;
        var dy = e.touches[0].clientY - e.touches[1].clientY;
        var d  = Math.sqrt(dx * dx + dy * dy);
        lb.scale = Math.max(lb.minScale, Math.min(lb.maxScale, lb.pinchScale * d / lb.pinchDist));
        lbApply();
      } else if (lb.dragging) {
        lb.tx = lb.startTx + (e.touches[0].clientX - lb.startX);
        lb.ty = lb.startTy + (e.touches[0].clientY - lb.startY);
        lbApply();
      }
    }, { passive: false });
    lb.inner.addEventListener('touchend', function () { lb.dragging = false; }, { passive: true });
    document.addEventListener('keydown', function (e) {
      if (!lb.overlay.classList.contains('open')) return;
      if (e.key === 'Escape') { lbClose(); return; }
      if (e.key === '0')      { lbReset(); return; }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && lb.pairImages && lb.pairImages.length === 2) {
        lb.pairIdx = e.key === 'ArrowLeft' ? 0 : 1;
        lbLoadImg(lb.pairImages[lb.pairIdx]);
        lbUpdatePairLabel();
      }
    });
  }

  /* ── HTML builders ── */

  function statusInfo(r) {
    if (r.status === 'PASS')  return { cls:'s-pass', badge:'m-pass', label:'PASS' };
    if (r.status === 'FAIL')  return { cls:'s-fail', badge:'m-fail', label:'FAIL' };
    if (r.status === 'ERROR') return { cls:'s-warn', badge:'m-warn', label:'ERROR' };
    return { cls:'s-base', badge:'m-base', label:'BASELINE' };
  }
  function methodLabel(r) {
    if (r.status === 'BASELINE_CREATED') return 'NEW';
    if (r.method === 'FAST_PIXEL_MATCH') return 'PIXEL';
    return 'AI';
  }
  function methodBadgeCls(r) {
    if (r.status === 'BASELINE_CREATED') return 'm-method';
    if (r.status === 'ERROR')            return 'm-warn';
    if (r.method === 'FAST_PIXEL_MATCH') return 'm-pixel';
    return 'm-ai';
  }

  function buildImages(r) {
    if (r.status === 'BASELINE_CREATED') {
      var bUrl = '../bhv-snapshots/' + esc(r.baselineFile);
      return '<div class="img-lbl">Saved baseline</div>'
        + '<div style="max-width:540px">'
        + '<img class="view-img" src="' + bUrl + '" alt="Baseline"'
        + ' data-lb="img" data-lb-src="' + bUrl + '" /></div>';
    }

    var baseUrl = '../bhv-snapshots/' + esc(r.baselineFile);
    var curUrl  = r.currentFile ? '../bhv-snapshots/' + esc(r.currentFile) : '';
    var hasCur  = !!r.currentFile;
    var isFail  = r.status === 'FAIL' || r.status === 'ERROR';
    var idx     = r.index;

    // PASS: screenshots hidden by default behind pass-imgs toggle
    if (!isFail) {
      if (!hasCur) {
        // Fast pixel match — only baseline available
        return '<div class="pass-pixel-notice">\u26A1 Pixel-perfect match \u2014 identical pixels</div>'
          + '<div class="pass-imgs">'
            + '<div class="img-lbl">Baseline snapshot</div>'
            + '<div style="max-width:540px">'
              + '<img class="view-img" src="' + baseUrl + '" alt="Baseline"'
              + ' data-lb="img" data-lb-src="' + baseUrl + '" /></div>'
          + '</div>';
      }
      // AI PASS — baseline + current available for side-by-side comparison
      var pairBase2 = esc(baseUrl);
      var pairCur2  = esc(curUrl);
      return '<div class="pass-pixel-notice">\uD83E\uDD16 AI evaluated \u2014 no regression found</div>'
        + '<div class="pass-imgs">'
          + '<div class="img-lbl">Visual comparison (AI passed)</div>'
          + '<div class="img-sbs">'
            + '<div class="img-sbs-col">'
              + '<div class="img-sbs-lbl">Baseline</div>'
              + '<img class="view-img" src="' + pairBase2 + '" alt="Baseline"'
              + ' data-lb="img" data-lb-src="' + pairBase2 + '"'
              + ' data-lb-pair-base="' + pairBase2 + '" data-lb-pair-cur="' + pairCur2 + '" data-lb-pair-idx="0" />'
            + '</div>'
            + '<div class="img-sbs-col">'
              + '<div class="img-sbs-lbl">Current</div>'
              + '<img class="view-img" src="' + pairCur2 + '" alt="Current"'
              + ' data-lb="img" data-lb-src="' + pairCur2 + '"'
              + ' data-lb-pair-base="' + pairBase2 + '" data-lb-pair-cur="' + pairCur2 + '" data-lb-pair-idx="1" />'
            + '</div>'
          + '</div>'
        + '</div>';
    }

    // FAIL/ERROR: side-by-side baseline + current, diff below
    // data-lb-pair-base / data-lb-pair-cur enable ← → navigation in lightbox
    var pairBase = esc(baseUrl);
    var pairCur  = esc(curUrl);
    var diffPanel = '<div class="img-view" id="vdiff-' + idx + '" style="margin-top:12px"'
      + ' data-base="' + pairBase + '" data-cur="' + pairCur + '" data-ready="0">'
      + '<button class="view-tab diff-tab" data-tab="diff" data-tidx="' + idx + '" style="margin-bottom:8px">\u26A1 Generate pixel diff</button>'
      + '<div id="vdiff-inner-' + idx + '"></div>'
      + '</div>';

    return '<div class="img-lbl">Visual comparison</div>'
      + '<div class="img-sbs">'
        + '<div class="img-sbs-col">'
          + '<div class="img-sbs-lbl">Baseline</div>'
          + '<img class="view-img" src="' + pairBase + '" alt="Baseline"'
          + ' data-lb="img" data-lb-src="' + pairBase + '"'
          + ' data-lb-pair-base="' + pairBase + '" data-lb-pair-cur="' + pairCur + '" data-lb-pair-idx="0" />'
        + '</div>'
        + '<div class="img-sbs-col">'
          + '<div class="img-sbs-lbl">Current</div>'
          + '<img class="view-img" src="' + pairCur + '" alt="Current"'
          + ' data-lb="img" data-lb-src="' + pairCur + '"'
          + ' data-lb-pair-base="' + pairBase + '" data-lb-pair-cur="' + pairCur + '" data-lb-pair-idx="1" />'
        + '</div>'
      + '</div>'
      + diffPanel;
  }

  /* Build a single visual-check step row + expandable detail */
  function buildStep(r) {
    var s         = statusInfo(r);
    var method    = methodLabel(r);
    var methodCls = methodBadgeCls(r);

    /* Extract step name: "Test title › step name" → "step name" */
    var raw    = r.testName || '';
    var sepIdx = raw.indexOf(' \u203a ');
    var stepName = sepIdx >= 0 ? raw.slice(sepIdx + 3) : raw;

    var isAuth    = (r.reason || '').startsWith('[AUTH]');
    var isCredits = (r.reason || '').startsWith('[CREDITS]');
    var cleanReason = (r.reason || '').replace(/^\[(AUTH|CREDITS)\]\s*/, '');

    var verdictLbl = r.method === 'FAST_PIXEL_MATCH'
      ? '\u26A1 Fast Pixel Match'
      : '\uD83E\uDD16 AI Verdict';
    var imgWrap = 'img-section';

    /* For auth/credits errors render a prominent inline alert instead of the normal verdict */
    var verdictHtml;
    if (isAuth) {
      verdictHtml = '<div class="verdict" style="border-left:3px solid var(--fail);padding-left:12px">'
        + '<div class="verdict-lbl" style="color:var(--fail)">\uD83D\uDD11 Authentication Failed (401)</div>'
        + '<p class="verdict-txt" style="margin-top:4px">' + esc(cleanReason) + '</p>'
        + '<p style="margin-top:6px;font-size:0.8rem;color:var(--text-2)">Set <code>BUGHUNTERS_VISION_TOKEN</code> in your environment &mdash; get your token at <a href="https://bughunters.dev" target="_blank" rel="noopener">bughunters.dev</a></p>'
        + '</div>';
    } else if (isCredits) {
      verdictHtml = '<div class="verdict" style="border-left:3px solid var(--pixel);padding-left:12px">'
        + '<div class="verdict-lbl" style="color:var(--pixel)">\uD83D\uDCB3 Credits Exhausted (402)</div>'
        + '<p class="verdict-txt" style="margin-top:4px">' + esc(cleanReason) + '</p>'
        + '<p style="margin-top:6px;font-size:0.8rem;color:var(--text-2)">Top up your balance at <a href="https://bughunters.dev" target="_blank" rel="noopener">bughunters.dev</a></p>'
        + '</div>';
    } else {
      verdictHtml = '<div class="verdict">'
        + '<div class="verdict-lbl">' + verdictLbl + '</div>'
        + '<p class="verdict-txt">\u201C' + esc(r.reason) + '\u201D</p>'
        + '</div>';
    }

    return '<div class="step-item ' + s.cls + '">'
      + '<div class="step-row" data-s="' + r.index + '">'
        + '<div class="s-dot s-dot-sm"></div>'
        + '<div class="step-meta">'
          + '<div class="step-name">' + esc(stepName) + '</div>'
        + '</div>'
        + '<div class="badges">'
          + '<span class="badge ' + methodCls + '">' + method + '</span>'
          + '<span class="badge ' + s.badge   + '">' + s.label  + '</span>'
        + '</div>'
        + '<span class="chev" id="sc' + r.index + '">\u203a</span>'
      + '</div>'
      + '<div class="step-detail" id="sd' + r.index + '">'
        + verdictHtml
        + '<div class="' + imgWrap + '">' + buildImages(r) + '</div>'
      + '</div>'
    + '</div>';
  }

  /* Build a test group row (Playwright test + its visual-check steps) */
  function buildGroup(g, gIdx) {
    var s = statusInfo(g);
    var n = g.steps.length;

    /* Snip: "5 visual checks · 2 failed" or "3 visual checks · all passed" */
    var parts = [];
    if (g.failedSteps   > 0) parts.push(g.failedSteps + ' failed');
    if (g.erroredSteps  > 0) parts.push(g.erroredSteps + (g.erroredSteps !== 1 ? ' errors' : ' error'));
    if (g.baselineSteps > 0 && g.failedSteps === 0 && g.erroredSteps === 0)
      parts.push('baselines created');
    var checkWord = n === 1 ? 'visual check' : 'visual checks';
    var snip = n + ' ' + checkWord
      + (parts.length > 0 ? ' \u00b7 ' + parts.join(' \u00b7 ') : ' \u00b7 all passed');

    var stepsHtml  = g.steps.map(buildStep).join('');
    var projBadge  = g.projectName
      ? '<span class="badge m-proj">' + esc(g.projectName) + '</span>'
      : '';
    var flakyBadge = g.flaky
      ? '<span class="badge m-warn" title="Test failed on first attempt but passed on retry">\u26A0\uFE0F Flaky</span>'
      : '';

    return '<div class="test-group ' + s.cls + '" data-gst="' + g.status + '">'
      + '<div class="group-row" data-g="' + gIdx + '">'
        + '<div class="s-dot"></div>'
        + '<div class="test-meta">'
          + '<div class="test-name">' + esc(g.testTitle) + '</div>'
          + '<div class="test-snip">' + esc(snip)        + '</div>'
        + '</div>'
        + '<div class="badges">'
          + flakyBadge
          + projBadge
          + '<span class="badge ' + s.badge + '">' + s.label + '</span>'
        + '</div>'
        + '<span class="chev" id="gc' + gIdx + '">\u203a</span>'
      + '</div>'
      + '<div class="group-steps" id="gs' + gIdx + '">' + stepsHtml + '</div>'
    + '</div>';
  }

  function buildThemeBtns() {
    var opts = [
      { k:'system', lbl:'\u229E System' },
      { k:'light',  lbl:'\u2600\uFE0E Light'  },
      { k:'dark',   lbl:'\u263D Dark'   }
    ];
    return opts.map(function(o) {
      return '<button class="t-btn' + (state.theme === o.k ? ' on' : '') + '" data-th="' + o.k + '">' + o.lbl + '</button>';
    }).join('');
  }

  function buildApp() {
    var ts        = fmtDate(META.generatedAt);
    var hasFail   = META.failed > 0;
    var hasBase   = META.baselines > 0;
    var hasErrors = META.errored > 0;
    var failCls   = hasFail ? ' s-fail' : ' s-neutral';
    var baseStat  = hasBase
      ? '<div class="stat s-base" data-f="base"><div class="stat-lbl">Baselines</div><div class="stat-val">' + META.baselines + '</div></div>'
      : '';
    var warnStat  = hasErrors
      ? '<div class="stat s-warn" data-f="warn"><div class="stat-lbl">Errors</div><div class="stat-val">' + META.errored + '</div></div>'
      : '';
    // Group by spec file for rendering, preserving original order
    var specOrder = [];
    var specMap = {};
    GROUPS.forEach(function (g, i) {
      var sf = g.specFile || '';
      if (!specMap[sf]) { specMap[sf] = []; specOrder.push(sf); }
      specMap[sf].push({ g: g, i: i });
    });
    var items = specOrder.map(function (sf, si) {
      var specId = 'spec-body-' + si;
      var header = sf
        ? '<div class="spec-header" data-spec="' + specId + '">'
          + '<span class="spec-file-icon"></span>'
          + esc(sf)
          + '<span class="spec-chev open" id="spec-chev-' + si + '">\u203a</span>'
          + '</div>'
        : '';
      var rows = '<div class="spec-body" id="' + specId + '">'
        + specMap[sf].map(function (x) { return buildGroup(x.g, x.i); }).join('')
        + '</div>';
      return '<div class="spec-section">' + header + rows + '</div>';
    }).join('');

    // Logo SVG: checkmark when all pass, X when any fail
    var logoSvg = META.failed > 0
      ? '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">'
        + '<rect width="20" height="20" rx="4" fill="#2a1515"/>'
        + '<path d="M6 6L14 14M14 6L6 14" stroke="#f14c4c" stroke-width="2.2" stroke-linecap="round"/>'
        + '</svg>'
      : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="20" height="20">'
        + '<rect width="20" height="20" rx="4" fill="#1a2e22"/>'
        + '<path d="M4 10.5L8.5 15L16 6" stroke="#73c991" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>'
        + '</svg>';

    return '<header class="hdr">'
        + '<div class="wrap"><div class="hdr-inner">'
          + '<div class="logo">'
            + '<span class="logo-icon">' + logoSvg + '</span>'
            + '<span class="logo-name">BugHunters Vision</span>'
            + '<span class="run-at" id="run-at">' + esc(ts) + '</span>'
          + '</div>'
          + '<button class="pass-toggle" id="pass-toggle" title="Show screenshots for passed checks">\uD83D\uDCF8 Pass screenshots</button>'
          + '<div class="t-toggle" id="t-toggle">' + buildThemeBtns() + '</div>'
        + '</div></div>'
      + '</header>'
      + '<div class="wrap">'
        + '<div class="summary">'
          + '<div class="stat s-neutral active" data-f="all"><div class="stat-lbl">Tests</div><div class="stat-val">' + META.total + '</div></div>'
          + '<div class="stat s-pass" data-f="pass"><div class="stat-lbl">Passed</div><div class="stat-val">' + META.passed + '</div></div>'
          + '<div class="stat' + failCls + '" data-f="fail"><div class="stat-lbl">Failed</div><div class="stat-val">' + META.failed + '</div></div>'
          + warnStat
          + baseStat
        + '</div>'
        + '<div class="test-list" id="tlist">' + items + '</div>'
      + '</div>'
      + '<footer class="ftr">Generated by <strong>BugHunters Vision</strong> \u00B7 AI-powered visual testing \u00B7 Images from local disk'
      + '<div style="margin-top:20px;font-size:12px;color:#666;text-align:center;">\uD83E\uDD16 AI missed something or acting weird? <a href="mailto:support@bughunters.dev?subject=AI Evaluation Feedback" style="color:#3b82f6;text-decoration:none;">Send us feedback</a></div>'
      + '</footer>';
  }

  /* ── Events ── */
  function bind() {
    var tlist = document.getElementById('tlist');

    /* Level 1: test group accordion — expand/collapse step list */
    tlist.addEventListener('click', function (e) {
      var row = e.target.closest('[data-g]');
      if (!row) return;
      var idx   = parseInt(row.getAttribute('data-g'), 10);
      var steps = document.getElementById('gs' + idx);
      var chev  = document.getElementById('gc' + idx);
      if (!steps) return;
      var open = steps.style.display === 'block';
      if (open) {
        steps.style.display = 'none';
        if (chev) chev.classList.remove('open');
      } else {
        steps.style.display = 'block';
        if (chev) chev.classList.add('open');
        /* Smart step open on first expand:
           - 1 step → open it immediately
           - multiple steps with FAIL → open the first failed step
           - multiple steps all OK → leave list collapsed (user browses manually) */
        var g = GROUPS[idx];
        if (g) {
          var target = null;
          if (g.steps.length === 1) {
            target = g.steps[0];
          } else {
            for (var si = 0; si < g.steps.length; si++) {
              if (g.steps[si].status === 'FAIL') { target = g.steps[si]; break; }
            }
          }
          if (target) {
            var detail = document.getElementById('sd' + target.index);
            var sc     = document.getElementById('sc' + target.index);
            if (detail && detail.style.display !== 'block') {
              detail.style.display = 'block';
              if (sc) sc.classList.add('open');
            }
          }
        }
      }
    });

    /* Level 2: step accordion — expand/collapse verdict + images */
    tlist.addEventListener('click', function (e) {
      var row = e.target.closest('[data-s]');
      if (!row) return;
      var idx    = row.getAttribute('data-s');
      var detail = document.getElementById('sd' + idx);
      var chev   = document.getElementById('sc' + idx);
      if (!detail) return;
      var open = detail.style.display !== 'none';
      detail.style.display = open ? 'none' : 'block';
      if (chev) chev.classList.toggle('open', !open);
    });

    /* Diff button — generate pixel diff inline */
    tlist.addEventListener('click', function (e) {
      var btn = e.target.closest('.diff-tab');
      if (!btn) return;
      var tidx = btn.getAttribute('data-tidx');
      var dp   = document.getElementById('vdiff-' + tidx);
      if (!dp || dp.getAttribute('data-ready') === '1') return;
      dp.setAttribute('data-ready', '1');
      btn.style.display = 'none';
      genDiff(tidx, dp.getAttribute('data-base'), dp.getAttribute('data-cur'), document.getElementById('vdiff-inner-' + tidx) || dp);
    });

    /* Image / diff-canvas click → open lightbox */
    tlist.addEventListener('click', function (e) {
      var el = e.target.closest('[data-lb]');
      if (!el) return;
      var type = el.getAttribute('data-lb');
      if (type === 'img') {
        var pairBase = el.getAttribute('data-lb-pair-base');
        var pairCur  = el.getAttribute('data-lb-pair-cur');
        var pairIdx  = el.getAttribute('data-lb-pair-idx');
        var pair     = (pairBase && pairCur) ? [pairBase, pairCur] : null;
        lbOpen('img', el.getAttribute('data-lb-src'), pair, pair ? parseInt(pairIdx) : 0);
      }
      if (type === 'diff') lbOpen('diff', el.getAttribute('data-lb-idx'), null, 0);
    });

    /* Pass screenshots toggle */
    document.getElementById('pass-toggle').addEventListener('click', function () {
      var on = document.body.classList.toggle('show-pass');
      this.classList.toggle('on', on);
    });

    /* Theme */
    document.getElementById('t-toggle').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-th]');
      if (!btn) return;
      state.theme = btn.getAttribute('data-th');
      localStorage.setItem('bv-theme', state.theme);
      applyTheme();
      document.querySelectorAll('[data-th]').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-th') === state.theme);
      });
    });

    /* Stat card filter — stat cards act as both display and filter */
    document.querySelector('.summary').addEventListener('click', function (e) {
      var card = e.target.closest('[data-f]');
      if (!card) return;
      var f = card.getAttribute('data-f');
      document.querySelectorAll('.summary [data-f]').forEach(function (c) {
        c.classList.toggle('active', c.getAttribute('data-f') === f);
      });
      document.querySelectorAll('.test-group').forEach(function (el) {
        var gst  = el.getAttribute('data-gst');
        var show = f === 'all'
          || (f === 'pass' && gst === 'PASS')
          || (f === 'fail' && gst === 'FAIL')
          || (f === 'warn' && gst === 'ERROR')
          || (f === 'base' && gst === 'BASELINE_CREATED');
        el.style.display = show ? '' : 'none';
      });
      // Show/hide spec-section headers based on whether they have visible children
      document.querySelectorAll('.spec-section').forEach(function (sec) {
        var hasVisible = Array.prototype.some.call(sec.querySelectorAll('.test-group'), function (g) {
          return g.style.display !== 'none';
        });
        sec.style.display = hasVisible ? '' : 'none';
      });
    });

    /* Spec accordion — click spec-header to collapse/expand */
    document.getElementById('tlist').addEventListener('click', function (e) {
      var hdr = e.target.closest('[data-spec]');
      if (!hdr) return;
      var specId = hdr.getAttribute('data-spec');
      var body   = document.getElementById(specId);
      if (!body) return;
      var chevEl = hdr.querySelector('.spec-chev');
      var open   = body.style.display !== 'none';
      body.style.display = open ? 'none' : '';
      if (chevEl) chevEl.classList.toggle('open', !open);
    });
  }

  /* ── Auto-expand: single-step groups open fully; multi-step groups open the failed step ── */
  function autoExpand() {
    GROUPS.forEach(function (g, gIdx) {
      var steps = document.getElementById('gs' + gIdx);
      var chev  = document.getElementById('gc' + gIdx);
      if (!steps) return;
      // Always open the group panel
      steps.style.display = 'block';
      if (chev) chev.classList.add('open');
      // Find which step to auto-expand
      var target = null;
      if (g.steps.length === 1) {
        target = g.steps[0];
      } else {
        for (var i = 0; i < g.steps.length; i++) {
          if (g.steps[i].status === 'FAIL') { target = g.steps[i]; break; }
        }
      }
      if (target) {
        var detail = document.getElementById('sd' + target.index);
        var sc     = document.getElementById('sc' + target.index);
        if (detail) {
          detail.style.display = 'block';
          if (sc) sc.classList.add('open');
        }
      }
    });
  }

  /* ── Init ── */
  applyTheme();
  document.getElementById('root').innerHTML = buildApp();
  bind();
  initLightbox();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
    if (state.theme === 'system') applyTheme();
  });

})();
`.trim();
}

// ─── HTML Assembly ───────────────────────────────────────────────────────────

function generateHTML(groups: TestGroup[], meta: Meta, flakyTitles: Set<string> = new Set()): string {
  // Embed flaky flag directly into groups data
  const groupsWithFlaky = groups.map(g => ({
    ...g,
    flaky: flakyTitles.has(g.testTitle),
  }));
  const groupsJson = JSON.stringify(groupsWithFlaky);
  const metaJson   = JSON.stringify(meta);

  const svgPass = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#1a2e22"/><path d="M7 16.5L13 22L25 10" stroke="#73c991" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>');
  const svgFail = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#2a1515"/><path d="M10 10L22 22M22 10L10 22" stroke="#f14c4c" stroke-width="3" stroke-linecap="round"/></svg>');
  const faviconHref = `data:image/svg+xml,${meta.failed > 0 ? svgFail : svgPass}`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>BugHunters Vision Report</title>
  <link rel="icon" type="image/svg+xml" href="${faviconHref}">
  <!-- Flash prevention: apply saved theme before CSS paint -->
  <script>
    (function(){
      var t = localStorage.getItem('bv-theme') || 'system';
      var d = t === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : t;
      document.documentElement.setAttribute('data-theme', d);
    })();
  </script>
  <style>${getCss()}</style>
</head>
<body>
  <div id="root"></div>
  <script type="application/json" id="bv-g">${groupsJson}</script>
  <script type="application/json" id="bv-m">${metaJson}</script>
  <script>${getJs()}</script>
</body>
</html>`;
}

// ─── CI/CD Markdown Summary (Ticket 8) ───────────────────────────────────────

function generateSummaryMd(groups: TestGroup[], results: TestResult[], meta: Meta): string {
  const pixelPasses  = results.filter(r => r.status === 'PASS' && r.method === 'FAST_PIXEL_MATCH').length;
  const aiPasses     = results.filter(r => r.status === 'PASS' && r.method === 'AI').length;
  const failures     = results.filter(r => r.status === 'FAIL');
  const errors       = results.filter(r => r.status === 'ERROR');
  const baselines    = results.filter(r => r.status === 'BASELINE_CREATED');
  const totalChecks  = results.length;

  const statusIcon = (s: string) =>
    s === 'PASS' ? '✅' : s === 'FAIL' ? '❌' : s === 'ERROR' ? '⚠️' : '📸';

  const methodLabel = (r: TestResult) =>
    r.method === 'FAST_PIXEL_MATCH' ? 'PIXEL' : r.method === 'AI' ? 'AI' : 'NEW';

  const lines: string[] = [];

  lines.push('## 🔍 BugHunters Vision — Visual Regression Summary');
  lines.push('');
  lines.push('| | |');
  lines.push('|---|---|');
  lines.push('| **Generated** | ' + new Date(meta.generatedAt).toUTCString() + ' |');
  lines.push('| **Tests** | ' + meta.total + ' total · ✅ ' + meta.passed + ' passed · ❌ ' + meta.failed + ' failed' + (meta.errored > 0 ? ' · ⚠️ ' + meta.errored + ' errored' : '') + (meta.baselines > 0 ? ' · 📸 ' + meta.baselines + ' new baselines' : '') + ' |');
  lines.push('| **Visual checks** | ' + totalChecks + ' total · ⚡ ' + pixelPasses + ' pixel match (free) · 🤖 ' + aiPasses + ' AI · ❌ ' + failures.length + ' failed' + (errors.length > 0 ? ' · ⚠️ ' + errors.length + ' errored' : '') + (baselines.length > 0 ? ' · 📸 ' + baselines.length + ' new' : '') + ' |');
  lines.push('');

  if (failures.length > 0) {
    lines.push('### ❌ Failed Checks');
    lines.push('');
    lines.push('| Test | Step | Reason |');
    lines.push('|---|---|---|');
    for (const f of failures) {
      const sep = f.testName.indexOf(' › ');
      const testTitle = sep >= 0 ? f.testName.slice(0, sep) : f.testName;
      const stepName  = sep >= 0 ? f.testName.slice(sep + 3) : '—';
      const reason    = f.reason.replace(/\|/g, '\\|');
      lines.push('| ' + testTitle + ' | ' + stepName + ' | ' + reason + ' |');
    }
    lines.push('');
  }

  lines.push('### All Visual Checks');
  lines.push('');
  lines.push('| # | Test | Step | Method | Status |');
  lines.push('|---|---|---|---|---|');
  for (const r of results) {
    const sep = r.testName.indexOf(' › ');
    const testTitle = sep >= 0 ? r.testName.slice(0, sep) : r.testName;
    const stepName  = sep >= 0 ? r.testName.slice(sep + 3) : r.testName;
    lines.push(
      '| ' + r.index +
      ' | ' + testTitle +
      ' | ' + stepName +
      ' | ' + methodLabel(r) +
      ' | ' + statusIcon(r.status) + ' ' + r.status + ' |'
    );
  }
  lines.push('');
  lines.push('> Generated by [@bughunters/vision](https://bughunters.dev) · `cat bhv-report/summary.md >> $GITHUB_STEP_SUMMARY`');
  lines.push('');

  return lines.join('\n');
}

// ─── Reporter class ───────────────────────────────────────────────────────────

class BugHuntersVisionReporter implements Reporter {
  private snapshotsDir: string;
  private reportDir: string;
  private openReport: boolean;
  // Flaky: tests that failed on attempt 0 but passed on a later retry
  private flakyTitles = new Set<string>();

  constructor(options?: BugHuntersVisionReporterOptions) {
    this.snapshotsDir = path.resolve(process.cwd(), options?.snapshotsDir ?? './bhv-snapshots');
    this.reportDir    = path.resolve(process.cwd(), options?.reportDir    ?? './bhv-report');
    this.openReport   = options?.open ?? false;
  }

  onTestEnd(test: TestCase, result: PwTestResult): void {
    // A test is flaky when it passes on a retry (retry > 0 = not the first attempt)
    if (result.retry > 0 && result.status === 'passed') {
      this.flakyTitles.add(test.title);
    }
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(): void {
    fs.mkdirSync(this.snapshotsDir, { recursive: true });
    fs.writeFileSync(path.join(this.snapshotsDir, 'results.json'), '[]', 'utf-8');
  }

  onEnd(): void {
    const resultsPath = path.join(this.snapshotsDir, 'results.json');

    if (!fs.existsSync(resultsPath)) {
      console.log('\n\u26A0\uFE0F  [BugHunters Vision] No results — skipping report generation.\n');
      return;
    }

    const raw = fs.readFileSync(resultsPath, 'utf-8').trim();
    if (!raw || raw === '[]') {
      console.log('\n\u26A0\uFE0F  [BugHunters Vision] No results — skipping report generation.\n');
      return;
    }

    const results: TestResult[] = JSON.parse(raw);
    const groups = groupResults(results);

    const passed    = groups.filter(g => g.status === 'PASS').length;
    const failed    = groups.filter(g => g.status === 'FAIL').length;
    const baselines = groups.filter(g => g.status === 'BASELINE_CREATED').length;
    const errored   = groups.filter(g => g.status === 'ERROR').length;

    const meta: Meta = {
      generatedAt: new Date().toISOString(),
      total: groups.length,
      passed,
      failed,
      baselines,
      errored,
    };

    const reportPath = path.join(this.reportDir, 'index.html');
    fs.mkdirSync(this.reportDir, { recursive: true });
    fs.writeFileSync(reportPath, generateHTML(groups, meta, this.flakyTitles), 'utf-8');

    // Ticket 8: Generate CI/CD Markdown summary
    const summaryPath = path.join(this.reportDir, 'summary.md');
    fs.writeFileSync(summaryPath, generateSummaryMd(groups, results, meta), 'utf-8');

    const testWord = groups.length === 1 ? 'test' : 'tests';
    const stepWord = results.length === 1 ? 'check' : 'checks';
    const totals   = '(' + groups.length + ' ' + testWord + ' \u00B7 ' + results.length + ' ' + stepWord + ' total)';
    const fileUrl = 'file://' + reportPath;
    console.log('\n\uD83D\uDD0D BugHunters Vision Report generated:');
    console.log('   \uD83D\uDCC4 ' + reportPath);
    console.log('   \uD83C\uDF10 ' + fileUrl);

    if (this.openReport) {
      const openCmd = process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open';
      exec(openCmd + ' "' + reportPath + '"');
    }

    // Build summary line — clearly separate baseline setup runs from evaluation runs
    const baselineStr = baselines > 0 ? '  \uD83D\uDCF8 ' + baselines + ' new baseline' + (baselines > 1 ? 's' : '') : '';
    const erroredStr  = errored   > 0 ? '  \u26A0\uFE0F ' + errored   + ' errored' : '';

    if (passed === 0 && failed === 0 && errored === 0 && baselines > 0) {
      // Pure setup run — all checks created baselines, nothing was evaluated
      console.log('   \uD83D\uDCF8 ' + baselines + ' baseline' + (baselines > 1 ? 's' : '') + ' created  \uD83D\uDCE6 no evaluation yet  ' + totals);
    } else {
      // Normal evaluation run (may also include some new baselines)
      console.log('   \u2705 ' + passed + ' passed  \u274C ' + failed + ' failed' + erroredStr + baselineStr + '  ' + totals);
    }

    // Show remaining API balance if an AI call was made this run
    const balance = getLastRemainingBalance();
    if (balance !== null) {
      const balanceStr = balance === 'Unlimited' ? '\x1b[32mUnlimited\x1b[0m' : '\x1b[36m' + balance + ' tokens\x1b[0m';
      console.log('\n\uD83D\uDD0D BugHunters Vision: AI Evaluation complete. Remaining API balance: ' + balanceStr);
    }

    // Highlight auth / billing problems that caused checks to be skipped
    const authErrors    = results.filter(r => r.reason.startsWith('[AUTH]'));
    const creditErrors  = results.filter(r => r.reason.startsWith('[CREDITS]'));
    if (authErrors.length > 0) {
      console.error(
        '\n\x1b[31m╔══════════════════════════════════════════════════════════╗\n' +
        '║  BugHunters Vision — AUTHENTICATION FAILED              ║\n' +
        '║  ' + authErrors.length + ' check(s) skipped. Set BUGHUNTERS_VISION_TOKEN.       ║\n' +
        '║  Get your token at: https://bughunters.dev               ║\n' +
        '╚══════════════════════════════════════════════════════════╝\x1b[0m\n',
      );
    }
    if (creditErrors.length > 0) {
      console.error(
        '\n\x1b[33m╔══════════════════════════════════════════════════════════╗\n' +
        '║  BugHunters Vision — CREDITS EXHAUSTED                  ║\n' +
        '║  ' + creditErrors.length + ' check(s) skipped. Top up at: https://bughunters.dev ║\n' +
        '╚══════════════════════════════════════════════════════════╝\x1b[0m\n',
      );
    }

    console.log('');
  }
}

export default BugHuntersVisionReporter;
export { BugHuntersVisionReporter };
