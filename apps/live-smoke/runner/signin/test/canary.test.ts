import { describe, expect, it } from 'vitest';
import { SCENARIOS, leaks, said } from './canary.ts';

describe('no secret leaves the helper (canary key, address and code)', () => {
  it('the search finds each canary form it looks for', () => {
    expect(leaks('Bearer am_not-real_CANARY_c4n4ry_9f8e7d6c5b4a')).not.toHaveLength(0);
    expect(leaks('to canary.inbox+lss@agentmail.to')).not.toHaveLength(0);
    expect(leaks('Canary.Inbox%2Blss%40agentmail.to')).not.toHaveLength(0);
    expect(leaks('code 864209')).not.toHaveLength(0);
    expect(leaks('am_not-real_CAN\nARY_c4n4ry_9f8e7d6c5b4a')).not.toHaveLength(0);
    expect(leaks('Canary.Inbox+lss&#64;agentmail.to')).not.toHaveLength(0);
    expect(leaks('for Canary.Inbox+lss only')).not.toHaveLength(0);
  });

  it.each(Object.keys(SCENARIOS))('%s: no form of any secret in a log line or the result, and nothing thrown', async (name) => {
    const { logs, result, threw } = await said(name);
    expect(threw).toBe(false);
    expect(leaks(logs)).toEqual([]);
    expect(leaks(result)).toEqual([]);
  });
});
