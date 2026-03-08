import * as fs from 'fs';
import * as path from 'path';
import { test, expect } from '@playwright/test';
import type { Page, Locator, TestInfo } from '@playwright/test';
import { fastPixelMatch } from './pixel-match';
import { appendResult } from './results';
import type { VisionMode, VisionFailMode, VisionDataTolerance, VisionCheckOptions } from './types';

const PRODUCTION_API_URL = 'https://bugvision-backend.vercel.app';

export interface RunVisionCheckOptions {
  target: Page | Locator;
  name: string;
  prompt?: string;
  mask?: import('@playwright/test').Locator[];
}

export type { VisionCheckOptions };

// Module-level balance tracker — updated after each AI call, read by reporter.onEnd()
let _lastRemainingBalance: string | null = null;

export function getLastRemainingBalance(): string | null {
  return _lastRemainingBalance;
}

async function callVisionApi(
  imageBase: string,
  imageCurrent: string,
  prompt: string,
  apiUrl: string,
  token?: string,
): Promise<{ status: 'PASS' | 'FAIL' | 'ERROR'; reason: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  // 75-second fetch timeout — gives Claude Vision enough time to respond while
  // still failing before the 90-second Playwright test timeout.
  const controller = new AbortController();
  const timeoutId  = setTimeout(() => controller.abort(), 75_000);

  let response: Response;
  try {
    response = await fetch(`${apiUrl}/api/compare`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ imageBase, imageCurrent, prompt }),
      signal: controller.signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error('[BugHunters Vision] API request timed out after 75 s — the server did not respond in time.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  // Graceful 401: invalid/missing token — config problem, not a visual regression
  if (response.status === 401) {
    console.error(
      '\n\x1b[31m╔══════════════════════════════════════════════════════════╗\n' +
      '║  BugHunters Vision — AUTHENTICATION FAILED (401)         ║\n' +
      '║  Set BUGHUNTERS_VISION_TOKEN to your API key.            ║\n' +
      '║  Get your token at: https://bughunters.dev               ║\n' +
      '╚══════════════════════════════════════════════════════════╝\x1b[0m\n',
    );
    return {
      status: 'ERROR',
      reason: '[AUTH] Invalid or missing API token. Set BUGHUNTERS_VISION_TOKEN in your environment. Get your token at bughunters.dev.',
    };
  }

  // Graceful 402: credits exhausted — config/billing problem, not a visual regression
  if (response.status === 402) {
    console.error(
      '\n\x1b[33m╔══════════════════════════════════════════════════════════╗\n' +
      '║  BugHunters Vision — CREDITS EXHAUSTED (402)             ║\n' +
      '║  Top up your balance at: https://bughunters.dev          ║\n' +
      '╚══════════════════════════════════════════════════════════╝\x1b[0m\n',
    );
    return {
      status: 'ERROR',
      reason: '[CREDITS] AI credit balance exhausted. Top up your account at bughunters.dev to resume visual testing.',
    };
  }

  // Graceful 503: AI temporarily overloaded — return ERROR, never throw or fail the test
  if (response.status === 503) {
    const body = await response.json().catch(() => ({
      error: 'Claude AI is temporarily overloaded. Please retry in a moment.',
    })) as { error?: string };
    return {
      status: 'ERROR',
      reason: body.error ?? 'Claude AI is temporarily overloaded. Please retry in a moment.',
    };
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`[BugHunters Vision] API error (${response.status}): ${text}`);
  }

  // Track remaining balance from response header
  const remaining = response.headers.get('X-RateLimit-Remaining');
  if (remaining !== null) {
    _lastRemainingBalance = remaining;
  }

  return response.json() as Promise<{ status: 'PASS' | 'FAIL'; reason: string }>;
}

function humanReadableApiError(raw: string): string {
  if (raw.includes('timed out')) {
    return 'Request timed out — the BugHunters Vision API did not respond in time. Try again or check the service status.';
  }
  const match = raw.match(/API error \((\d+)\)/);
  if (match) {
    switch (parseInt(match[1], 10)) {
      case 401: return 'Unauthorized — missing or invalid API token. Set the BUGHUNTERS_VISION_TOKEN environment variable.';
      case 403: return 'Access forbidden — your token does not have permission for this operation.';
      case 429: return 'Rate limited — too many requests. Please wait a moment before retrying.';
      case 500: return 'Internal server error — the BugHunters Vision API encountered an unexpected error.';
      case 502: return 'AI evaluation failed — the server could not process the request. Try again.';
      case 503: return 'Claude AI is temporarily overloaded. Please wait a moment and try again.';
      default:  return `API returned HTTP ${match[1]} — check your configuration and token.`;
    }
  }
  return raw;
}

function sanitize(s: string): string {
  return s.replace(/[^a-z0-9]/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function firstSentence(s: string): string {
  const idx = s.search(/\.\s/);
  return idx > 0 ? s.slice(0, idx + 1) : s;
}

async function pushToPlaywright(
  testInfo: TestInfo | undefined,
  stepName: string,
  status: string,
  reason: string,
  resolvedDir: string,
  baselineFile: string | null,
  currentFile: string | null,
  method: 'AI' | 'PIXEL' | null = null,
): Promise<void> {
  // Safety: called outside a test context — do nothing
  if (!testInfo) return;
  try {
    const isAuth    = reason.startsWith('[AUTH]');
    const isCredits = reason.startsWith('[CREDITS]');
    const cleanReason = reason.replace(/^\[(AUTH|CREDITS)\]\s*/, '');

    const emoji = status === 'PASS' ? '✅' : status === 'FAIL' ? '❌' : status === 'ERROR' ? '⚠️' : '📸';
    const methodTag = method ? ` [${method}]` : '';
    const annotationType = isAuth
      ? '🔑 BugHunters Vision — Auth Error'
      : isCredits
      ? '💳 BugHunters Vision — Credits Exhausted'
      : `${emoji} BugHunters Vision${methodTag}`;

    // Keep annotation description to one punchy sentence
    testInfo.annotations.push({ type: annotationType, description: firstSentence(cleanReason) });

    // On FAIL: also push an @-tag so it appears as a pill in the Playwright report list
    if (status === 'FAIL') {
      testInfo.annotations.push({ type: '@bughunters-vision' });
    }

    // Attach local screenshots — NO upload, references bhv-snapshots/ paths only
    if (baselineFile) {
      const p = path.join(resolvedDir, baselineFile);
      if (fs.existsSync(p)) await testInfo.attach('Baseline', { path: p, contentType: 'image/png' });
    }
    if (currentFile) {
      const p = path.join(resolvedDir, currentFile);
      if (fs.existsSync(p)) await testInfo.attach('Current', { path: p, contentType: 'image/png' });
    }
  } catch {
    // Non-fatal: Playwright API unavailable (e.g. called from outside a test step)
  }
}

function visionFail(failMode: VisionFailMode, name: string, reason: string): void {
  const msg = `[BugHunters Vision] Visual regression detected in step "${name}": ${reason}`;
  if (failMode === 'soft') {
    console.log(`🟡 [BugHunters Vision] SOFT FAIL: ${name} — ${reason}`);
    expect.soft(false, msg).toBe(true);
  } else {
    throw new Error(msg);
  }
}

export async function runVisionCheck(opts: RunVisionCheckOptions): Promise<void> {
  const { target, name, prompt = 'Check for any visual regressions.', mask } = opts;

  // Read config from testInfo.project.use (if available) or fall back to env vars
  let testInfo: TestInfo | undefined;
  try { testInfo = test.info(); } catch { /* called outside test context */ }

  const projectUse = (testInfo?.project?.use ?? {}) as Record<string, unknown>;
  const apiUrl       = (projectUse['bvApiUrl']          as string  | undefined) ?? process.env.BUGHUNTERS_VISION_API_URL ?? process.env.BHV_API_URL ?? PRODUCTION_API_URL;
  const mode         = ((projectUse['bvMode']           as string  | undefined) ?? process.env.BHV_MODE ?? 'ai') as VisionMode;
  const snapshotsDir = (projectUse['bvSnapshotsDir']    as string  | undefined) ?? process.env.BHV_SNAPSHOTS_DIR ?? './bhv-snapshots';
  const updateBaseline = (projectUse['bvUpdateBaseline'] as boolean | undefined) ?? (process.env.BHV_UPDATE_BASELINE === 'true');
  const token        = (projectUse['bvToken']           as string  | undefined) ?? process.env.BUGHUNTERS_VISION_TOKEN ?? undefined;
  const failMode      = ((projectUse['bvFailMode']       as string  | undefined) ?? process.env.BHV_FAIL_MODE ?? 'hard') as VisionFailMode;
  const dataTolerance = ((projectUse['bvDataTolerance'] as string  | undefined) ?? process.env.BHV_DATA_TOLERANCE ?? 'tolerant') as VisionDataTolerance;
  // Ticket 7: Cross-OS baselines — default to OS-aware naming; set bvLegacyNaming:true to restore old format
  const legacyNaming  = (projectUse['bvLegacyNaming']   as boolean | undefined) ?? (process.env.BHV_LEGACY_NAMING === 'true');

  // Mode: off → skip all visual testing immediately
  if (mode === 'off') {
    console.log(`⏭  [BugHunters Vision] off: ${name}`);
    return;
  }

  const resolvedDir = path.resolve(process.cwd(), snapshotsDir);
  fs.mkdirSync(resolvedDir, { recursive: true });

  // Build unique, collision-free filenames scoped to project + test title + step name.
  // Format: [<safe-project>--]<safe-test-title>--<safe-step-name>.baseline.png
  // Project prefix is required when multiple Playwright projects run the same test
  // (e.g. widget-chromium, widget-firefox) — without it all projects share one file.
  const projectName  = testInfo?.project?.name || undefined;
  const specFile     = testInfo?.file ? path.basename(testInfo.file) : undefined;
  const safeProject  = projectName ? sanitize(projectName) : '';
  const safeTitle    = testInfo?.title ? sanitize(testInfo.title) : 'unknown';
  const safeName     = sanitize(name);
  // Ticket 7: OS-aware baseline naming prevents cross-platform baseline collisions.
  // New format (default): <project>--<platform>--<title>--<step>
  // Legacy format (bvLegacyNaming:true): <project>--<title>--<step>
  const platform     = process.platform; // 'darwin' | 'linux' | 'win32'
  const filePrefix   = legacyNaming
    ? (safeProject ? `${safeProject}--${safeTitle}--${safeName}` : `${safeTitle}--${safeName}`)
    : (safeProject ? `${safeProject}--${platform}--${safeTitle}--${safeName}` : `${platform}--${safeTitle}--${safeName}`);

  // Human-readable label used in the HTML report: "Test title › step name"
  const testName = testInfo?.title ? `${testInfo.title} › ${name}` : name;

  const baselinePath  = path.join(resolvedDir, `${filePrefix}.baseline.png`);
  // Ticket 6: pass mask to screenshot — applied before pixelmatch and before saving baseline
  // compressionLevel: 9 — max lossless PNG compression; pixel data identical, ~50% smaller files
  const screenshotOpts = { ...(mask && mask.length > 0 ? { mask } : {}), compressionLevel: 9 as const };
  const currentBuffer = await target.screenshot(screenshotOpts);

  if (!fs.existsSync(baselinePath) || updateBaseline) {
    // First run — save as baseline
    fs.writeFileSync(baselinePath, currentBuffer);
    console.log(`📸 [BugHunters Vision] Baseline created: ${name}`);
    appendResult(resolvedDir, {
      testName,
      specFile,
      projectName,
      status: 'BASELINE_CREATED',
      reason: 'First run detected — screenshot saved as the new baseline.',
      method: null,
      baselineFile: `${filePrefix}.baseline.png`,
      currentFile: null,
      timestamp: new Date().toISOString(),
    });
    await pushToPlaywright(testInfo, name, 'BASELINE_CREATED', 'First run — screenshot saved as the new baseline.', resolvedDir, `${filePrefix}.baseline.png`, null, null);
    return;
  }

  // Baseline exists — run Fast Pixel Match first to save AI credits
  const baselineBuffer = fs.readFileSync(baselinePath);
  const diffPixels = fastPixelMatch(baselineBuffer, currentBuffer);

  const currentFileName = `${filePrefix}.current.png`;

  if (diffPixels === 0) {
    // ✅ Pixel-perfect match — skip AI call and skip saving current (saves disk + report size)
    console.log(`✅ [BugHunters Vision] FAST PIXEL MATCH: ${name}`);
    appendResult(resolvedDir, {
      testName,
      specFile,
      projectName,
      status: 'PASS',
      reason: 'Pixel-perfect match — no AI evaluation needed.',
      method: 'FAST_PIXEL_MATCH',
      baselineFile: `${filePrefix}.baseline.png`,
      currentFile: null,
      timestamp: new Date().toISOString(),
    });
    await pushToPlaywright(testInfo, name, 'PASS', 'Pixel-perfect match.', resolvedDir, `${filePrefix}.baseline.png`, null, 'PIXEL');
    return;
  }

  // Pixels differ — save current screenshot for comparison
  fs.writeFileSync(path.join(resolvedDir, currentFileName), currentBuffer);

  // Pixels differ — behaviour depends on mode
  const diffLabel = diffPixels === -1 ? 'dimension mismatch' : `${diffPixels} pixel(s) differ`;

  if (mode === 'strict') {
    // strict: fail immediately without calling AI
    appendResult(resolvedDir, {
      testName,
      specFile,
      projectName,
      status: 'FAIL',
      reason: `Pixel mismatch detected (${diffLabel}). Strict mode — AI evaluation disabled.`,
      method: 'FAST_PIXEL_MATCH',
      baselineFile: `${filePrefix}.baseline.png`,
      currentFile: currentFileName,
      timestamp: new Date().toISOString(),
    });
    await pushToPlaywright(testInfo, name, 'FAIL', `Pixel mismatch detected (${diffLabel}). Strict mode.`, resolvedDir, `${filePrefix}.baseline.png`, currentFileName, 'PIXEL');
    visionFail(failMode, name, `${diffLabel} (strict mode)`);
    return;
  }

  // ai mode — escalate to AI for intelligent evaluation
  console.log(`🔍 [BugHunters Vision] AI evaluating: ${name} (${diffLabel})…`);

  // Prepend data-tolerance policy so AI knows how strict to be about numeric changes.
  // 'tolerant' (default): live data values (numbers, %, timestamps, counts) are normal variation.
  // 'strict': flag ALL changes, including data values, as potential regressions.
  const tolerancePrefix = dataTolerance === 'strict'
    ? '[BHV Policy — strict data: Flag ALL differences including numeric values, percentages, counts, and timestamps as regressions.] '
    : '[BHV Policy — tolerant mode] The user is running this test in TOLERANT mode. You must aggressively IGNORE the following expected live-data variations and consider them as PASS: ' +
      '(1) DYNAMIC METRICS: Ignore changes to numbers, percentages, timestamps, dates, usernames, and data points in charts or graphs. ' +
      '(2) FLOATING WEB NOISE: Ignore the appearance, disappearance, or state changes of 3rd-party floating widgets (e.g. chatbots like Intercom in the corner) and compliance overlays (e.g. GDPR/Cookie consent banners at the bottom). ' +
      '(3) PROMOTIONAL/MAINTENANCE BANNERS: Ignore informational or promotional banners that appear at the very top or bottom of the screen. ' +
      '(4) GLOBAL LAYOUT SHIFTS: If a new banner pushes the entire main layout down by several pixels but the structural integrity and design of the main content remains unbroken, IGNORE the shift and PASS the test. ' +
      'Focus ONLY on structural breakages within the main layout. ';
  const effectivePrompt = tolerancePrefix + prompt;

  let result: { status: 'PASS' | 'FAIL' | 'ERROR'; reason: string };
  try {
    result = await callVisionApi(
      baselineBuffer.toString('base64'),
      currentBuffer.toString('base64'),
      effectivePrompt,
      apiUrl,
      token,
    );
  } catch (err) {
    const reason = humanReadableApiError(err instanceof Error ? err.message : String(err));
    appendResult(resolvedDir, {
      testName,
      specFile,
      projectName,
      status: 'FAIL',
      reason,
      method: 'AI',
      baselineFile: `${filePrefix}.baseline.png`,
      currentFile: currentFileName,
      timestamp: new Date().toISOString(),
    });
    await pushToPlaywright(testInfo, name, 'FAIL', reason, resolvedDir, `${filePrefix}.baseline.png`, currentFileName, 'AI');
    visionFail(failMode, name, reason);
    return;
  }

  // ERROR: AI temporarily unavailable — record but do NOT fail the Playwright test
  if (result.status === 'ERROR') {
    console.log(`⚠️  [BugHunters Vision] AI error: ${name} — ${result.reason}`);
    appendResult(resolvedDir, {
      testName,
      specFile,
      projectName,
      status: 'ERROR',
      reason: result.reason,
      method: 'AI',
      baselineFile: `${filePrefix}.baseline.png`,
      currentFile: currentFileName,
      timestamp: new Date().toISOString(),
    });
    await pushToPlaywright(testInfo, name, 'ERROR', result.reason, resolvedDir, `${filePrefix}.baseline.png`, currentFileName, 'AI');
    return; // test stays green
  }

  appendResult(resolvedDir, {
    testName,
    specFile,
    projectName,
    status: result.status,
    reason: result.reason,
    method: 'AI',
    baselineFile: `${filePrefix}.baseline.png`,
    currentFile: currentFileName,
    timestamp: new Date().toISOString(),
  });
  await pushToPlaywright(testInfo, name, result.status, result.reason, resolvedDir, `${filePrefix}.baseline.png`, currentFileName, 'AI');

  if (result.status === 'PASS') {
    console.log(`🤖 [BugHunters Vision] AI PASS: ${name}`);
  } else {
    visionFail(failMode, name, result.reason);
  }
}
