// The anvil helper itself (D849), on local anvils only: each handle is the anvil it started. The re-review of PR 230
// saw the anvil lane fail once in set-up; the first helper chose a port before anvil bound it, so another anvil taking
// that port in between (same chain id) answered the readiness check and was handed back as ours.
import { describe, expect, it } from 'vitest';
import { FOUNDRY_MISSING, startAnvil } from './anvil.ts';

describe.skipIf(FOUNDRY_MISSING !== null && process.env.HANA_ANVIL_REQUIRED !== '1')('startAnvil', () => {
  it('anvils started at once with the same chain id are each their own: own port, own state, own stop', async () => {
    const nodes = await Promise.all([1, 2, 3, 4].map(() => startAnvil({ chainId: 11155111 })));
    try {
      expect(new Set(nodes.map((n) => n.url)).size).toBe(nodes.length);
      // A mark set on each is seen on that one only.
      const mark = '0x00000000000000000000000000000000000a11ce';
      await Promise.all(nodes.map((n, i) => n.rpc('anvil_setBalance', [mark, `0x${(i + 1).toString(16)}`])));
      expect(await Promise.all(nodes.map(async (n) => Number(await n.rpc<string>('eth_getBalance', [mark, 'latest']))))).toEqual([1, 2, 3, 4]);
      // Stopping one closes its port; the others still answer.
      const [first, ...rest] = nodes;
      await first?.stop();
      await expect(first?.rpc('eth_chainId')).rejects.toThrow();
      for (const n of rest) expect(Number(await n.rpc<string>('eth_chainId'))).toBe(11155111);
    } finally {
      await Promise.all(nodes.map((n) => n.stop()));
    }
  });

  it('an anvil that can\'t start is an error, not a hang', async () => {
    await expect(startAnvil({ args: ['--no-such-flag'] })).rejects.toThrow(/exited/u);
  });
});
