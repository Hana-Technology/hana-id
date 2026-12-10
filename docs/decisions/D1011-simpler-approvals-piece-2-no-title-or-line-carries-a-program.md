### D1011. Simpler approvals, piece 2: no title or line carries a program's own word; "Use an unknown program"; calls to one NEAR program are one line
- Date 2026-12-10 · Status: **built on `feat/approvals-titles`, not merged, not deployed; the wording and the
  grouping decided by the Tech Lead 2026-12-10** (the table is in `docs/simpler-approvals-spec.md`, "Piece 2 as
  built") ·
  Follows D1007 (decision 3: the method's name out of the title, into the fold, for unknown EVM programs and NEAR
  calls) · Amends D810 (a NEAR call's line "names the contract and the method": it names the contract; the details
  name the method), D814 (calls to one NEAR program group whatever their methods) and D978 (the title sentence is
  gone where the title claims nothing).
- Why: a function's or method's name is whatever the program's author wrote. A harmful program can call its method
  `claim_free_reward`, and the title then repeated it in the largest text of the window.
- **EVM, a program Journear doesn't know, alone in a request, when Journear can say no more than "use the
  program"** (a function it doesn't know, a multicall, or one it reads only by its name, such as `deposit()`): the
  title is "Use an unknown program" (with ", sending it 0.01 ETH" when coin goes with it). No address and no
  function name. The summary carries the program (`ApprovalSummary.programRow`) and the page writes it whole in the
  "Program" row, in the place the title's row had (right after the red box; in the "You send" card when coin is
  sent). The red line is the plain "Journear can't check what this does. It could take your money or tokens. If
  you're not sure, reject it." for all of them: "The title is only what the program says it does." is no longer
  said under a title that claims nothing. It is still said where the title is the program's claim (a transfer, a
  permission, a withdraw on a program Journear doesn't know: unchanged).
- **In a sponsored batch** a line still names its program by its short address ("Use the program 0x12ab…cdef":
  two programs must be told apart), without the function's name; the batch's red line is unchanged.
- **A program on Journear's list keeps its function's name** ("Use the program … (deposit)"): its code is known.
  A function Journear doesn't know there keeps "Use the program …" and its line.
- **NEAR**: a call's title and line are "Use stamps.testnet" (also "… with information Journear can't read", "… in
  a non-standard way"), never with the method. The amber line is "This may move tokens or NEAR you keep with
  stamps.testnet. Approve only if you expected this from {App}." (bullet: "May move tokens you keep with
  stamps.testnet"), said once per program.
- **Grouping (a behaviour change, called out for the security review):** a line no longer says a method, so plain
  calls to one program read the same and are one line with their count ("Use c.testnet, 3 times (attaching 1 NEAR
  in total)"). Before, each method had its own line, so five different plain methods overflowed the four lines:
  "…and 2 more steps", the red "steps not listed" box, and on a relayed request the "NEAR leaving your account"
  row kept. Now they are one line, all in view: no box from the overflow, and the relayed request drops that row as
  one such call does. A value-like name still brings the amber line; calls Journear can't read still have their own
  lines and the red box. The other choice, one line per method with nothing to tell the lines apart, was rejected.
- **Signals that are weaker by design** (the security review of PR 312, 2026-12-10): (1) five or more different
  plain methods on one program no longer bring the red "steps not listed" box, since plain calls to one program can
  no longer overflow the lines; (2) the amber "may move tokens" line no longer names the method and is said once per
  program, not once per method; (3) a relayed request of five or more different plain methods drops the repeated
  "None of your NEAR" row, as one such call does. Steps that are left out still make a request not free and still
  bring the box (calls Journear can't read, sends to several accounts: tested). No red per-step bullet is lost: the
  page drops one only when its step's line is in view, and only control changes have one, never a function call
  (`groupSteps`' and `renderApproval`'s comments say so; tested in the web package's "D1011" block).
- **The Tech Lead's decisions (2026-12-10, on PR 312; nothing left open):** (1) the wording as built is approved,
  every row; no alternative taken. (2) The grouping, one line per NEAR program whatever the methods, is accepted
  with the three weaker signals known; a line such as "N of these may move tokens" is not taken. (3) Stellar program
  calls get the same treatment in a follow-up piece (branch `feat/approvals-titles-stellar`; built, below). (4) A program on
  Journear's reviewed list keeps its function's name in the title. (5) The spec's two extra NEAR lines ("NEAR sent
  with this", "It can also use tokens you keep with …") are dropped. Not asked, and left as built: the red line of a
  NEAR standard method with odd arguments still names that method; EVM says "Use an unknown program" while NEAR
  names the account.
- **The Stellar follow-up (decision 3; built 2026-12-10 on `feat/approvals-titles-stellar`, not merged, not
  deployed; the approved pattern, no new wording decision):** a lone Stellar program call to a program Journear
  doesn't know, when Journear can say no more than "use the program", is titled "Use an unknown program" (was "Use
  the program C… (swap)"); an authorization entry for such a call is "Approve using an unknown program" (was "Approve
  using the program C… (swap)"). The program is carried in `programRow` and written whole in its "Program" row; the
  red line is the plain one, unchanged. Among several steps the line is "Use the program C…", and a call approved
  under another reads "It also approves using the program C….", both without the function's name. A program on
  Journear's list keeps "(swap)" in all three. Unlike NEAR's plain calls, Stellar's are never merged: Journear can't
  read them (they are red), so each keeps its own step, as NEAR's unreadable calls do; no signal is weaker. A token
  call on a program Journear doesn't know keeps its reading and "The title is only what the program says it does."
  The details name the function as before. Tests: the "D1011 (Stellar)" block in
  `packages/core/test/approval-unknown-contract.test.ts`, the web package's "D1011" block, and two more windows in
  the screenshot spec.
- **The name stays in the details**, unchanged: "Function deposit()" or "Unknown function 0x…" (EVM), "Calls
  collect on stamps.testnet" (NEAR). Nothing opens by itself.
- Not changed: any risk level or colour, what is decoded, signed or bound by the approval digest, the buttons, the
  fold rule; Stellar program calls in piece 2 itself (the follow-up below changes them); the red line of
  a NEAR standard method with odd arguments (it names the standard's method, one of five fixed names).
- Tests: `packages/core/test/approval-unknown-contract.test.ts` ("D1011"), `approval-summary.test.ts`,
  `packages/web/test/auth/approval-unknown-contract.test.ts` ("D1011"), the retired-wording watch on every rendered
  window (`packages/web/test/auth/plain-words.ts`), `apps/e2e/tests/approval-summary.spec.ts`, and the screenshot
  spec `apps/e2e/tests/approvals-titles-shots.spec.ts`.
- Address impact: none (wording and a row; no path and no derivation).


