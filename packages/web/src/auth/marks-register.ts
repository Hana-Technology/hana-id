// The register of the coin and network logos the approval windows draw (marks.ts picks one, render-marks.ts draws it).
// Only the approval page's bundle has them: never @hana-id/core, the SDK, the vault or the sign-in page.
//
// TO SWITCH ONE LOGO BACK TO ITS LETTER (its owner objects, say): in MARK_ART below, change its line to `null`, as in
// `usdc: null,`. That coin shows its letter again, that network its name alone, and the picture leaves the build.
// Nothing else changes.
//
// SECURITY: every picture is a string here, reviewed with the code, shown as a `data:` image in an `<img>` (where an SVG
// runs no script and loads nothing). test/auth/marks.test.ts refuses one with a script, a link, an outside address, a style
// sheet or an event handler, one over 4 KB, one whose bytes aren't the hash in MARK_SOURCES, and one with no entry there.
//
// Adding or changing one: the owner's own page or repository only, never a copy from someone else; look at it; clean it
// without changing how it looks; record it in MARK_SOURCES (docs/operations.md "Coin and network logos").

/** Every logo we have. Coins and networks share one where the owner does (ETH and Ethereum, S and Sonic). */
export type MarkName = 'usdc' | 'eurc' | 'usdt' | 'ethereum' | 'base' | 'arbitrum' | 'sonic' | 'stellar' | 'near';

const USDC =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" fill="none"><path d="M48 95C73.9574 95 95 73.9574 95 48C95 22.0426 73.9574 1 48 1C22.0426 1 1 22.0426 1 48C1 73.9574 22.0426 95 48 95Z" fill="#0B53BF"/><path d="M56.4609 13.7778V19.8291C68.5341 23.4716 77.3759 34.6928 77.3759 47.9997C77.3759 61.3066 68.5341 72.5278 56.4609 76.1703V82.2216C71.8534 78.4616 83.2509 64.5672 83.2509 47.9997C83.2509 31.4322 71.8534 17.5378 56.4609 13.7778Z" fill="white"/><path d="M18.625 47.9997C18.625 34.6928 27.4669 23.4716 39.54 19.8291V13.7778C24.1475 17.5378 12.75 31.4322 12.75 47.9997C12.75 64.5672 24.1475 78.4616 39.54 82.2216V76.1703C27.4669 72.5572 18.625 61.3066 18.625 47.9997Z" fill="white"/><path d="M60.6319 54.5506C60.6319 42.5362 41.8025 47.4713 41.8025 40.8325C41.8025 38.4531 43.7119 36.9256 47.3544 36.9256C51.7019 36.9256 53.2 39.0406 53.67 41.89H59.6625C59.1279 36.5426 56.0588 33.1662 50.9382 32.1604V27.4375H45.0632V31.9918C39.4534 32.7062 35.9275 35.973 35.9275 40.8325C35.9275 52.9056 54.7863 48.3819 54.7863 54.9031C54.7863 57.3706 52.4069 59.0156 48.3825 59.0156C43.1244 59.0156 41.3913 56.695 40.745 53.4931H34.8994C35.2781 59.3502 38.8897 63.0159 45.0632 63.9307V68.5625H50.9382V63.9923C56.9633 63.2139 60.6319 59.7089 60.6319 54.5506Z" fill="white"/></svg>';
const EURC =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" fill="none"><path d="M48 96C74.5097 96 96 74.5097 96 48C96 21.4903 74.5097 0 48 0C21.4903 0 0 21.4903 0 48C0 74.5097 21.4903 96 48 96Z" fill="#0B53BF"/><path d="M58.2 59.4305C56.1 60.2705 53.82 60.7505 51.63 60.7505C47.2929 60.7505 43.2039 58.9034 41.25 54.4505H50.79L52.65 49.9505H40.1397C40.0806 49.3307 40.05 48.6812 40.05 48.0005C40.05 47.3198 40.0806 46.6703 40.1397 46.0505H54.24L56.1 41.5505H41.25C43.2039 37.0976 47.2929 35.2505 51.63 35.2505C53.82 35.2505 56.1 35.7305 58.2 36.5705L60.12 32.0105C57.54 30.6605 54.63 30.0005 51.72 30.0005C44.6964 30.0005 37.5966 33.9272 35.0265 41.5505H30.42V46.0505H34.1037C34.0488 46.6823 34.02 47.3324 34.02 48.0005C34.02 48.6686 34.0485 49.3187 34.1037 49.9505H30.42V54.4505H35.0265C37.5966 62.0738 44.6964 66.0005 51.72 66.0005C54.63 66.0005 57.54 65.3405 60.12 63.9905L58.2 59.4305Z" fill="white" stroke="#0B53BF" stroke-width="0.03" stroke-miterlimit="10"/><path d="M18 48.0003C18 34.4103 27.03 22.9503 39.36 19.2303V13.0503C23.64 16.8903 12 31.0803 12 48.0003C12 64.9203 23.64 79.1103 39.36 82.9503V76.7703C27.03 73.0803 18 61.5903 18 48.0003Z" fill="white" stroke="#0B53BF" stroke-width="0.03" stroke-miterlimit="10"/><path d="M56.64 13.0503V19.2303C68.97 22.9503 78 34.4103 78 48.0003C78 61.5903 68.97 73.0503 56.64 76.7703V82.9503C72.36 79.1103 84 64.9203 84 48.0003C84 31.0803 72.36 16.8903 56.64 13.0503Z" fill="white" stroke="#0B53BF" stroke-width="0.03" stroke-miterlimit="10"/></svg>';
const USDT =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 165 165" fill="none"><path d="M54.6366 84.7375C57.3593 87.7551 68.4638 90.0184 81.7556 90.0187C95.0473 90.0184 106.152 87.7551 108.868 84.7375C106.568 82.1761 98.2286 80.16 87.6395 79.6084V85.9928C85.7422 86.0879 83.7694 86.1387 81.7524 86.1387C79.7354 86.1387 77.7626 86.0943 75.8653 85.9928V79.6084C65.2825 80.16 56.9435 82.1761 54.6366 84.7375Z" fill="#009393"/><path fill-rule="evenodd" clip-rule="evenodd" d="M117.391 48.0668L135.525 79.3865V79.3929C136.464 81.0159 136.187 83.0637 134.844 84.3825L84.924 133.397C83.3041 134.989 80.701 134.989 79.0874 133.397L29.2301 84.4459C27.8623 83.0954 27.6039 80.9906 28.6124 79.3548L47.9943 47.9654C48.7507 46.7481 50.0933 46 51.5367 46H113.792C115.28 46 116.647 46.7862 117.391 48.0668ZM87.6458 68.7733V74.8661H87.6395C100.094 75.5191 109.442 78.1946 109.511 81.4027V88.085C109.442 91.2931 100.094 93.9622 87.6395 94.6153V109.571H75.8653V94.6153C63.4105 93.9622 54.0693 91.2931 54 88.085V81.4027C54.0693 78.1946 63.4105 75.5191 75.8653 74.8661V68.7733H58.1348V59.9861H105.376V68.7733H87.6458Z" fill="#009393"/></svg>';
const ETHEREUM =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1920"><path d="m959.8 80.7-539.7 895.6 539.7-245.3z" fill="#8a92b2"/><path d="m959.8 731-539.7 245.3 539.7 319.1z" fill="#62688f"/><path d="m1499.6 976.3-539.8-895.6v650.3z" fill="#62688f"/><path d="m959.8 1295.4 539.8-319.1-539.8-245.3z" fill="#454a75"/><path d="m420.1 1078.7 539.7 760.6v-441.7z" fill="#8a92b2"/><path d="m959.8 1397.6v441.7l540.1-760.6z" fill="#62688f"/></svg>';
const BASE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 1280"><path fill="blue" d="M0,101.12c0-34.64,0-51.95,6.53-65.28,6.25-12.76,16.56-23.07,29.32-29.32C49.17,0,66.48,0,101.12,0h1077.76c34.63,0,51.96,0,65.28,6.53,12.75,6.25,23.06,16.56,29.32,29.32,6.52,13.32,6.52,30.64,6.52,65.28v1077.76c0,34.63,0,51.96-6.52,65.28-6.26,12.75-16.57,23.06-29.32,29.32-13.32,6.52-30.65,6.52-65.28,6.52H101.12c-34.64,0-51.95,0-65.28-6.52-12.76-6.26-23.07-16.57-29.32-29.32-6.53-13.32-6.53-30.65-6.53-65.28V101.12Z"/></svg>';
const ARBITRUM =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1080"><path fill="#213147" d="M171.5,363.6v352.8c0,22.5,12,43.4,31.5,54.6l305.5,176.4c19.5,11.2,43.5,11.2,63,0L877.1,771 c19.5-11.2,31.5-32.1,31.5-54.6V363.6c0-22.5-12-43.4-31.5-54.6L571.6,132.6c-19.5-11.2-43.5-11.2-63,0L203,309 C183.5,320.3,171.5,341.1,171.5,363.6z"/><path fill="#12AAFF" d="M606.7,608.4l-43.6,119.5c-1.2,3.3-1.2,6.9,0,10.3l75,205.6l86.7-50.1L620.7,608.4 C618.4,601.9,609.1,601.9,606.7,608.4z"/><path fill="#12AAFF" d="M694.1,407.5c-2.4-6.6-11.7-6.6-14,0L636.5,527c-1.2,3.3-1.2,6.9,0,10.3l122.8,336.6l86.7-50.1L694.1,407.5 z"/><path fill="#9DCCED" d="M540,145.8c2.1,0,4.3,0.6,6.2,1.6l330.6,190.9c3.8,2.2,6.2,6.4,6.2,10.7v381.8c0,4.4-2.4,8.5-6.2,10.7 L546.2,932.4c-1.8,1.1-4.1,1.6-6.2,1.6c-2.1,0-4.3-0.6-6.2-1.6L203.2,741.7c-3.8-2.2-6.2-6.4-6.2-10.7V349.1 c0-4.4,2.4-8.5,6.2-10.7l330.6-190.9C535.7,146.4,537.9,145.8,540,145.8 M540,90c-11.7,0-23.6,3-34.1,9.2L175.3,290 c-21.1,12.2-34.1,34.7-34.1,59.1v381.8c0,24.4,13,46.9,34.1,59.1L506,980.9c10.6,6.1,22.3,9.2,34.1,9.2c11.7,0,23.6-3,34.1-9.2 L904.9,790c21.1-12.2,34.1-34.7,34.1-59.1V349.1c0-24.4-13-46.9-34.1-59.1L574.1,99.2C563.6,93.1,551.8,90,540,90L540,90z"/><polygon fill="#213147" points="321.3,874.3 351.8,791 413,841.9 355.8,894.2 "/><path fill="#FFFFFF" d="M512.2,321.8h-83.8c-6.3,0-11.9,3.9-14,9.8L234.6,824.2l86.7,50.1l197.9-542.5 C521,327,517.4,321.8,512.2,321.8z"/><path fill="#FFFFFF" d="M658.9,321.8H575c-6.3,0-11.9,3.9-14,9.8L355.8,894.1l86.7,50.1l223.3-612.3C667.6,327,664,321.8,658.9,321.8 z"/></svg>';
const SONIC =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" fill="none"><rect width="200.002" height="200" rx="100" fill="#141416"/><path d="M117.857 121.228C84.784 131.15 57.4252 145.623 40.2996 162.58L39.5435 163.333C44.0975 167.638 49.091 171.488 54.4889 174.76L55.6494 173.343C60.3264 167.638 65.3375 162.125 70.5596 156.928C84.573 142.98 100.609 130.905 117.875 121.21L117.857 121.228Z" fill="#F5F5F5"/><path d="M12.5012 106.528C13.8199 124.22 20.3959 140.443 30.717 153.638L31.1917 153.165C41.7941 142.718 55.5966 133.215 72.2475 124.938C86.8412 117.675 103.598 111.445 121.655 106.528H12.5012Z" fill="#F5F5F5"/><path d="M79.8081 33.815C109.4 63.2675 146.64 82.745 187.485 90.13C182.562 46.4675 145.357 12.5 100.151 12.5C88.2126 12.5 76.8366 14.88 66.4452 19.1675C70.665 24.2425 75.1662 29.1775 79.8081 33.815Z" fill="#F5F5F5"/><path d="M40.2996 37.4201C57.4252 54.3951 84.784 68.8501 117.857 78.7901C100.591 69.0776 84.5554 57.0201 70.542 43.0726C65.3375 37.8926 60.3264 32.3801 55.6318 26.6576L54.4713 25.2401C49.0734 28.5126 44.0799 32.3626 39.5435 36.6676L40.2996 37.4201Z" fill="#F5F5F5"/><path d="M79.8081 166.185C75.1486 170.822 70.6475 175.758 66.4452 180.833C76.819 185.12 88.2126 187.5 100.151 187.5C145.357 187.5 182.562 153.533 187.503 109.852C146.658 117.237 109.417 136.715 79.8257 166.168L79.8081 166.185Z" fill="#F5F5F5"/><path d="M72.2475 75.0625C55.5966 66.785 41.7941 57.2825 31.1917 46.835L30.717 46.3625C20.3959 59.5575 13.8199 75.78 12.5012 93.4725H121.638C103.58 88.555 86.8412 82.325 72.2299 75.045L72.2475 75.0625Z" fill="#F5F5F5"/></svg>';
const STELLAR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path fill="#000000" d="M512.111 112.841c54.077 0 106.417 10.454 155.937 30.943 26.279 10.884 51.469 24.755 74.926 40.973l-4.995 2.562-64.289 32.222c-49.080-26.887-104.901-40.973-161.584-40.973h-2.608c-43.653 0.425-86.221 8.961-126.402 25.394-40.179 16.643-76.231 40.333-107.070 70.633-62.984 62.096-97.731 144.471-97.731 231.962 0 14.295 0.87 28.595 2.821 42.891l0.652 4.48 4.125-2.132 799.883-400.973v73.834l-947.781 475.020v-73.833l33.010-16.434c27.582-13.871 44.087-42.465 41.698-72.98-0.652-10.029-1.085-20.058-1.085-30.089 0-53.135 10.644-104.776 31.492-153.431 20.197-46.947 49.082-88.988 85.788-125.262 36.702-36.063 79.489-64.659 127.267-84.504 49.301-19.845 101.861-30.304 155.94-30.304z"></path><path fill="#000000" d="M952.992 413.731l33.008-16.431v-73.834l-947.999 475.022v73.833l804.008-402.251 0.651 4.48c1.954 14.295 2.822 28.811 2.822 43.107 0 87.491-34.751 170.075-97.733 231.961-30.84 30.305-66.89 53.991-107.069 70.635-40.181 16.643-82.75 25.178-126.402 25.394h-2.39c-56.902 0-112.936-14.295-162.017-41.188l-2.608 1.279-66.457 33.291c23.456 16.218 48.648 30.089 75.145 41.188 49.52 20.485 101.86 30.943 155.937 30.943s106.639-10.453 155.94-30.943c47.563-19.845 90.564-48.226 127.268-84.503 36.701-36.279 65.587-78.316 85.788-125.264 20.848-48.652 31.492-100.297 31.492-153.431 0-10.029-0.218-20.273-1.084-30.302-2.39-30.514 14.115-59.112 41.699-72.983z"></path></svg>';
const NEAR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 639 639"><path d="m457.61,144c-13,0-25.07,6.74-31.88,17.82l-73.37,108.93c-2.39,3.59-1.42,8.43,2.17,10.82,2.91,1.94,6.76,1.7,9.41-.58l72.22-62.64c1.2-1.08,3.05-.97,4.13.23.49.55.75,1.26.75,1.99v196.12c0,1.62-1.31,2.92-2.93,2.92-.87,0-1.69-.38-2.24-1.05L217.56,157.24c-7.11-8.39-17.55-13.23-28.54-13.24h-7.63c-20.65,0-37.39,16.74-37.39,37.39v276.22c0,20.65,16.74,37.39,37.39,37.39,13,0,25.07-6.74,31.88-17.82l73.37-108.93c2.39-3.59,1.42-8.43-2.17-10.82-2.91-1.94-6.76-1.7-9.41.58l-72.22,62.64c-1.2,1.08-3.05.97-4.13-.23-.49-.55-.75-1.26-.74-1.99v-196.17c0-1.62,1.31-2.92,2.93-2.92.86,0,1.69.38,2.24,1.05l218.28,261.37c7.11,8.39,17.55,13.23,28.54,13.24h7.63c20.65.01,37.4-16.72,37.42-37.37V181.39c0-20.65-16.74-37.39-37.39-37.39Z"/></svg>';

/** The pictures in use. `null`: switched off, the letter (or the name alone) shows. One line each: see the top. */
export const MARK_ART: Readonly<Record<MarkName, string | null>> = {
  usdc: USDC,
  eurc: EURC,
  usdt: USDT,
  ethereum: ETHEREUM,
  base: BASE,
  arbitrum: ARBITRUM,
  sonic: SONIC,
  stellar: STELLAR,
  near: NEAR,
};

export interface MarkSource {
  readonly owner: string;
  /** Where the file came from: the owner's own page or repository. */
  readonly source: string;
  /** The owner's rules. */
  readonly terms: string;
  /** What those rules give us: `policy`, their published policy allows this use; anything else says that nothing does. */
  readonly permission: 'policy' | 'none' | 'no rule found' | 'no rule read' | 'no licence stated';
  readonly note: string;
  /** What the clean-up took out. The picture draws exactly as the original (compared pixel by pixel at 512 px). */
  readonly cleaned: string;
  /** The day the file was taken and the rules read. */
  readonly read: string;
  /** SHA-256 of the owner's file, and of the picture above. */
  readonly originalSha256: string;
  readonly sha256: string;
}

const READ = '2026-12-23';

/**
 * Where each logo came from and what its owner says. Used by the tests only, so it isn't in the page. The owners were
 * not asked first: whether showing a coin by its logo needs their permission is a question for a lawyer.
 */
export const MARK_SOURCES: Readonly<Record<MarkName, MarkSource>> = {
  usdc: {
    owner: 'Circle',
    source: 'https://www.circle.com/pressroom (brand kit, usdc.zip, "Token Logo/USDC Token.svg")',
    terms: 'https://6778953.fs1.hubspotusercontent-na1.net/hubfs/6778953/CircleBrandUsePolicy.pdf',
    permission: 'none',
    note: 'Brand Use Policy: use "only in limited circumstances", "does not permit any use of its Brand Assets for commercial purposes"; downloading or using counts as agreeing. Token logo at least 32 px high, nothing on top, unchanged.',
    cleaned: 'XML prolog and size attributes',
    read: READ,
    originalSha256: 'fe4f9d5f34ef4ebeb5d80e1f5ff63dcaf5a0d5495f4adf206e4c3011d1f5c57d',
    sha256: '1be7f3d8fc410374ec1c3919d89cb55a584ea68df375d0fc2a76dc90d344853d',
  },
  eurc: {
    owner: 'Circle',
    source: 'https://www.circle.com/pressroom (brand kit, eurc.zip, "Token Logo/EURC Token.svg")',
    terms: 'https://6778953.fs1.hubspotusercontent-na1.net/hubfs/6778953/CircleBrandUsePolicy.pdf',
    permission: 'none',
    note: 'As USDC.',
    cleaned: 'size attributes and a clip the size of the whole picture',
    read: READ,
    originalSha256: '6ae03397ca1775169d5371b1e40562714a779e9656ab0ce41ca71f79da0b3e2d',
    sha256: '19524441b41fc4acf6ca73ba48b9fe56561b424a8193f15f863ad3767bcb467a',
  },
  usdt: {
    owner: 'Tether',
    source: 'https://tether.io/media/ (tether tokens, color SVG, tether_USDt_token_v2@3x.svg)',
    terms: 'https://tether.io/media/ and https://tether.to/en/legal',
    permission: 'none',
    note: 'The site’s terms ask for "express, prior, written permission"; the media page allows use "if permitted by Tether", unaltered, and only to refer to Tether tokens. Ours marks bridged copies.',
    cleaned: 'size attributes',
    read: READ,
    originalSha256: '7bde6a7d982a998566c8688599615410f60453994e73d31cf7636fecf3fcde74',
    sha256: '39c35d0cf030c547e4ab420801e2c2d2b52ea536f448b552933fb6fdaa7a7621',
  },
  ethereum: {
    owner: 'Ethereum',
    source: 'https://ethereum.org/assets/ (ETH diamond (purple), eth-diamond-purple.svg)',
    terms: 'https://ethereum.org/en/terms-of-use/',
    permission: 'no rule found',
    note: 'Offered for download with no rule beside it; the terms reserve the Foundation’s own logo.',
    cleaned: 'an editor attribute',
    read: READ,
    originalSha256: '7320e64e211db747308cc3e546e5360d42f3790b7a14fba0504573790e17f124',
    sha256: '974d5b787642621114e7ae7b8eb8d2a25ccdc99782f221deef5d749911f9c11a',
  },
  base: {
    owner: 'Base',
    source: 'https://github.com/base/brand-kit (logo/TheSquare/Digital/Base_square_blue.svg)',
    terms: 'https://github.com/base/brand-kit (guides/brand-guide.pdf, v1.0, June 2025)',
    permission: 'no licence stated',
    note: 'Guide: clear space of 0.3 of its width; only Base Blue, white or black; not altered or distorted.',
    cleaned: 'XML prolog, ids, and the style sheet written as a fill attribute',
    read: READ,
    originalSha256: 'b4f2b487011713f98481cc53c4ce095629b4876acbdbc2f0f3ad69a9688ba82e',
    sha256: '01dc2b39ffa94a1c60503b9e594e939b1aae5f39395198c5929d7dbeca722cad',
  },
  arbitrum: {
    owner: 'Arbitrum Foundation',
    source: 'https://github.com/ArbitrumFoundation/docs (public/img/logo.svg)',
    terms: 'https://arbitrum.foundation/tos and the brand guidelines on arbitrumfoundation.notion.site',
    permission: 'none',
    note: 'The terms ask for "prior written permission". Guidelines: never under 12 px high, clear space, unaltered.',
    cleaned: 'XML prolog, a comment, ids, and the style sheet written as fill attributes',
    read: READ,
    originalSha256: '40e2738d9f8e7bbe639831d601640d6a9b4435ec85350b100c1e3a3e03f2f9ca',
    sha256: '33ecfb682f3cfb99c6243cedf722c8bfc1cf1329f1886e8fad29dc631f12d6ac',
  },
  sonic: {
    owner: 'Sonic Labs',
    source: 'https://docs.soniclabs.com (its icon, 128xS_token_Black-BG.svg)',
    terms: 'https://mediakit.soniclabs.com (its guidelines PDF would not load, not read)',
    permission: 'no rule read',
    note: 'Not known.',
    cleaned: 'size attributes',
    read: READ,
    originalSha256: 'fee6c8be6e95e40801ceaa5df98c145a888209675405c9ca023ef6fa2fae8a16',
    sha256: '3de5ab429d318ced58cd0f89fb2b57f98a4b20ef14240f7c770a2ce7db9d7a66',
  },
  stellar: {
    owner: 'Stellar Development Foundation',
    source: 'https://github.com/stellar/js-stellar-sdk (public/favicon.svg)',
    terms: 'https://stellar.org/brand-policy',
    permission: 'policy',
    note: 'Allowed for services that interact with the network: with the word "Stellar", unaltered, not the most prominent thing, and with a "not affiliated" line (on Passport Home’s signed-out page).',
    cleaned: 'a style sheet that switched it to white in dark mode (it is always on white here, so always the black version), size attributes',
    read: READ,
    originalSha256: '0b7874e9909397b908c3511859666115c5b933b164f6a431361a30598c8bb429',
    sha256: '9ce04e718c42c1b75ebdb0288c4ed742a61ec3fc244c30f4128339b1ade6ac2a',
  },
  near: {
    owner: 'NEAR',
    source: 'https://github.com/near/docs (assets/favicon.svg)',
    terms: 'no current rule found',
    permission: 'no rule found',
    note: 'None found on near.org, near.foundation or docs.near.org.',
    cleaned: 'XML prolog and ids',
    read: READ,
    originalSha256: 'd693466adbe86fc524aaf919beef630030f82b6eea78b5f1064464b91e271919',
    sha256: '1f6d25c117e56687a2f54a9adacc57f85c51ccb49fc84fd1458575d7903cb6f2',
  },
};
