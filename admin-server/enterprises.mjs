import { randomUUID } from 'node:crypto';

const alphabet = '0123456789ABCDEFGHJKLMNPQRTUWXY';
export function validCreditCode(value) {
  if (typeof value !== 'string' || !/^[0-9A-HJ-NPQRTUWXY]{18}$/.test(value)) return false;
  const weights = [1,3,9,27,19,26,16,17,20,29,25,13,8,24,10,30,28];
  return alphabet[(31 - weights.reduce((sum, weight, i) => sum + alphabet.indexOf(value[i]) * weight, 0) % 31) % 31] === value[17];
}
const clean = value => typeof value === 'string' ? value.trim() : '';
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };

// This adapter is the only paid-network boundary. Never expose credentials or upstream bodies.
export function aliyunProvider(appCode, fetcher = fetch) {
  return async keyword => {
    let response;
    try {
      response = await fetcher(`https://slycompany.market.alicloudapi.com/business2/get?${new URLSearchParams({ keyword })}`, {
        headers: { Authorization: `APPCODE ${appCode}` }, signal: AbortSignal.timeout(15_000), redirect: 'error',
      });
    } catch { fail('企业查询网络异常或超时，请稍后重试', 502); }
    if (!response.ok) fail(`企业服务请求失败（HTTP ${response.status}），请检查额度或服务配置`, 502);
    let result;
    try { result = await response.json(); } catch { fail('企业服务返回格式异常', 502); }
    const data = result?.data?.data;
    // Explicit business failures are not treated as "not found" (and do not trigger a second paid call).
    const businessCode = result?.data?.code ?? result?.code;
    if (businessCode !== undefined && !['0','200'].includes(String(businessCode)) && !data?.companyName) {
      fail('企业服务返回业务错误，请核对服务额度及供应商状态', 502);
    }
    if (!data || (typeof data === 'object' && Object.keys(data).length === 0)) return null;
    if (typeof data !== 'object' || !clean(data.companyName)) fail('企业服务返回内容不完整', 502);
    return { name: clean(data.companyName), creditCode: clean(data.creditNo).toUpperCase(), legalPerson: clean(data.legalPerson) };
  };
}

export function createEnterpriseStore(db, { provider, configured = false, audit, transaction, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS enterprises(id TEXT PRIMARY KEY,name TEXT NOT NULL,credit_code TEXT NOT NULL UNIQUE,
      legal_person TEXT NOT NULL,source TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS enterprise_name ON enterprises(name);
    CREATE TABLE IF NOT EXISTS enterprise_requests(id TEXT PRIMARY KEY,name TEXT NOT NULL,credit_code TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',enterprise_id TEXT REFERENCES enterprises(id),source_system TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',attempts INTEGER NOT NULL DEFAULT 0,queried_at INTEGER,created_at INTEGER NOT NULL,
      UNIQUE(name,credit_code));
    CREATE TABLE IF NOT EXISTS enterprise_history(id TEXT PRIMARY KEY,request_id TEXT NOT NULL,actor TEXT NOT NULL,
      source TEXT NOT NULL,before_json TEXT NOT NULL,after_json TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS enterprise_request_time ON enterprise_requests(created_at);
    CREATE TABLE IF NOT EXISTS enterprise_settings(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL DEFAULT 0);
    INSERT OR IGNORE INTO enterprise_settings(id,enabled) VALUES(1,0);
    CREATE TABLE IF NOT EXISTS enterprise_provider_queries(keyword TEXT PRIMARY KEY,status TEXT NOT NULL,
      result_json TEXT NOT NULL DEFAULT '',queried_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS enterprise_provider_query_time ON enterprise_provider_queries(queried_at);
    CREATE TABLE IF NOT EXISTS enterprise_resolution_queries(request_id TEXT NOT NULL REFERENCES enterprise_requests(id) ON DELETE CASCADE,
      strategy TEXT NOT NULL,status TEXT NOT NULL,queried_at INTEGER NOT NULL,PRIMARY KEY(request_id,strategy));
  `);
  for (const [table, name, type] of [
    ['enterprises','last_verified_at','INTEGER'],
    ['enterprise_requests','revalidated_at','INTEGER'],
    ['enterprise_requests','revalidation_status',"TEXT NOT NULL DEFAULT ''"],
    ['enterprise_requests','revalidation_reason',"TEXT NOT NULL DEFAULT ''"],
    ['enterprise_requests','proposal_json',"TEXT NOT NULL DEFAULT ''"],
  ]) if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  db.exec(`CREATE TABLE IF NOT EXISTS enterprise_query_counters(kind TEXT PRIMARY KEY,total INTEGER NOT NULL DEFAULT 0,started_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS enterprise_provider_attempts(id TEXT PRIMARY KEY,requested_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS enterprise_provider_attempt_time ON enterprise_provider_attempts(requested_at);`);
  db.prepare("UPDATE enterprise_requests SET revalidation_status='error',revalidation_reason='上次核验被中断，保留原资料，可重新核验' WHERE revalidation_status='running'").run();
  const count = kind => db.prepare(`INSERT INTO enterprise_query_counters(kind,total,started_at) VALUES(?,1,?)
    ON CONFLICT(kind) DO UPDATE SET total=total+1`).run(kind, now());
  const statistics = () => Object.fromEntries(db.prepare('SELECT kind,total FROM enterprise_query_counters').all().map(row => [row.kind, row.total]));
  let job = null;
  let closed = false;
  const resolving = new Map(), requestTails = new Map(), querying = new Map(), waiting = [];
  let activeQueries = 0;
  const providerLimit = 240, providerConcurrency = 4;
  const get = id => db.prepare('SELECT * FROM enterprise_requests WHERE id=?').get(id);
  const entity = id => db.prepare('SELECT * FROM enterprises WHERE id=?').get(id);
  const settings = () => ({ configured, enabled: Boolean(db.prepare('SELECT enabled FROM enterprise_settings WHERE id=1').get().enabled), batchLimit: 20,
    statistics: { libraryHits: 0, providerCacheHits: 0, providerRequests: 0, ...statistics() } });
  function history(id, actor, source, before, after) {
    db.prepare('INSERT INTO enterprise_history VALUES(?,?,?,?,?,?,?)').run(randomUUID(), id, actor, source, JSON.stringify(before), JSON.stringify(after), Date.now());
  }
  function mark(id, status, reason, source, actor) {
    const before = get(id);
    db.prepare('UPDATE enterprise_requests SET status=?,reason=? WHERE id=?').run(status, reason, id);
    history(id, actor, source, before, get(id));
  }
  function link(id, value, source, actor, matchedBy = 'code') {
    const request = get(id);
    const codeDiffers = request.credit_code && validCreditCode(value.credit_code) && request.credit_code !== value.credit_code;
    if (codeDiffers && matchedBy !== 'name') {
      mark(id, 'review', '企业名称匹配，但信用代码冲突，需人工核对', source, actor); return;
    }
    const status = value.legal_person && validCreditCode(value.credit_code) ? 'success' : 'partial';
    const reason = codeDiffers ? '按企业名称匹配，原始信用代码与标准资料不同，原始值已留档' : '';
    if (request.enterprise_id === value.id && request.status === status && request.reason === reason) return;
    db.prepare('UPDATE enterprise_requests SET enterprise_id=?,status=?,reason=? WHERE id=?').run(value.id, status, reason, id);
    history(id, actor, source, request, { ...get(id), enterprise: value, matchedBy });
  }
  function cached(request, actor = 'client', strategy = 'name-first', allowCodeFallback = true) {
    // A verified code from the oversize source is stronger evidence than a possibly stale name/alias.
    // Do not inspect names at all here: identical names can legitimately refer to different companies.
    if (strategy === 'code-first' && validCreditCode(request.credit_code)) {
      const byCode = db.prepare('SELECT * FROM enterprises WHERE credit_code=?').get(request.credit_code);
      if (byCode) { link(request.id, byCode, 'cache-code', actor); return true; }
      return false;
    }
    const matches = db.prepare(`SELECT DISTINCT e.* FROM enterprises e WHERE e.name=? OR e.id IN
      (SELECT enterprise_id FROM enterprise_requests WHERE name=? AND status IN ('success','partial'))`).all(request.name, request.name);
    if (matches.length > 1) { mark(request.id, 'review', '名称对应多个企业，请人工核对', 'cache', actor); return true; }
    if (matches.length === 1) { link(request.id, matches[0], 'cache', actor, 'name'); return true; }
    if (request.credit_code && allowCodeFallback) {
      const byCode = db.prepare('SELECT * FROM enterprises WHERE credit_code=?').get(request.credit_code);
      if (byCode) { link(request.id, byCode, 'cache-code', actor); return true; }
    }
    return false;
  }
  const oldCodeReviewReasons = new Set(['企业名称匹配，但信用代码冲突，需人工核对', '查询返回代码与原始有效信用代码冲突', '原有信用代码与申请证件号不一致，需人工核对']);
  function recoverNameReview(request, actor) {
    if (request.status !== 'review' || !oldCodeReviewReasons.has(request.reason)) return;
    const latest = db.prepare('SELECT source FROM enterprise_history WHERE request_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(request.id);
    if (latest && !['cache','cache-code','input','aliyun-name','aliyun-code'].includes(latest.source)) return;
    // Only the old automatic input-code veto is obsolete. Human reviews and ambiguous names remain protected.
    if (!cached(request, actor, 'name-first', false)) mark(request.id, 'pending', '', 'name-first-policy', actor);
  }
  function register(input, source = 'manual', deferCache = false) {
    const name = clean(input.name), explicitCode = clean(input.creditCode).toUpperCase(), applicantCode = clean(input.applicantCode).toUpperCase();
    const rawCode = validCreditCode(explicitCode) ? explicitCode : applicantCode || explicitCode;
    if (name.length > 200 || rawCode.length > 100 || (!name && !validCreditCode(rawCode))) fail('请输入企业名称或有效统一信用代码');
    // Never persist or send natural-person identity numbers supplied as an applicant credential.
    const code = validCreditCode(rawCode) ? rawCode : '';
    let row = db.prepare('SELECT * FROM enterprise_requests WHERE name=? AND credit_code=?').get(name, code);
    const created = !row;
    if (!row) {
      const id = randomUUID();
      db.prepare('INSERT INTO enterprise_requests(id,name,credit_code,source_system,created_at) VALUES(?,?,?,?,?)').run(id, name, code, source, Date.now());
      row = get(id);
    }
    if (!deferCache) {
      recoverNameReview(row, 'client');
      row = get(row.id);
      if (['pending','not_found','error','partial'].includes(row.status)) cached(row, 'client', 'name-first', !name || !configured || !settings().enabled);
    }
    if (validCreditCode(explicitCode) && validCreditCode(applicantCode) && explicitCode !== applicantCode && row.status !== 'review') {
      if (source === 'oversize-transport') mark(row.id, 'review', '原有信用代码与申请证件号不一致，需人工核对', 'input', 'client');
      else if (created) history(row.id, 'client', 'input-name-first', null, { request: get(row.id), input: { creditCode: explicitCode, applicantCode } });
    }
    return result(row.id);
  }
  function result(id, strategy = 'name-first') {
    const request = get(id);
    const value = request.enterprise_id && ['success','partial'].includes(request.status) ? entity(request.enterprise_id) : null;
    const configurationReason = !configured ? '后台尚未配置阿里云企业查询，已保留现有字段' : !settings().enabled ? '后台尚未开启企业查询，已保留现有字段' : '';
    return { requestId: id, status: request.status, reason: request.reason || (['pending','partial'].includes(request.status) ? configurationReason : ''),
      ...(value ? { matchBasis: strategy !== 'code-first' && request.name && request.name === value.name ? 'name' : 'code' } : {}), enterprise: value ? {
      id: value.id, name: value.name, creditCode: value.credit_code, legalPerson: value.legal_person,
      source: value.source, updatedAt: value.updated_at, lastVerifiedAt: value.last_verified_at ?? null,
      freshness: !value.last_verified_at ? 'unknown' : now() - value.last_verified_at > 90 * 86400000 ? 'stale' : 'current',
    } : null };
  }
  function save(id, value, source, actor, manual = false, matchedBy = 'code') {
    const request = get(id);
    if (!request) fail('企业查询记录不存在', 404);
    const name = clean(value.name), code = clean(value.creditCode).toUpperCase(), legalPerson = clean(value.legalPerson);
    if (!name || name.length > 200 || !validCreditCode(code) || legalPerson.length > 100) fail('标准名称、统一信用代码或法人姓名格式无效');
    const nameIdentity = name === request.name && (matchedBy === 'name' || manual);
    if (request.credit_code && request.credit_code !== code && !nameIdentity) {
      if (manual) fail('与原始有效信用代码冲突，不能直接关联；请核实原始业务记录');
      mark(id, 'review', '查询返回代码与原始有效信用代码冲突', source, actor); return;
    }
    const linked = request.enterprise_id ? entity(request.enterprise_id) : null;
    if (!manual && nameIdentity && linked && validCreditCode(linked.credit_code) && linked.credit_code !== code) {
      mark(id, 'review', '名称查询结果与企业库信用代码不一致，请人工核对', source, actor); return;
    }
    const existing = db.prepare('SELECT * FROM enterprises WHERE credit_code=?').get(code)
      ?? (linked && !validCreditCode(linked.credit_code) ? linked : null);
    if (!manual && existing && (existing.name !== name || (existing.legal_person && legalPerson && existing.legal_person !== legalPerson))) {
      mark(id, 'review', '查询结果与已维护企业资料冲突，请人工核对', source, actor); return;
    }
    transaction(() => {
      const entityId = existing?.id ?? randomUUID();
      if (existing && !validCreditCode(existing.credit_code)) {
        db.prepare('UPDATE enterprises SET name=?,credit_code=?,legal_person=?,source=?,updated_at=? WHERE id=?')
          .run(name, code, legalPerson || existing.legal_person || '', source, Date.now(), entityId);
      } else {
        db.prepare(`INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(credit_code) DO UPDATE SET
          name=excluded.name,legal_person=excluded.legal_person,source=excluded.source,updated_at=excluded.updated_at`)
          .run(entityId, name, code, legalPerson || existing?.legal_person || '', source, Date.now());
      }
      db.prepare('UPDATE enterprises SET last_verified_at=? WHERE id=?').run(now(), entityId);
      db.prepare("UPDATE enterprise_requests SET proposal_json='',revalidation_status='',revalidation_reason='' WHERE id=?").run(id);
      history(id, actor, source, { request, enterprise: existing ?? null }, { enterprise: entity(entityId) });
      link(id, entity(entityId), source, actor, nameIdentity ? 'name' : 'code');
      // Preserve each original name/code while connecting compatible aliases to the same canonical enterprise.
      const related = db.prepare(`SELECT * FROM enterprise_requests WHERE id<>? AND
        (enterprise_id=? OR credit_code=? OR (name=? AND credit_code=''))`).all(id, entityId, code, name);
      for (const row of related) {
        // An original code retained for evidence must not move a name-matched alias to another company.
        if (row.enterprise_id && row.enterprise_id !== entityId) continue;
        if (row.status !== 'review' || row.enterprise_id === entityId) link(row.id, entity(entityId), source, actor);
      }
    });
  }
  async function providerQuery(keyword, fresh = false) {
    if (querying.has(keyword)) { count('providerCacheHits'); return querying.get(keyword); }
    const saved = db.prepare('SELECT * FROM enterprise_provider_queries WHERE keyword=?').get(keyword);
    // Persist cooldowns across application restarts. Empty/partial answers are not paid again on every export.
    const ttl = saved?.status === 'error' ? 15 * 60_000 : saved?.status === 'running' ? 60_000 : 24 * 60 * 60_000;
    if (!fresh && saved && now() - saved.queried_at < ttl) {
      if (saved.status === 'error') fail('企业查询服务暂不可用，请稍后重试', 502);
      if (saved.status === 'running') fail('企业查询正在恢复，请稍后重试', 429);
      count('providerCacheHits');
      return saved.status === 'not_found' ? null : JSON.parse(saved.result_json);
    }
    const work = (async () => {
      if (activeQueries >= providerConcurrency) await new Promise(resolve => waiting.push(resolve));
      else activeQueries++;
      try {
        if (closed || !settings().enabled || !configured) fail('付费企业查询未配置或未开启', 409);
        db.prepare('DELETE FROM enterprise_provider_attempts WHERE requested_at<=?').run(now() - 60_000);
        const recentAttempts = db.prepare('SELECT count(*) n FROM enterprise_provider_attempts').get().n;
        const legacyKeywords = db.prepare('SELECT count(*) n FROM enterprise_provider_queries WHERE queried_at>?').get(now() - 60_000).n;
        if (Math.max(recentAttempts, legacyKeywords) >= providerLimit) {
          fail('企业查询达到每分钟安全限额，请稍后重试', 429);
        }
        db.prepare(`INSERT INTO enterprise_provider_queries(keyword,status,result_json,queried_at) VALUES(?,'running','',?)
          ON CONFLICT(keyword) DO UPDATE SET status='running',result_json='',queried_at=excluded.queried_at`).run(keyword, now());
        try {
          db.prepare('INSERT INTO enterprise_provider_attempts VALUES(?,?)').run(randomUUID(), now());
          count('providerRequests');
          const raw = await provider(keyword);
          // Keep only the three permitted fields; never cache an upstream body or credential.
          const value = raw ? { name: clean(raw.name), creditCode: clean(raw.creditCode).toUpperCase(), legalPerson: clean(raw.legalPerson) } : null;
          if (value && (!value.name || value.name.length > 200 || !validCreditCode(value.creditCode) || value.legalPerson.length > 100)) {
            fail('企业服务返回的名称或统一信用代码格式无效', 502);
          }
          if (!closed) db.prepare('UPDATE enterprise_provider_queries SET status=?,result_json=? WHERE keyword=?')
            .run(value ? 'success' : 'not_found', value ? JSON.stringify(value) : '', keyword);
          return value;
        } catch (error) {
          if (!closed) db.prepare("UPDATE enterprise_provider_queries SET status='error',result_json='' WHERE keyword=?").run(keyword);
          throw error;
        }
      } finally { const next = waiting.shift(); if (next) next(); else activeQueries--; }
    })();
    querying.set(keyword, work);
    try { return await work; } finally { querying.delete(keyword); }
  }
  async function performQuery(id, user, strategy = 'name-first') {
    let row = get(id);
    if (row && strategy === 'name-first') { recoverNameReview(row, user.username); row = get(id); }
    if (!row || row.status === 'review') return;
    let resetIdentity = false;
    const linked = row.enterprise_id && entity(row.enterprise_id);
    if (strategy === 'code-first' && linked && linked.credit_code !== row.credit_code) {
      // A request can be shared by two systems. A prior name match must never satisfy a code-first caller.
      db.prepare("UPDATE enterprise_requests SET enterprise_id=NULL,status='pending',reason='' WHERE id=?").run(id);
      history(id, user.username, 'code-first-policy', row, get(id)); row = get(id); resetIdentity = true;
    }
    const allowCachedCode = strategy === 'code-first' || !row.name || !configured || !settings().enabled;
    const cacheHit = cached(row, user.username, strategy, allowCachedCode);
    if (cacheHit && get(id).status !== 'partial') { count('libraryHits'); return; }
    const nameCache = cacheHit && !allowCachedCode ? entity(get(id).enterprise_id) : null;
    row = get(id);
    const previous = db.prepare('SELECT * FROM enterprise_resolution_queries WHERE request_id=? AND strategy=?').get(id, strategy);
    const cooldown = previous?.status === 'not_found' ? 24 * 60 * 60_000 : previous?.status === 'error' ? 15 * 60_000 : 60_000;
    if (!resetIdentity && previous && now() - previous.queried_at < cooldown) return;
    if (!settings().enabled || !configured) return;
    db.prepare('UPDATE enterprise_requests SET attempts=attempts+1,queried_at=? WHERE id=?').run(now(), id);
    db.prepare(`INSERT INTO enterprise_resolution_queries VALUES(?,?,'running',?)
      ON CONFLICT(request_id,strategy) DO UPDATE SET status='running',queried_at=excluded.queried_at`).run(id, strategy, now());
    try {
      // Only licensed oversize resolves with an actual validated source code use code-first.
      // With that identity evidence, an empty code result must not guess a different company by name.
      let source = strategy === 'code-first' ? 'aliyun-code' : 'aliyun-name';
      let value = strategy === 'code-first' ? await providerQuery(row.credit_code) : row.name ? await providerQuery(row.name) : null;
      if (closed) return;
      if (source === 'aliyun-name' && value && value.name !== row.name && row.credit_code && value.creditCode !== row.credit_code) {
        value = null; // A fuzzy provider hit is not an exact name hit; try the supplied code instead.
      }
      if (!value && strategy !== 'code-first' && row.credit_code && !nameCache) {
        if (cached(get(id), user.username, 'code-first') && get(id).status !== 'partial') { count('libraryHits'); return; }
        value = await providerQuery(row.credit_code); source = 'aliyun-code';
      }
      if (closed) return;
      // An administrator may have corrected this record while the provider was in flight.
      if (get(id).status === 'review' || (cached(get(id), user.username, strategy, allowCachedCode) && get(id).status === 'success')) return;
      if (nameCache && value && validCreditCode(nameCache.credit_code) && nameCache.credit_code !== value.creditCode) {
        mark(id, 'review', '名称查询结果与企业库信用代码不一致，请人工核对', source, user.username); return;
      }
      if (!value && get(id).enterprise_id) mark(id, 'partial', '企业库已有部分资料，云端暂未查到补充信息', source, user.username);
      else if (!value) mark(id, 'not_found', strategy === 'code-first' ? '原系统有效信用代码未查到企业；未按名称自动关联' : '名称及可用信用代码均未查到企业', source, user.username);
      else if (source === 'aliyun-name' && clean(value.name) !== row.name && (!row.credit_code || row.credit_code !== clean(value.creditCode).toUpperCase())) mark(id, 'review', '名称查询返回不同企业名称，请核对；未自动认定为同一家企业', source, user.username);
      else save(id, value, source, user.username, false, source === 'aliyun-name' && value.name === row.name ? 'name' : 'code');
    } catch (error) {
      if (!closed && get(id).status !== 'review' && !(cached(get(id), user.username, strategy, allowCachedCode) && get(id).status === 'success')) {
        mark(id, get(id).enterprise_id ? 'partial' : error.status === 429 ? 'pending' : 'error', error.status ? error.message : '企业查询失败，请检查服务配置', 'aliyun', user.username);
      }
    } finally {
      if (!closed) db.prepare('UPDATE enterprise_resolution_queries SET status=? WHERE request_id=? AND strategy=?').run(get(id).status, id, strategy);
    }
    if (!closed && user.id) audit(user, 'enterprise.queried', 'enterprise_request', id, { status: get(id).status });
  }
  async function revalidate(id, user) {
    const request = get(id), original = request?.enterprise_id && entity(request.enterprise_id);
    if (!original || !['success','partial'].includes(request.status)) fail('请先补全或核实企业资料再重新核验', 409);
    const timestamp = now();
    db.prepare("UPDATE enterprise_requests SET revalidated_at=?,revalidation_status='running',revalidation_reason='' WHERE id=?").run(timestamp, id);
    const finish = (status, reason, proposal = '') => {
      db.prepare('UPDATE enterprise_requests SET revalidation_status=?,revalidation_reason=?,proposal_json=? WHERE id=?').run(status, reason, proposal, id);
      history(id, user.username, 'manual-revalidation', { enterprise: original }, { status, reason, proposal: proposal ? JSON.parse(proposal) : null });
      audit(user, 'enterprise.revalidated', 'enterprise_request', id, { status });
    };
    try {
      // Revalidation is only started by an explicit administrator action. Aged
      // canonical rows remain usable and never silently trigger paid refreshes.
      const value = await providerQuery(original.credit_code, true);
      if (closed) return;
      if (JSON.stringify(entity(original.id)) !== JSON.stringify(original) || get(id).enterprise_id !== original.id) {
        finish('error', '查询期间资料已被修改，本次结果未应用，请重新核验'); return;
      }
      if (!value) { finish('not_found', '云端未查到，继续保留原资料'); return; }
      if (value.creditCode !== original.credit_code) { finish('error', '返回信用代码与原资料不符，未覆盖原资料'); return; }
      if (value.name !== original.name || (value.legalPerson && value.legalPerson !== original.legal_person)) {
        finish('different', '核验发现差异，原资料仍可使用；请人工确认后保存', JSON.stringify({ ...value, legalPerson: value.legalPerson || original.legal_person,
          expected: { name: original.name, creditCode: original.credit_code, legalPerson: original.legal_person } })); return;
      }
      if (!value.legalPerson) { finish('incomplete', '云端未返回法人，本次未确认全部字段，保留原资料'); return; }
      db.prepare('UPDATE enterprises SET last_verified_at=? WHERE id=?').run(now(), original.id);
      finish('same', '云端资料一致，已更新最近核验时间');
    } catch (error) { if (!closed) finish('error', error.status ? error.message : '核验失败，继续保留原资料'); }
  }
  async function query(id, user, strategy = 'name-first') {
    const key = `${id}:${strategy}`;
    if (resolving.has(key)) return resolving.get(key);
    // Different callers may resolve one shared request under different policies. Serialize mutation,
    // but deduplicate only equal policies and return this execution's snapshot to its own caller.
    const work = (requestTails.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (strategy === 'revalidate') await revalidate(id, user);
      else await performQuery(id, user, strategy);
      return result(id, strategy);
    });
    resolving.set(key, work); requestTails.set(id, work);
    try { return await work; } finally {
      if (resolving.get(key) === work) resolving.delete(key);
      if (requestTails.get(id) === work) requestTails.delete(id);
    }
  }
  // Reconcile only obsolete automatic code-conflict reviews, without any paid request or source-field rewrite.
  transaction(() => {
    for (const row of db.prepare("SELECT * FROM enterprise_requests WHERE status='review' AND source_system<>'oversize-transport'").all()) recoverNameReview(row, 'system:name-first-policy');
  });
  return {
    register, result, settings,
    async resolve(inputs, source, actor) {
      // source is the authorized system/tool id from the API, never a caller-selected query option.
      const registered = transaction(() => inputs.map(input => register(input, source, true)));
      const resolved = new Map(await Promise.all([...new Set(registered.map(item => item.requestId))].map(async id => {
        const strategy = source === 'oversize-transport' && validCreditCode(get(id).credit_code) ? 'code-first' : 'name-first';
        return [id, await query(id, actor, strategy)];
      })));
      return registered.map(item => resolved.get(item.requestId));
    },
    close() { closed = true; },
    async route(request, response, url, { user, readJson, json, authorize }) {
      const base = '/api/admin/enterprises';
      if (request.method === 'GET' && url.pathname === `${base}/settings`) return json(response, 200, { ...settings(), job });
      if (request.method === 'PATCH' && url.pathname === `${base}/settings`) {
        if (user.role !== 'admin') return json(response, 403, { error: '仅超级管理员可配置付费查询' });
        const body = await readJson(request);
        if (typeof body.enabled !== 'boolean' || (body.enabled && !configured)) fail('请先在服务端配置阿里云密钥');
        db.prepare('UPDATE enterprise_settings SET enabled=? WHERE id=1').run(Number(body.enabled));
        audit(user, 'enterprise.settings', 'enterprise', 'settings', { enabled: body.enabled });
        return json(response, 200, settings());
      }
      if (request.method === 'GET' && url.pathname === base) {
        const page = Math.max(1, Math.min(100000, Math.floor(Number(url.searchParams.get('page')) || 1)));
        const keyword = `%${(url.searchParams.get('keyword') ?? '').slice(0,200)}%`, status = url.searchParams.get('status') ?? '';
        const where = `WHERE (r.name LIKE ? OR r.credit_code LIKE ? OR e.name LIKE ? OR e.legal_person LIKE ?) AND (?='' OR r.status=?)`;
        const args = [keyword,keyword,keyword,keyword,status,status];
        const from = 'FROM enterprise_requests r LEFT JOIN enterprises e ON e.id=r.enterprise_id';
        return json(response, 200, { total: db.prepare(`SELECT count(*) n ${from} ${where}`).get(...args).n,
          rows: db.prepare(`SELECT r.*,e.name standard_name,e.credit_code standard_code,e.legal_person,e.source,e.updated_at,e.last_verified_at ${from} ${where} ORDER BY r.created_at DESC,r.id LIMIT 20 OFFSET ?`).all(...args, (page-1)*20) });
      }
      if (request.method === 'POST' && url.pathname === base) {
        const value = register(await readJson(request));
        audit(user, 'enterprise.created', 'enterprise_request', value.requestId);
        return json(response, 201, value);
      }
      if (request.method === 'POST' && [ `${base}/query`, `${base}/revalidate` ].includes(url.pathname)) {
        if (!settings().enabled || !configured) return json(response, 409, { error: '付费企业查询未配置或未开启' });
        if (job?.running) return json(response, 409, { error: '已有企业补全批次正在运行' });
        const body = await readJson(request);
        if (job?.running) return json(response, 409, { error: '已有企业查询批次正在运行' });
        if (!settings().enabled || !configured) return json(response, 409, { error: '付费企业查询未配置或未开启' });
        if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 20 || body.ids.some(id => typeof id !== 'string' || !get(id))) fail('请选择 1–20 条企业记录');
        const ids = [...new Set(body.ids)];
        const refreshing = url.pathname === `${base}/revalidate`;
        if (refreshing && ids.some(id => !get(id).enterprise_id || !['success','partial'].includes(get(id).status))) fail('仅支持重新核验已有标准资料的企业', 409);
        job = { id: randomUUID(), running: true, total: ids.length, completed: 0 };
        const currentJob = job;
        void (async () => {
          try { for (const id of ids) {
            if (closed || !settings().enabled) break;
            if (authorize) { const fresh = authorize(request); if (!fresh || fresh.id !== user.id || fresh.role !== user.role || fresh.passwordChangeRequired) { currentJob.error = '账号权限已变更，已停止剩余查询'; break; } }
            await query(id, user, refreshing ? 'revalidate' : 'name-first'); currentJob.completed++;
          } }
          finally { currentJob.running = false; }
        })().catch(() => { currentJob.error = '补全批次中断，请查看记录状态后重试'; });
        return json(response, 202, currentJob);
      }
      const match = url.pathname.match(/^\/api\/admin\/enterprises\/([^/]+)(\/history)?$/);
      if (match && request.method === 'GET' && match[2]) {
        return json(response, 200, db.prepare('SELECT * FROM enterprise_history WHERE request_id=? ORDER BY created_at DESC LIMIT 100').all(match[1]));
      }
      if (match && request.method === 'PATCH' && !match[2]) {
        if (job?.running) return json(response, 409, { error: '请等待当前查询批次结束再人工修正，避免结果覆盖' });
        const body = await readJson(request);
        if (job?.running) return json(response, 409, { error: '请等待当前查询批次结束再人工修正，避免结果覆盖' });
        const current = get(match[1]);
        if (body.expected) {
          const previous = current?.enterprise_id && entity(current.enterprise_id);
          if (!previous || body.expected.name !== previous.name || body.expected.creditCode !== previous.credit_code || body.expected.legalPerson !== previous.legal_person) fail('企业资料已变更，请刷新后重新核对', 409);
        }
        save(match[1], body, 'manual', user.username, true);
        audit(user, 'enterprise.corrected', 'enterprise_request', match[1]);
        return json(response, 200, result(match[1]));
      }
      return json(response, 404, { error: '企业接口不存在' });
    },
  };
}
