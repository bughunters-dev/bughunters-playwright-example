import type { Locator } from '@playwright/test';

export type VisionMode          = 'ai' | 'strict' | 'off';
export type VisionFailMode      = 'hard' | 'soft';
export type VisionDataTolerance = 'tolerant' | 'strict';

/**
 * Options for vision.check() — all fields optional.
 * Compatible with both the old string prompt and new options object signature.
 */
export interface VisionCheckOptions {
  /** AI evaluation hint — same as the legacy third string argument. */
  prompt?: string;
  /** Playwright Locators to mask (paint magenta) before screenshot + pixelmatch. */
  mask?: Locator[];
}

export interface TestResult {
  index: number;
  testName: string;       // "Test title › step name"
  specFile?: string;      // spec filename, e.g. "dashboard.spec.ts"
  projectName?: string;   // Playwright project name (e.g. "widget-chromium")
  status: 'PASS' | 'FAIL' | 'BASELINE_CREATED' | 'ERROR';
  reason: string;
  method: 'AI' | 'FAST_PIXEL_MATCH' | null;
  baselineFile: string;
  currentFile: string | null;
  timestamp: string;
}

// One Playwright test (per project) grouped with all its visual-check steps
export interface TestGroup {
  testTitle: string;
  specFile?: string;      // spec filename, e.g. "dashboard.spec.ts"
  projectName?: string;   // Playwright project name, used as unique key + display badge
  status: 'PASS' | 'FAIL' | 'BASELINE_CREATED' | 'ERROR';
  passedSteps: number;
  failedSteps: number;
  erroredSteps: number;
  baselineSteps: number;
  steps: TestResult[];
}

export interface Meta {
  generatedAt: string; // ISO-8601 UTC — browser JS will format in local TZ
  total: number;       // number of Playwright tests (groups)
  passed: number;
  failed: number;
  baselines: number;
  errored: number;
}
