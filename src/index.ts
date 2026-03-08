import type { Page, Locator } from '@playwright/test';
import { runVisionCheck } from './check';
import type { VisionCheckOptions } from './types';

export type { VisionMode, TestResult, Meta, VisionCheckOptions } from './types';
export { BugHuntersVisionReporter } from './reporter';
export type { BugHuntersVisionReporterOptions } from './reporter';
export { getLastRemainingBalance } from './check';

export const vision = {
  /**
   * Take a visual snapshot and compare it against the baseline.
   *
   * @param target   - Playwright `Page` or `Locator` to screenshot.
   * @param name     - Unique step name (used as the baseline filename stem).
   * @param promptOrOptions - AI hint string (legacy) OR `VisionCheckOptions` object
   *                          (`{ prompt?, mask? }`). Both forms are fully supported.
   *
   * @example
   * // Legacy string prompt (still works):
   * await vision.check(page, 'dashboard', 'Ignore the timestamp in the top-right corner.');
   *
   * // New options object with mask:
   * await vision.check(page, 'dashboard', {
   *   prompt: 'Ignore the timestamp in the top-right corner.',
   *   mask: [page.locator('.live-clock'), page.locator('.ad-banner')],
   * });
   */
  async check(
    target: Page | Locator,
    name: string,
    promptOrOptions?: string | VisionCheckOptions,
  ): Promise<void> {
    const prompt = typeof promptOrOptions === 'string'
      ? promptOrOptions
      : promptOrOptions?.prompt;
    const mask = typeof promptOrOptions === 'object' && promptOrOptions !== null
      ? promptOrOptions.mask
      : undefined;
    return runVisionCheck({ target, name, prompt, mask });
  },
};
