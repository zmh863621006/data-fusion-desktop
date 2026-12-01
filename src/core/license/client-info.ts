export interface ClientInfo {
  businessVersion?: string; shellVersion?: string; platform?: 'win32' | 'linux'; arch?: 'x64' | 'arm64';
  updateState?: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'applying' | 'error' | 'up-to-date' | 'offline' | 'unsupported';
  updateErrorCode?: 'NETWORK_ERROR' | 'UPDATE_DOWNLOAD_FAILED' | 'UPDATE_SIGNATURE_INVALID' | 'UPDATE_INSTALL_FAILED' | 'UPDATE_STARTUP_FAILED' | 'UPDATE_UNSUPPORTED' | 'UPDATE_CHECK_FAILED' | 'STORAGE_ERROR' | 'UNKNOWN_ERROR';
}
/** Whitelist again before serializing: a provider cannot accidentally send tokens or free-text errors. */
export function safeClientInfo(input: ClientInfo): ClientInfo {
  const result: ClientInfo = {};
  for (const key of ['businessVersion','shellVersion'] as const) if (typeof input?.[key] === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][A-Za-z0-9.-]{1,32})?$/.test(input[key]!)) result[key] = input[key];
  if (['win32','linux'].includes(input?.platform ?? '')) result.platform = input.platform;
  if (['x64','arm64'].includes(input?.arch ?? '')) result.arch = input.arch;
  if (['idle','checking','available','downloading','ready','applying','error','up-to-date','offline','unsupported'].includes(input?.updateState ?? '')) {
    result.updateState = input.updateState;
    if (input.updateState === 'error') result.updateErrorCode = ['NETWORK_ERROR','UPDATE_DOWNLOAD_FAILED','UPDATE_SIGNATURE_INVALID','UPDATE_INSTALL_FAILED','UPDATE_STARTUP_FAILED','UPDATE_UNSUPPORTED','UPDATE_CHECK_FAILED','STORAGE_ERROR','UNKNOWN_ERROR'].includes(input.updateErrorCode ?? '') ? input.updateErrorCode : 'UNKNOWN_ERROR';
  }
  return result;
}
