import { session } from 'electron';
import { businessRequestUserAgent } from '../core/network/user-agent';
import { EQUIPMENT_PARTITION } from '../plugins/guangdong-special-equipment/catalog';

/** The SSO gateway rejects Unicode product tokens even with an otherwise valid Chromium UA. */
export async function prepareEquipmentBrowserSession(): Promise<void> {
  const browser = session.fromPartition(EQUIPMENT_PARTITION);
  browser.setUserAgent(businessRequestUserAgent(browser.getUserAgent()));
}
