import { expect, it } from 'vitest';

it('swallows a refused fetch', async () => {
  expect(await fetch('https://example.com/').then(() => 'answered', () => 'caught')).toBe('caught');
});
