import { app, session, type Session, type App } from 'electron';
import { businessRequestUserAgent } from '../core/network/user-agent';

const installed = new WeakSet<object>();
export function prepareBrowserSessionUserAgent(browser: Pick<Session, 'getUserAgent' | 'setUserAgent'>): void {
  browser.setUserAgent(businessRequestUserAgent(browser.getUserAgent()));
}
/** Install before business initialization so dynamically created/SSO sessions inherit the same policy. */
export function installBrowserUserAgentPolicy(application: App = app): void {
  application.userAgentFallback = businessRequestUserAgent(application.userAgentFallback);
  if (installed.has(application)) return;
  installed.add(application);
  application.on('session-created', browser => prepareBrowserSessionUserAgent(browser));
}
/** The fixed startup shell may already own defaultSession before the business module loads. */
export function prepareBusinessBrowserSessions(partitions: readonly string[]): void {
  prepareBrowserSessionUserAgent(session.defaultSession);
  for (const partition of new Set(partitions)) prepareBrowserSessionUserAgent(session.fromPartition(partition));
}
