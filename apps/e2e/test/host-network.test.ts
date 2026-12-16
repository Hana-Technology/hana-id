// The note a failed e2e test carries when the machine's network changed under it (src/host-network.ts,
// tests/fixtures.ts `hostNetwork`; the D471 test's failure of 2026-12-16).
import { describe, expect, it } from 'vitest';
import { NETWORK_CHANGED, hostNetworkNote, isHostNetworkChange } from '../src/host-network.ts';

describe('host network change', () => {
  it("is only Chromium's own error for it", () => {
    expect(isHostNetworkChange('net::ERR_NETWORK_CHANGED')).toBe(true);
    expect(NETWORK_CHANGED).toBe('net::ERR_NETWORK_CHANGED');
    // A refused or reset connection, an abort, another browser's words: the stack's or the test's, not the machine's.
    for (const other of ['net::ERR_CONNECTION_REFUSED', 'net::ERR_ABORTED', 'net::ERR_INTERNET_DISCONNECTED', 'The network connection was lost.', '', null, undefined]) {
      expect(isHostNetworkChange(other)).toBe(false);
    }
  });

  it('no such failure, no note', () => {
    expect(hostNetworkNote([])).toBeNull();
  });

  it('names the cause, the count and the requests, without their queries or fragments', () => {
    const note = hostNetworkNote(['http://127.0.0.1:6220/assets/callback-3STFJIOI.js', 'http://127.0.0.1:6220/login/callback#access_token=secret', 'http://127.0.0.1:6230/v1/app?pk=pk_test_x']);
    expect(note).toContain("The machine's network changed during this test");
    expect(note).toContain('failed 3 requests with net::ERR_NETWORK_CHANGED');
    expect(note).toContain('http://127.0.0.1:6220/assets/callback-3STFJIOI.js, http://127.0.0.1:6220/login/callback, http://127.0.0.1:6230/v1/app)');
    expect(note).not.toContain('secret');
    expect(note).not.toContain('pk_test_x');
    expect(note).toContain("not Hana's: rerun once the network is steady");
  });

  it('lists five and counts the rest', () => {
    const urls = Array.from({ length: 7 }, (_, i) => `http://127.0.0.1:6220/assets/chunks/chunk-${i}.js`);
    const note = hostNetworkNote(urls) ?? '';
    expect(note).toContain('failed 7 requests');
    expect(note).toContain('chunk-4.js and 2 more)');
    expect(note).not.toContain('chunk-5.js');
    expect(hostNetworkNote(urls.slice(0, 1))).toContain('failed 1 request with');
  });
});
