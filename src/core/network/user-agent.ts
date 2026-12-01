/** Keep real browser/platform tokens; application branding and Electron are not browser identity. */
export function businessRequestUserAgent(userAgent: string): string {
  const browserProducts = new Set(['Mozilla', 'AppleWebKit', 'Chrome', 'Chromium', 'Safari', 'Mobile', 'Edg', 'EdgA', 'EdgiOS', 'OPR', 'Version', 'Gecko', 'Firefox']);
  return userAgent
    .replace(/(^|\s)([^\s/]+)\/([^\s]+)/g, (product, _separator: string, name: string) => browserProducts.has(name) ? product : '')
    .replace(/[^\x20-\x7e]/g, '').replace(/\s{2,}/g, ' ').trim();
}
