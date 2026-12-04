import { describe, expect, it } from 'vitest';
import {
  RoutingError,
  selectDestinationPure,
  type RoutingCandidate,
} from '../services/routing.js';

const baseDate = new Date('2026-01-01T00:00:00Z');

function makeCandidate(overrides: Partial<RoutingCandidate>): RoutingCandidate {
  return {
    id: 'acc-1',
    provider: 'google_drive',
    displayName: 'Drive A',
    isEnabled: true,
    status: 'connected',
    priority: 100,
    quotaAvailableBytes: 10_000,
    reservedBytes: 0,
    createdAt: baseDate,
    ...overrides,
  };
}

describe('Upload Routing Engine', () => {
  it('should pick account with greatest available space after subtracting reservations', () => {
    const candidates: RoutingCandidate[] = [
      makeCandidate({ id: 'a', displayName: 'A', quotaAvailableBytes: 10_000, reservedBytes: 8_000 }),
      makeCandidate({ id: 'b', displayName: 'B', quotaAvailableBytes: 6_000, reservedBytes: 0 }),
      makeCandidate({ id: 'c', displayName: 'C', quotaAvailableBytes: null }),
    ];

    const res = selectDestinationPure(candidates, 1_000, 'most_available', 0, null);
    expect(res.accountId).toBe('b');
  });

  it('should rotate round-robin and skip disabled or full providers', () => {
    const candidates: RoutingCandidate[] = [
      makeCandidate({ id: 'a', createdAt: new Date(1000), quotaAvailableBytes: 5_000 }),
      makeCandidate({ id: 'b', createdAt: new Date(2000), isEnabled: false, quotaAvailableBytes: 5_000 }),
      makeCandidate({ id: 'c', createdAt: new Date(3000), quotaAvailableBytes: 5_000 }),
    ];

    const first = selectDestinationPure(candidates, 1_000, 'round_robin', 0, 'a');
    expect(first.accountId).toBe('c');

    const second = selectDestinationPure(candidates, 1_000, 'round_robin', 0, 'c');
    expect(second.accountId).toBe('a');
  });

  it('should pick lowest priority number for priority policy', () => {
    const candidates: RoutingCandidate[] = [
      makeCandidate({ id: 'a', priority: 20, quotaAvailableBytes: 5_000 }),
      makeCandidate({ id: 'b', priority: 5, quotaAvailableBytes: 5_000 }),
    ];

    const res = selectDestinationPure(candidates, 1_000, 'priority', 0, null);
    expect(res.accountId).toBe('b');
  });

  it('should reject uploads when concurrent reservations leave insufficient capacity', () => {
    const candidates: RoutingCandidate[] = [
      makeCandidate({ id: 'a', quotaAvailableBytes: 5_000, reservedBytes: 4_500 }),
    ];

    expect(() => selectDestinationPure(candidates, 1_000, 'most_available', 0, null)).toThrow(
      RoutingError,
    );
  });

  it('should never rank unknown quota ahead of known capacity', () => {
    const candidates: RoutingCandidate[] = [
      makeCandidate({ id: 'unlimited', quotaAvailableBytes: null, priority: 1 }),
      makeCandidate({ id: 'drive', quotaAvailableBytes: 2_000, priority: 100 }),
    ];

    const res = selectDestinationPure(candidates, 1_000, 'most_available', 0, null);
    expect(res.accountId).toBe('drive');
  });

  it('should exclude unknown quota accounts from auto and manual routing', () => {
    const candidates: RoutingCandidate[] = [
      makeCandidate({ id: 'unknown', quotaAvailableBytes: null }),
    ];

    expect(() => selectDestinationPure(candidates, 1_000, 'most_available', 0, null)).toThrow(
      RoutingError,
    );
    expect(() =>
      selectDestinationPure(candidates, 1_000, 'most_available', 0, null, 'unknown'),
    ).toThrow(RoutingError);
  });
});
