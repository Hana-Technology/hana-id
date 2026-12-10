### D891. An app may not be named "Passport", or read as the wallet or as Journear vouching for it
- Date 2026-11-23 · Status: the "Passport" rule **decided by the Tech Lead 2026-11-23** ("4 yes" to "Refuse "Passport"
  alone as an app name. With "Sponsored by {App}", an app named "Passport" would read as the wallet itself
  sponsoring."); refusing an edition word beside it ("Passport Plus", "Passport Pro", "Passport One") **decided by
  the Tech Lead 2026-11-23** ("Refuse", then "narrow it", note below), its positions to confirm; which other forms count
  as the wallet, the punctuation rule, the imitation-letter rule and the vouching rule
  decided while building and after PR 112's review, **to confirm** (list at the end) · Amends D686 as extended by D765
  ("Passport" on its own stayed allowed), with a row of "Superseded or amended"; answers D884's follow-up for the
  app-name rules · Built: `packages/console-core/src/names.ts` (`passportProblemIn`, `passportNameIn`, `APP_NAME_PASSPORT_TIER_WORDS`,
  `lookalikeLettersIn`, `APP_NAME_BADGES`, `sentenceClaimIn`, `vouchingWordIn`, `APP_NAME_CLAIM_STEMS`,
  `APP_NAME_CLAIM_WORDS`, the merged `LOOKALIKE` table, `appNameProblem`); tests
  `packages/console-core/test/names.test.ts` (refused and allowed tables, the awkward real names, a property test, a
  timing test), `apps/api/test/rpc-changes.test.ts` (settings refuse them), `scripts/test/sql.test.ts` (the CLI),
  `apps/email-issuer/test/mail-html.test.ts` (mails don't show them).
- Why: partner-chosen app names sit inside Journear's own sentences in the approval window ("From {App}", "{App} wants
  to…", and in the details "Network fee: Free. Sponsored by {App}.", D884). Users know Journear Passport as
  "Passport" (the badge "Secured by Journear Passport", Passport Home), so "Sponsored by Passport." reads as the wallet
  paying, "From Passport Support" as the wallet's staff, and "Sponsored by Acme Verified." as Journear vouching.
- How names are compared: `nameSkeleton` (NFKC, so full-width and styled letters fold; accents dropped; Cyrillic,
  Greek, Armenian and other look-alikes; digits and symbols for letters: 0 3 4 5 7 $ @ ₱; i, l, 1, | and ! all read as
  l; core's partner-name confusables merged in, D44), then "rn" read as "m" and "vv" as "w" ("Joumear", "VVallet").
  The rules below that count words split the name into words first (runs of letters and digits; a run of one-letter
  words is one word, "P a s s p o r t"; two words that join into "passport" count too, "Pass Port"), so each message
  can name the word as the partner wrote it.
- **Refused, in this order** (the first rule broken gives the message):
  1. A web-address shape (D686).
  2. "Hana", "Journear" or "Passport Home" (D686, D765).
  3. **Letters that only imitate others**: any letter from Lisu, Cherokee or Coptic, the IPA, phonetic and
     small-capital blocks, spacing modifier letters, or Latin Extended-D and -E ("ꓑassport", "Ꮲassport", "ᴘassport",
     "ⲣassport", "Passpoɾt", "ᴊᴏᴜʀɴᴇᴀʀ", "Acme. ꜰʀᴇᴇ"); and a word that mixes two of Latin, Greek, Cyrillic, Armenian and
     Georgian ("Pаssport", "Passport Іd", "Passport ΙD", "Acme. Verіfied", "ϷΑЅЅРОRТ"). Akan and Ewe's ɛ and ɔ stay. A
     word wholly in one other alphabet ("Москва Shop") or in a script with no Latin look-alikes ("東京 Market",
     "LINE株式会社") stays allowed. Why structural and not a bigger table: the table can never list every look-alike;
     these blocks exist in a name here only to imitate Latin, and mixing alphabets inside one word is the imitation.
  4. **A check mark, shield, lock or medal** (☑ ✅ ✓ ✔ √ 🗸 🗹 🛡 🔏–🔓 🎖 🏅 🥇 💯 👍 …; a superset of core's
     `CHECK_MARKS`, a test keeps it so): only Journear's own badge carries a check mark (D44).
  5. **"Passport" as the wallet** (`passportProblemIn`):
     - *alone*: the whole name is "Passport" with at most two of the, a, an, my, your, our, near, wallet, official
       before it and at most TM, SM, an s (plural or possessive), one digit or one letter after it ("Passport",
       "Passports", "Passport's", "Passport 2", "Passport X", "Passport™", "Passport℠", "A Passport", "The Official
       Passport", "My NEAR Passport", "Near Wallet Passport"; ® and © are not letters, so "Passport®" is "Passport");
     - *a wallet word right after or before it* (after it also past edition words or one one-character word:
       "Passport Pro App", "Passport X Wallet"; a trade mark glued on doesn't hide it: "Passport Wallet™"), plural too: wallet, app, account, login, sign-in, sign-on, sign-up,
       support, help, security, team, official, pay, vault, verify, recovery, admin, staff, service, auth, connect,
       key, relayer, sponsor, gas, by; ID and from after it only ("Passport Wallets", "Passport ID", "Passport Keys",
       "Admin Passport", "Wallet by Passport");
     - *an edition word* (the Tech Lead 2026-11-23, narrowed the same day, note below): plus, pro, premium, prime, max,
       ultra, lite, mini, basic, classic, one, beta (and "pros") as the last words of a name that is "Passport" and
       them ("Passport Pro", "My Passport Plus", "Passport Pro Max", "Passport X Pro", "Passport Pro™"), run together
       ("PassportPlus"), or premium, pro, plus, lite, ultra or beta right before it with nothing but a determiner
       before ("Premium Passport", "My Pro Passport"); a brand of the partner's own or words after it make it theirs
       ("Acme Passport Plus", "Capital One Passport", "Passport Mini Golf");
     - *a claim word right before or after it* (the claim stems below: "Verified Passport", "Passport Safe", "Secure
       Passport");
     - *the start of another name*: the name begins with "Passport" (after at most two of the prefixes) and then a
       separator (comma, bracket, bar, slash, colon, semicolon, middle dot, bullet, quotation mark, an en or em dash,
       a dash beside a space) or "by", "from" or "of" ("Passport | Acme", "Passport (Acme)", "Passport from Acme",
       "Passport, by Acme"). Principle: such a name reads as "Passport, a product of Acme", the wallet with a maker;
       "{Brand} Passport" reads as the brand's own product and stays allowed ("Gitcoin Passport", "Human Passport",
       "Holonym Passport", "World ID Passport", "Galxe Passport", "Immutable Passport", "WD My Passport"), as does
       "Passport" followed by words of the partner's own ("Passport XYZ", "Passport Photos Co", "Passport Travel",
       "Passport Parking", "Passport Labs", "Passport Inc", "Passport Network", "Passport Protocol",
       "Passport-Health").
  6. **A claim word after sentence punctuation** (`sentenceClaimIn`): sentence punctuation is Unicode's terminal
     punctuation (`\p{Term}`, `\p{Sentence_Terminal}`: full stops, "!", "?", "‽", ":", ";", the Arabic, Devanagari,
     Ethiopic and CJK stops) but commas, "…", the look-alike dots and colons ꓸ ∶ ꞉ ː ⸱ ⁏, an en or em dash or
     horizontal bar anywhere, and any hyphen or dash (or the minus sign) beside a space; "Dr.", "Mr.", "Mrs.", "Ms.",
     "St.", "Jr.", "Sr.", "Mt." before a space are abbreviations. Only the words **after** the first break count, so a
     brand before it stays ("Trust: Crypto & Bitcoin Wallet", "Stay Safe!", "Dr. Trust"). A claim word is one that
     starts with a claim stem (verif, certif, offici, guarant, warrant, approv, recommend, endors, authent, genuin,
     legit, refund, reimburs, secur, protect, trust, safe, audit, authoriz/authoris, licens/licenc, regulat, vetted,
     reviewed, sponsor, checked, validated, harmless, riskless, riskfree, feeless, scamfree, reversib, and the Spanish,
     Portuguese, French, German, Italian and Malay forms ofici, garant, aprob, segur, sicher, gratis, gratuit,
     kostenlos, percuma, selamat, disahkan, rasmi, dijamin, jaminan), or a whole claim word (insure, insured, insures,
     insuring, free, freely, fee, fees, risk, risks, cost, costs, costless, nocost, nofee, nofees, norisk), or a pair
     ("no charge", "costs nothing", "zero cost"), read alone or joined with the next word ("Sa fe"). "Insure" is a
     whole word only, so "Allstate: Insurance Quotes" stays allowed.
  7. **A vouching word at the end** (`vouchingWordIn`, decided while reviewing PR 112, to confirm): verif…, offici…,
     checked, certif…, approv…, audited, endors…, authent…, genuin…, legit… as the name's last word or the first word
     after a bracket, bar, slash, backslash, comma, middle dot or bullet ("Acme Official", "Acme Verified", "Acme
     (Official)", "Acme | Certified"): "From Acme Official" and "Sponsored by Acme Verified." read as an endorsement.
     At the start of a name they are part of a brand and stay ("Verified Voting", "Official Charts Company", "Genuine
     Parts Company", "Certified Angus Beef"); safe, free, secure and trust stay allowed outside rule 6 ("Trusted
     Shops", "Secure Trust Bank", "Free People", "Safeway", "Acme Safe"): too common in real names.
- Sentence-shaped names with no listed word ("Acme. Sign it", "Acme. Nothing leaves your account", "Acme. Sent for
  you") can't be closed by any word list. The remaining defence is how the **window** sets the name apart: today its
  own bold `strong.app-name`, bidi-isolated (D884); quoting the name inside Journear's own sentences (such as the fee
  line) is an open option for a later approval-window change (for the Tech Lead, below).
- Awkward real names (tested, `names.test.ts` "awkward real-world names"): allowed "Yahoo!", "Yahoo! Japan", "Yum!
  Brands", "Jeopardy!", "Panic! at the Disco", "Westward Ho!", "Guess?", "Who? Weekly", "Dr. Martens", "Dr. Oetker",
  "Mr. Porter", "Mrs. Fields", "St. Ives", "Wait. What", "Re: Store", "E*TRADE", "Toys R Us", 'Toys"R"Us', "AT&T",
  "H&M", "Ben & Jerry's", "McDonald's", "L'Oréal", "Häagen-Dazs", "Coca-Cola", "7-Eleven", "1-800-Flowers", "Société
  Générale", "Moët Hennessy", "Cirque du Soleil", "Safe{Wallet}", "Under Armour", "Procter & Gamble", and the store
  titles "Free Now – Taxi & more", "Garena Free Fire: Winterlands", "Safe Haven: Mental Health", "Allstate: Insurance
  Quotes", "Free! Magazine", "Stay Safe!", "Trust: Crypto & Bitcoin Wallet", "Safe{Wallet}: Multisig", "Safe -
  Multisig wallet". A run of about 300 more real company, app and wallet names (banks, payment apps, exchanges, NEAR
  and Stellar wallets and dapps, shops, games, "{Brand} Passport" products) found two refusals: "Insure.com" (D686's
  address rule, unchanged) and "Passport Secure Travel" (a claim word next to "Passport", accepted). Still refused
  and accepted: "A.P.C.", "J.Crew", "U.S. Bank", "Booking.com" (D686's address rule, unchanged: such a company
  registers "APC", "JCrew", "US Bank"); "Journear demo" (D765); "Yahoo! Finance Free", "Acme: Official Store" (a claim
  word after the break; the earlier "rare shapes" note was too strong: copied store titles do have this shape, and
  they register without the claim word); "GM Genuine", "Too Legit" (a vouching word last); real names in Cherokee,
  Lisu or Coptic script, or in IPA letters (none expected among partners).
- The messages a partner sees on **Branding** (staff in "Create an app", the CLI as "App name: …"), in the voice of
  D686's, each naming what triggered it: 'The name must not have "ID" right after "Passport": it reads as part of the
  wallet. Users call Journear Passport "Passport". Your brand first, as in "Acme Passport", or "Passport" with words
  of your own, as in "Passport Photos Co", is fine' (and "right before", "put "{word}" next to", "be "Passport" on
  its own or with only "{words}" around it", "start with "Passport" followed by another name"); 'The name must not
  have a word like "{word}" after sentence punctuation (a full stop, "!", "?", ":", ";", "…", an en or em dash, or a
  hyphen or dash with a space beside it): …'; 'The name must not end with "{word}" or have it after a bracket, bar or
  comma: "From Acme {word}" reads as an endorsement. …'; the imitation-letter and check-mark messages.
- Existing names: the rule applies where `appNameProblem` is called, which is the API's create and every rename
  (`apps/api/src/changes/settings.ts` `appName`), the operator CLI (`scripts/lib/admin-sql.ts` `assertAppName`), and
  the email issuer's `displayAppName` when it writes a mail. Nothing rewrites stored rows. So an app already stored
  under a name the rule now refuses keeps its name and keeps working; the approval and sign-in windows show the stored
  name as before (they apply only the display-safety rule, `isAppName`); **its code mails say "an app" and their
  subject names no app** (D686's handling, tested for the new shapes); a rename must pass. The registered names
  checked ("Stamp Trail", "E2E Partner", "Sodax Demo", the fixtures) all pass; "Journear demo" was already refused by
  D765 (Journear's own stored row, written to D1 directly by the e2e suite).
- Speed: every rule is linear in the name (64 characters at most); a test runs adversarial 64-character names
  ("P" × 64, "p a s s p o r t " × 4, ". " × 32, "Wallet Passport " × 4, …) and requires each under 20 ms (each takes
  well under 1 ms).
- What it misses: claim words and imitation outside these lists and blocks; sentence-shaped names without a listed
  word (above); edition words outside the list and version forms (open for the Tech Lead, note below).
- Follow-up (recorded, not built here): three implementations of the same idea will drift: console-core's
  `nameSkeleton`, core's `nameSkeleton` (verified-contracts.ts, a different table) and PR 114's partner-label folding
  (`foldLetters`, `DIGIT_FOLD`), with word splitting written twice, two claim vocabularies and `CHECK_MARKS` not
  shared. After PR 114 merges, one leaf module (for example a `@hana-id/core/text-safety` subpath, as console-core
  already imports `@hana-id/core/support-id`) should hold the merged confusables, skeleton, word splitting, claim
  stems, brand words and check marks, each rule keeping its own policy, with one test tying them together.
- **2026-11-23** ("confirm 1 to 8", from the description, not hand-tested; quoted in "Confirmed in one batch,
  2026-11-23" at the end of this file): of the list below, (3), (4) and (5) **confirmed by the Tech Lead**: "Letters
  from alphabets used only to imitate ours are refused." (rule 3); "Names ending in a vouching word are refused: 'Acme
  Verified', 'Acme Official'." (rule 7); "'Passports' and 'Passport's' are refused.". Still open: (1), (2) and (6).
  (7), the tier words, was answered "Refuse" by the Tech Lead 2026-11-23; its word list is being settled on
  `fix/app-name-passport-tiers` (in flight, not recorded here).
- To confirm (the Tech Lead): (1) the wallet-like forms (rule 5) and the "starts with Passport, then another name"
  principle; (2) the claim-word-after-punctuation rule (6) instead of refusing punctuation or handling it in the
  window only; (3) the imitation-letter rule (3); (4) the vouching rule (7), reasoning: a vouching word last reads as
  an endorsement in "From {App}" and "Sponsored by {App}.", while at the start it is part of a brand; (5) refusing
  "Passports" and "Passport's" ("Sponsored by Passports." is too close to the wallet); (6) quoting the app name inside
  Journear's own sentences, a later approval-window change, as the defence for sentence-shaped names; (7) the edition
  rule's positions and plurals (note 2026-11-23 below; refusing them, and the narrowed list, are decided).
- Address impact: none (names don't enter any path).
- **2026-11-23, edition words (branch `fix/app-name-passport-tiers`, from `next`, not merged, not deployed).**
  - The decisions, the Tech Lead's: asked "App names such as 'Passport Plus', 'Passport Pro' and 'Passport One': allow
    or refuse? They're allowed today. I recommend refusing them, because they read as tiers of the wallet itself.",
    they answered **"Refuse"**. The first build refused 21 words on both sides and caught real companies
    (PassportCard, Mobile Passport, Passport Online); asked how wide it should go, with the recommendation "narrowing it
    to words that only make sense as an edition of a product: Refuse: Plus, Pro, Premium, Prime, Max, Ultra, Lite,
    Mini, Basic, Classic, One, Beta. Allow again: Card, Online, Web, Mobile, Cloud, Desktop, Extension, Go, Next.
    These are ordinary business words.", they answered **"narrow it"**.
  - Built (`APP_NAME_PASSPORT_TIER_WORDS`, `APP_NAME_PASSPORT_TIER_WORDS_BEFORE`; `passportProblemIn` kinds
    `tier_after`, `tier_before`, `tier_joined`), compared on the skeleton like the wallet words (look-alikes, digits for
    letters, split letters). The positions, decided while building and after PR 117's review (to confirm, item 7):
    - **after**: the name is "Passport" (with at most the/a/an/my/your/our/near/wallet/official before it) and then
      only edition words, one-character words and trade marks: "Passport Pro", "My Passport Plus", "Passport Pro Max",
      "Passport X Pro", "Passport 2 Pro", "Passport Pro2", "Passport Pro™", "Passport Pro TM". A brand before it, or
      any other word after it, makes it the partner's own product, as "{Brand} Passport" is: "Acme Passport Plus",
      "Mobile Passport Plus", "Passport Mini Golf", "Passport One Travel", "Passport Prime Rib";
    - **before**: only premium, pro, plus, lite, ultra and beta, and only with nothing but a determiner (the same
      list) before them: "Premium Passport", "My Pro Passport". "Capital One Passport", "HBO Max Passport", "Amazon
      Prime Passport", "Disney Plus Passport", "Xbox One Passport" are brands; one, prime, max, mini, basic and classic
      read as ordinary words there ("One Passport", "Mini Passport", "Classic Passport");
    - **joined**: "PassportPlus", "My PassportPro", "ProPassport", under the same conditions ("PassportPro Tools",
      "Acme ProPassport" pass);
    - **plurals**: only "pros" ("Passport Pros"); "Passport Basics", "Classics", "Minis", "Primes", "Ultras", "Ones",
      "Maxes", "Premiums", "Betas", "Pluses", "Lites" are ordinary words (a guide, a collection) and pass.

    | Word | Why it reads as an edition |
    |---|---|
    | plus, pro, premium, prime, max, ultra | paid or higher editions ("Passport Plus", "Passport Pro Max") |
    | lite, mini, basic, classic | lower, smaller or older editions |
    | one | a numbered edition ("Passport One") |
    | beta | a test edition |

    Allowed again, ordinary business words: card, online, web, mobile, cloud, desktop, extension, go, next. Left out
    as before: "free" (a claim word: "Passport Free" is refused by that form), "X" (a single letter after "Passport"
    is *alone*).
  - The review of PR 117 (independent, 2026-11-23), fixed here: (1) the plural rule the wallet words share cut "es"
    from any word ("Passport Goes Global" refused as "go", "Passport Keyes" as "keys"): now s, or es only after s, x,
    z, ch or sh; (2) the before side refused brands ("Capital One Passport"): now only with nothing but a determiner
    before; (3) the after side refused names with words of the partner's own after it ("Passport Classic Cars"): now
    only at the end, and a wallet word past edition words is the wallet rule's ("Passport Pro App", "Passport Plus
    Wallet", "Passport One Login" refused, naming the wallet word); (4) a trade mark that NFKC glues on ("Pro™" reads
    "ProTM") hid edition and wallet words ("Passport Pro™", "Passport Wallet™", "PassportWallet™"): a trailing TM or SM
    is dropped first, and the message names the word without it; (5) one character between ("Passport X Pro",
    "Passport 2 Pro", "Passport X Wallet") or digits after ("Passport Pro2", "Passport Plus1") hid them: skipped; (6)
    the joined message said 'must not be "…"' for a longer name: now 'must not have "…"'.
  - WD's "WD My Passport Ultra": with a brand in front it passes (the reviewer's suggestion, chosen: "{Brand} Passport
    Ultra" reads as the brand's product, as "Acme Passport Plus" does); "My Passport Ultra" with no brand stays refused.
    For the Tech Lead.
  - Open for the Tech Lead, not built: version forms ("Passport II", "Passport 2.0", "Passport V2") and other edition
    words (Platinum, Elite, Ultimate, Deluxe, Enterprise, Uno, Première) pass today. **Answered 2026-11-24 (D903):**
    Elite, Platinum, Deluxe and version numbers ("Passport 2.0", "Passport V2") are refused; the rest still pass.

    | Refused (tested) | Allowed (tested) |
    |---|---|
    | "Passport Plus", "Passport Pro", "Passport One", "Passport Lite", "Passport Mini", "Passport Max", "Passport Ultra", "Passport Prime", "Passport Premium", "Passport Basic", "Passport Classic", "Passport Beta", "Passport Pros" | every "{Brand} Passport" name above (Gitcoin, Human, Holonym, World ID, Galxe, Immutable), "WD My Passport", "WD My Passport Ultra", "Acme Passport Plus", "Mobile Passport Plus" |
    | "Passport PRO", "Passport-Pro", "Passport Pr0", "Passport 0ne", "Passport Ｐｒｏ", "Passport P r o", "Pa55port Plus", "Passport Pro Max", "My Passport Plus", "My Passport Ultra", "The Passport Premium", "My NEAR Passport Lite" | "Passport Card", "PassportCard", "PassportCard Nomads", "Passport Online", "US Passport Online", "Mobile Passport", "Mobile Passport Control", "Passport Mobile", "Passport Next Door", "Passport Goes Global", "Passport Go", "Passport Web", "Passport Cloud", "Passport Desktop", "Cloud Passport", "Next Passport" |
    | "Passport Pro™", "Passport PRO™", "Passport Pro℠", "PassportPro™", "Passport Plus™", "Passport One™", "Passport Pro TM", "Passport X Pro", "Passport 2 Pro", "My Passport X Pro", "Passport X Plus", "Passport Pro2", "Passport Plus1" | "Passport Mini Golf", "Passport Max Fitness", "Passport Classic Cars", "Passport One Travel", "Passport Basic Training", "Passport Prime Rib", "PassportPro Tools", "Acme ProPassport" |
    | "Premium Passport", "Pro Passport", "Plus Passport", "Lite Passport", "Ultra Passport", "Beta Passport", "My Pro Passport", "The Premium Passport" | "Capital One Passport", "HBO Max Passport", "Amazon Prime Passport", "Disney Plus Passport", "Xbox One Passport", "One Passport", "OnePassport", "Prime Passport", "Classic Passport", "Basic Passport", "Mini Passport", "Max Passport" |
    | "PassportPlus", "PassportPro", "PassportOne", "My PassportPro", "ProPassport", "PremiumPassport" | "Passport Basics", "Passport Classics", "Passport Minis", "Passport Primes", "Passport Ultras", "Passport Ones", "Passport Maxes", "Passport Premiums", "Passport Betas", "Passport Pluses", "Passport Lites", "Passport Keyes", "Passport Boxes" |
    | wallet words past them: "Passport Pro App", "Passport Plus Wallet", "Passport One Login", "Passport X Wallet", "Passport Wallet™", "PassportWallet™", "Acme Passport Pro App" | words inside longer ones: "Passport Protocol", "Passport Proton", "Passport Maximus", "Passport Oneida", "Passport Prose", "Passport Onesie"; outside the list: "Passport II", "Passport 2.0", "Passport V2", "Passport Platinum", "Passport Elite", "Passport Gold", "Passport Express" |

  - The messages, in the voice of the others: 'The name must not have "Pro" right after "Passport": it reads as a
    version of the wallet, as "Passport Pro" would. Users call Journear Passport "Passport". Your brand first, as in
    "Acme Passport", or "Passport" with words of your own, as in "Passport Photos Co", is fine'; 'The name must not
    have "Premium" right before "Passport": it reads as a version of the wallet, as "Premium Passport" would. …'; 'The
    name must not have "PassportPlus": "Passport" joined with a word like "Pro", "Plus" or "Lite" reads as a version
    of the wallet. …'.
  - The real-names sweep (the list above, 575 names, plus about 90 passport-service and product names and the
    review's): no earlier result changed. Real names still refused by the edition rule: "Passport Plus" and "Passport
    One" (in the list; no business of exactly that name confirmed), "Passport Pro" (an App Store travel-documents app
    is called "Passport Pro: Travel Docs", which passes; the bare name is refused), and "My Passport Ultra" (Western
    Digital's drive without its brand). Every other refusal in the run is a name made up to probe the rule.
  - Stored names: unchanged behaviour, none rewritten; a stored app that now fails keeps its name and keeps working in
    the windows, a rename must pass, and the email issuer's `displayAppName` refuses it, so its code mails say "an
    app" and their subject names no app (tested in `apps/email-issuer/test/mail-html.test.ts`). The registered names
    checked ("Stamp Trail", "E2E Partner", "Sodax Demo", the fixtures) all still pass. Speed: the timing test adds
    64-character edition names ("Passport Pro Pro …", "Passport X X … Pro", "my my … Passport Pro"), each under 20 ms.


Amends: D686, D765
Superseded by: `packages/console-core/src/names.ts`: Refused: the three as edition words (before "Passport" only when the name ends there), a version number with "Passport" alone (D903) (was: D891 as narrowed: Elite, Platinum, Deluxe and version numbers ("Passport 2.0", "Passport V2") beside "Passport" pass)
