/**
 * Captures: one JSON line per evaluated answer, so a run can be re-scored offline
 * (`ai-eval evaluate --captures reports/captures/<run-id>`) without calling the applications again.
 * Each worker appends to its own file, so lines never interleave. PII is redacted before writing:
 * in the free text (the test case and the judge's reasons), never in identifiers such as the run id.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import type { CaptureRecord } from '../eval-api.types';
import { redactDeep, redactPii } from './redact';

export function captureFile(captureDir: string, runId: string, project: string, workerIndex: number): string {
  return path.join(captureDir, runId, `${project}-w${workerIndex}.jsonl`);
}

/** The record with PII masked in its free text: the test case and the judge's reasons and errors. */
export function redactCapture(record: CaptureRecord): CaptureRecord {
  const text = (value: string | null): string | null => (value === null ? null : redactPii(value));
  const response =
    record.response === null
      ? null
      : {
          ...record.response,
          results: record.response.results.map((result) => ({
            ...result,
            reason: text(result.reason),
            error: text(result.error),
          })),
        };
  return { ...record, request: { ...record.request, case: redactDeep(record.request.case) }, response };
}

export class CaptureSink {
  constructor(
    readonly file: string,
    private readonly redactPii: boolean,
  ) {}

  /** Appends the record (redacted if configured) and returns what was written. */
  write(record: CaptureRecord): CaptureRecord {
    const written = this.redactPii ? redactCapture(record) : record;
    mkdirSync(path.dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(written)}\n`, 'utf8');
    return written;
  }
}
