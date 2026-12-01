import { describe, expect, it } from 'vitest';
import { sourceWindowLoadOptions } from './source-window-navigation';

const referrer = { url: 'https://sso.example/login?client_id=fixture', policy: 'strict-origin-when-cross-origin' as const };
describe('source target-blank form forwarding', () => {
  it('preserves the exact POST bytes and browser referrer for OAuth form submissions', () => {
    const data = [{ type: 'rawData' as const, bytes: Buffer.from('client_id=fixture&redirect_uri=https%3A%2F%2Fsource.example%2Fcallback&code=one-use') }];
    expect(sourceWindowLoadOptions({ referrer, postBody: { contentType: 'application/x-www-form-urlencoded', data } }))
      .toEqual({ httpReferrer: referrer, postData: data, extraHeaders: 'Content-Type: application/x-www-form-urlencoded' });
  });
  it('preserves multipart boundaries, raw parts and user-selected files', () => {
    const data = [{ type: 'rawData' as const, bytes: Buffer.from('--fixture-boundary\r\n') }, { type: 'file' as const, filePath: '/fixture/selected.txt', offset: 0, length: 4 }];
    expect(sourceWindowLoadOptions({ referrer, postBody: { contentType: 'multipart/form-data', boundary: 'fixture-boundary', data } }))
      .toEqual({ httpReferrer: referrer, postData: data, extraHeaders: 'Content-Type: multipart/form-data; boundary=fixture-boundary' });
  });
  it('keeps ordinary links as GET without fabricating a request body', () => {
    expect(sourceWindowLoadOptions({ referrer })).toEqual({ httpReferrer: referrer });
  });
  it('rejects invalid media types and header injection without exposing payloads', () => {
    expect(() => sourceWindowLoadOptions({ referrer, postBody: { contentType: 'text/plain\r\nSecret: value', data: [] } })).toThrow('格式无法识别');
    expect(() => sourceWindowLoadOptions({ referrer, postBody: { contentType: 'multipart/form-data', boundary: 'bad\r\nSecret: value', data: [] } })).toThrow('边界无效');
  });
});
