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
    expect(retiredWording(win(`<div class="message-agree">Read all of this. Sign only if you agree. It counts everywhere, not only in App.</div>${fold}`))).toEqual([]);
    expect(retiredWording(win(`<div class="message-agree">It counts everywhere, not only in App. Your signature counts on every network.</div>${fold}`))).toHaveLength(1);
    expect(retiredWording(win('<div class="message-agree">Read all of this. Sign only if you agree. It counts everywhere, not only in App.</div><details></details>'))).toHaveLength(1);
    // A message it can't read, or raw signing, still says it in view: no `message-agree` note, nothing found.
    expect(retiredWording(win('<div class="no-network">Your signature counts on every network, real-money ones included.</div>'))).toEqual([]);
  });
  it('finds the superseded wordings, and a message’s note without its caution', () => {
    const fold = '<details><p class="no-network-detail">Your signature counts on every network, real-money ones included.</p></details>';
    for (const old of ['Signing means you agree to this message. Read all of it. Sign only if you agree.', 'Go back to App to see the result.', 'Sign only if you agree with what the message says.']) expect(retiredWording(win(`<p>${old}</p>`)).length, old).toBeGreaterThan(0);
    expect(retiredWording(win(`<div class="message-agree">Read all of this. Sign only if you agree.</div>${fold}`))).toHaveLength(1);
    expect(retiredWording(win(`<div class="message-agree">Read all of this. Sign only if you agree. This is a test app, but your signature counts with real money too. Don’t keep real money here.</div>${fold}`))).toEqual([]);
  });
  it('D1011: a method’s name in a NEAR title or line, the amber line’s old form, the title sentence under the plain title', () => {
    expect(retiredWording(win('<h2 class="summary-headline">Use stamps.testnet (collect)</h2>'))).toHaveLength(1);
    expect(retiredWording(win('<h2 class="summary-headline">Do 2 things at once</h2><p class="summary-line">Use c.testnet (a), 2 times</p>'))).toHaveLength(1);
    expect(retiredWording(win('<h2 class="summary-headline">Use stamps.testnet</h2><details><p>Calls collect on stamps.testnet</p></details>'))).toEqual([]);
    expect(retiredWording(win('<p class="summary-line">Use c.testnet, 3 times (attaching 1 NEAR in total)</p>'))).toEqual([]);
    // A program on Journear's list keeps its function's name.
    expect(retiredWording(win('<h2 class="summary-headline">Use the program 0x12ab…cdef (deposit), sending it 0.1 ETH</h2>'))).toEqual([]);
    expect(retiredWording(win('<p>This uses tok.testnet (withdraw). It may move tokens or NEAR you keep with tok.testnet.</p>'))).toHaveLength(1);
    expect(retiredWording(win('<p>This may move tokens or NEAR you keep with tok.testnet.</p>'))).toEqual([]);
    expect(retiredWording(win('<h2 class="summary-headline">Use an unknown program</h2><p>Journear can’t check what this does. The title is only what the program says it does.</p>'))).toHaveLength(1);
    expect(retiredWording(win('<h2 class="summary-headline">Send 1 unit of an unlisted token</h2><p>Journear can’t check what this does. The title is only what the program says it does.</p>'))).toEqual([]);
  });
  it('"(Ethereum-style)" only where no Network row names the network', () => {
    expect(retiredWording(win('<dl class="account-facts"><dt>Your account</dt><dd>0x12…ab (Ethereum-style)</dd><dt>Network</dt><dd>Sepolia</dd></dl>'))).toHaveLength(1);
    expect(retiredWording(win('<dl class="account-facts"><dt>Your account</dt><dd>0x12…ab (Ethereum-style)</dd></dl>'))).toEqual([]);
    expect(retiredWording(win('<dl class="account-facts"><dt>Your account</dt><dd>0x12…ab</dd><dt>Network</dt><dd>Sepolia</dd></dl>'))).toEqual([]);
  });
});
