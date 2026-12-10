// @vitest-environment happy-dom
// D1007 piece 1: the request window's retired wordings, as the watch over every rendered window finds them.
// (plain-words.ts `retiredWording`, part of `jargonWatch`): each rule finds what it is for, and nothing else.
import { describe, expect, it } from 'vitest';
import { retiredWording } from './plain-words.ts';

describe('the request window’s retired wordings (D1007 piece 1)', () => {
  const win = (html: string): Element => {
    const el = document.createElement('div');
    el.innerHTML = html;
    return el;
  };
  it('finds "acts as you" above the fold, not in the fold', () => {
    expect(retiredWording(win('<p>This acts as you: x can use anything.</p>'))).toHaveLength(1);
    expect(retiredWording(win('<p>This is done in your name.</p><details><p>acts as you</p></details>'))).toEqual([]);
  });
  it('a message Journear reads: "every network" only in the fold, and it must be there', () => {
    const fold = '<details><p class="no-network-detail">Your signature counts on every network, real-money ones included.</p></details>';
    expect(retiredWording(win(`<div class="message-agree">Signing means you agree to this message.</div>${fold}`))).toEqual([]);
    expect(retiredWording(win(`<div class="message-agree">Your signature counts on every network.</div>${fold}`))).toHaveLength(1);
    expect(retiredWording(win('<div class="message-agree">Signing means you agree to this message.</div><details></details>'))).toHaveLength(1);
    // A message it can't read, or raw signing, still says it in view: no `message-agree` note, nothing found.
    expect(retiredWording(win('<div class="no-network">Your signature counts on every network, real-money ones included.</div>'))).toEqual([]);
  });
  it('"(Ethereum-style)" only where no Network row names the network', () => {
    expect(retiredWording(win('<dl class="account-facts"><dt>Your account</dt><dd>0x12…ab (Ethereum-style)</dd><dt>Network</dt><dd>Sepolia</dd></dl>'))).toHaveLength(1);
    expect(retiredWording(win('<dl class="account-facts"><dt>Your account</dt><dd>0x12…ab (Ethereum-style)</dd></dl>'))).toEqual([]);
    expect(retiredWording(win('<dl class="account-facts"><dt>Your account</dt><dd>0x12…ab</dd><dt>Network</dt><dd>Sepolia</dd></dl>'))).toEqual([]);
  });
});
