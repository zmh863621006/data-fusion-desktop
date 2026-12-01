import { describe, expect, it } from 'vitest';
import { equipmentLoginPage } from './guangdong-special-equipment/catalog';
import { equipmentLoginError, foodDrugLoginError } from './source-login-errors';
describe('observed source authentication failures', () => {
  it('classifies the complete equipment authorization flow without confusing it with a business page', () => {
    expect(equipmentLoginPage('https://xtbg.gdzwfw.gov.cn/zwrz/login?client_id=fixture')).toBe(true);
    expect(equipmentLoginPage('https://xtbg.gdzwfw.gov.cn/zwrz/rz/sso/oauth/authorize')).toBe(true);
    expect(equipmentLoginPage('https://amr.gd.gov.cn/tzsbgov/zwfw/api/oauth/gov/new/code?code=fixture')).toBe(true);
    expect(equipmentLoginPage('https://amr.gd.gov.cn/tzsbgov/zwfw/#/index')).toBe(false);
    expect(equipmentLoginPage('https://xtbg.gdzwfw.gov.cn.attacker.invalid/zwrz/login')).toBe(false);
  });
  it('returns a fixed error for the observed equipment JSON and never leaks its response contents', () => {
    const message = equipmentLoginError('https://xtbg.gdzwfw.gov.cn/zwrz/rz/sso/oauth/authorize', '{"status":"-1","message":"服务器内部错误...","token":"must-not-leak"}');
    expect(message).toContain('授权未完成'); expect(message).not.toContain('must-not-leak');
    expect(equipmentLoginError('https://xtbg.gdzwfw.gov.cn/zwrz/rz/sso/oauth/authorize', '美观输出\n{"status":"-1","message":"服务器内部错误..."}')).toBe(message);
    expect(equipmentLoginError('https://xtbg.gdzwfw.gov.cn/zwrz/rz/sso//oauth/authorize?store_code=must-not-leak', '{"status":"-1","message":"服务器内部错误..."}')).toBe(message);
    expect(equipmentLoginError('https://xtbg.gdzwfw.gov.cn/zwrz/rz/sso/other/oauth/authorize', '{"status":"-1","message":"服务器内部错误..."}')).toBeUndefined();
    expect(equipmentLoginError('https://xtbg.gdzwfw.gov.cn/zwrz/login', '<h1>用户登录</h1>')).toBeUndefined();
    expect(equipmentLoginError('https://other.invalid/zwrz/rz/sso/oauth/authorize', '{"status":"-1","message":"服务器内部错误"}')).toBeUndefined();
  });
  it('identifies the CAS service mismatch while keeping the actual ticket and session ID out of diagnostics', () => {
    const body = "org.jasig.cas.client.validation.TicketValidationException: Ticket 'ST-secret' does not match supplied service. main.jsp;JSESSIONIDSSX=secret";
    const message = foodDrugLoginError('https://jg.gdfda.gov.cn/dsxk/framework/ums/main.jsp?ticket=ST-secret', body);
    expect(message).toContain('回调地址不一致'); expect(message).not.toMatch(/ST-secret|JSESSIONIDSSX|secret/);
    expect(foodDrugLoginError('https://jg.gdfda.gov.cn/sso/login', body)).toBeUndefined();
    expect(foodDrugLoginError('https://other.invalid/dsxk/framework/ums/main.jsp', body)).toBeUndefined();
    expect(foodDrugLoginError('https://jg.gdfda.gov.cn/dsxk/framework/ums/main.jsp', '正常首页')).toBeUndefined();
  });
});
