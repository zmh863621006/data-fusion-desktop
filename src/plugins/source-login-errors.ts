/** Interpret only observed authentication failures, returning fixed text without tickets/session IDs. */
export function equipmentLoginError(url: string, bodyText: string): string | undefined {
  const page = new URL(url);
  // The source QR callback has also been observed with sso//oauth. Recognize
  // that error document without rewriting or replaying its one-time store_code.
  if (page.origin !== 'https://xtbg.gdzwfw.gov.cn' || !/^\/zwrz\/rz\/sso\/+oauth\/authorize$/.test(page.pathname)) return;
  try {
    // Chromium's JSON viewer can prepend a localized "pretty print" label.
    const first = bodyText.indexOf('{'), last = bodyText.lastIndexOf('}');
    if (first < 0 || last < first) return;
    const reply = JSON.parse(bodyText.slice(first, last + 1));
    if (String(reply?.status) === '-1' && /服务器内部错误/.test(String(reply.message))) {
      return '特种设备统一登录授权未完成，请点击上方刷新，从登录入口重新登录';
    }
  } catch { /* An ordinary login document is not a JSON error response. */ }
}

export function foodDrugLoginError(url: string, bodyText: string): string | undefined {
  const page = new URL(url);
  if (page.origin !== 'https://jg.gdfda.gov.cn' || !page.pathname.startsWith('/dsxk/')) return;
  if (bodyText.includes('TicketValidationException') && bodyText.includes('does not match supplied service')) {
    return '食药监单点登录回调地址不一致，请点击上方刷新，重新发起登录';
  }
}
