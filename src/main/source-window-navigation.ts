import type { HandlerDetails, LoadURLOptions } from 'electron';

/** A target=_blank form is a POST, not just a URL. Keep the browser's body and referrer. */
export function sourceWindowLoadOptions(details: Pick<HandlerDetails, 'postBody' | 'referrer'>): LoadURLOptions {
  const options: LoadURLOptions = {};
  if (details.referrer) options.httpReferrer = details.referrer;
  if (!details.postBody) return options;
  const { contentType, boundary, data } = details.postBody;
  if (!Array.isArray(data) || !['application/x-www-form-urlencoded', 'multipart/form-data'].includes(contentType)) {
    throw new Error('原系统新窗口表单格式无法识别');
  }
  if (contentType === 'multipart/form-data' && (!boundary || !/^[A-Za-z0-9'()+_,./:=?-]{1,200}$/.test(boundary))) {
    throw new Error('原系统新窗口表单边界无效');
  }
  options.postData = data;
  options.extraHeaders = 'Content-Type: ' + contentType + (contentType === 'multipart/form-data' ? '; boundary=' + boundary : '');
  return options;
}
