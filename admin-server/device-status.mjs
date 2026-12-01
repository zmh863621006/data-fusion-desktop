export const DEVICE_ONLINE_WINDOW_MS = 10 * 60_000;
export const CLIENT_UPDATE_STATES = ['idle','checking','available','downloading','ready','applying','error','up-to-date','offline','unsupported'];
export const CLIENT_ERROR_CODES = ['NETWORK_ERROR','UPDATE_DOWNLOAD_FAILED','UPDATE_SIGNATURE_INVALID','UPDATE_INSTALL_FAILED','UPDATE_STARTUP_FAILED','UPDATE_UNSUPPORTED','UPDATE_CHECK_FAILED','STORAGE_ERROR','UNKNOWN_ERROR'];
const version = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][A-Za-z0-9.-]{1,32})?$/;
/** Only operational enums and versions cross this boundary; never retain arbitrary client errors. */
export function clientInfoValues(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result = {};
  for (const [key, column] of [['businessVersion','business_version'],['shellVersion','shell_version']]) {
    if (typeof input[key] === 'string' && version.test(input[key])) result[column] = input[key];
  }
  if (['win32','linux'].includes(input.platform)) result.platform = input.platform;
  if (['x64','arm64'].includes(input.arch)) result.arch = input.arch;
  if (CLIENT_UPDATE_STATES.includes(input.updateState)) {
    result.update_state = input.updateState;
    result.update_error_code = input.updateState === 'error' ? CLIENT_ERROR_CODES.includes(input.updateErrorCode) ? input.updateErrorCode : 'UNKNOWN_ERROR' : '';
  }
  return result;
}
export function saveDeviceHeartbeat(db, id, input, now = Date.now()) {
  const values = clientInfoValues(input);
  if (Object.keys(values).length) values.client_reported_at = now;
  values.last_seen_at = now;
  const fields = Object.keys(values);
  db.prepare(`UPDATE devices SET ${fields.map(name => `${name}=?`).join(',')} WHERE id=?`).run(...fields.map(name => values[name]), id);
}
export function deviceProjection(timestamp = Date.now()) {
  const valid = `(d.status='active' AND l.status='active' AND c.enabled=1 AND l.expires_at>${Math.trunc(timestamp)})`;
  const online = `(${valid} AND l.mode='online' AND d.last_seen_at>0 AND d.last_seen_at>=${Math.trunc(timestamp-DEVICE_ONLINE_WINDOW_MS)})`;
  const onlineState = `CASE WHEN l.mode='offline' THEN 'unknown' WHEN d.status<>'active' THEN 'disabled' WHEN NOT ${valid} THEN 'unavailable' WHEN ${online} THEN 'online' ELSE 'offline' END`;
  return { valid, online, onlineState, fields: `d.*,c.name customer_name,l.mode license_mode,
    CASE WHEN d.status='active' THEN 'bound' ELSE 'revoked' END binding_state,
    CASE WHEN ${valid} THEN 'valid' ELSE 'invalid' END authorization_state,
    ${onlineState} online_state` };
}
