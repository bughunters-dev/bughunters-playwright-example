import * as fs from 'fs';
import * as path from 'path';
import type { TestResult } from './types';

export function appendResult(snapshotsDir: string, result: Omit<TestResult, 'index'>): void {
  const resultsPath = path.join(snapshotsDir, 'results.json');
  const existing: TestResult[] = fs.existsSync(resultsPath)
    ? JSON.parse(fs.readFileSync(resultsPath, 'utf-8'))
    : [];
  existing.push({ index: existing.length + 1, ...result });
  fs.writeFileSync(resultsPath, JSON.stringify(existing, null, 2));
}
