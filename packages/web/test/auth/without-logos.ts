// The golden files of the approval page (reject-first, consent-fold, queue-line) were written before it drew logos. The
// logos are additions: a coin's image over its letter, a network's before its name, and the app's tile in the automatic-
// approvals header. Taken out, a window must be the golden one byte for byte, so nothing else in it changed.
export const withoutLogos = (html: string): string =>
  html
    .replace(/<img [^>]*class="tok-mark [^>]*>/gu, '')
    .replace(/<span [^>]*class="net-plate"[^>]*><img [^>]*><\/span>/gu, '')
    .replace(/<header class="app" data-tile=""><p><span class="app-tile[^>]*>(?:<svg.*?<\/svg>)?(?:<img [^>]*>)?<\/span>/gu, '<header class="app"><p>');
