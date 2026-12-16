import { describe, expect, it } from 'vitest';
import * as entry from '../src/index.ts';

// workerd treats every named export of a Worker's entry as an entrypoint and refuses to load the Worker if one is a
// plain value; the console, admin and email-issuer tests bind this Worker as a service and then fail to start.
describe('the API entry', () => {
  it('exports only functions and classes by name', () => {
    const plain = Object.entries(entry)
      .filter(([name]) => name !== 'default')
      .filter(([, value]) => typeof value !== 'function')
      .map(([name]) => name);
    expect(plain).toEqual([]);
  });
});
