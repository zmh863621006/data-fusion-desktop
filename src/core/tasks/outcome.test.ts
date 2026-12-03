import { expect, it } from 'vitest';
import { taskHasGaps } from './outcome';

it('uses persisted skip and date coverage metadata, including older timeout-only tasks', () => {
  for (const progress of [{ current: 1, skippedRequests: 1 }, { current: 1, skippedRecords: 1 }, { current: 1, partial: true },
    { current: 1, collectionRanges: [{ startDate: '2026-01-01', endDate: '2026-01-31', partial: true }] }]) {
    expect(taskHasGaps({ status: 'completed', progress })).toBe(true);
    expect(taskHasGaps({ status: 'running', progress })).toBe(false);
  }
  expect(taskHasGaps({ status: 'completed', progress: { current: 0 } })).toBe(false);
});
