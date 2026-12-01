import { lstat, readdir, readFile, writeFile, open } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import JSZip from 'jszip';
import type { SupportContext, SupportReport } from '../core/diagnostics/support';
import type { OperationalLogService } from './operational-log';
import { redactOperationalLogText } from './operational-log';

interface Dependencies {
  userDataPath: string; businessVersion: string; shellVersion: string; channel?: 'stable' | 'internal';
  operationalLog: Pick<OperationalLogService, 'list'>;
  context(): Promise<SupportContext>;
}
const MAX_BYTES = 1024 * 1024, MAX_FILES = 18;
const safeId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,160}$/.test(value);
const redact = (text: string) => redactOperationalLogText(text)
  .replace(/((?:access[_-]?key(?:id|secret)?|api[_-]?key|access[_-]?token|refresh[_-]?token|x-oss-signature|x-oss-security-token|captcha)["']?\s*[=:]\s*["']?)[^\s&,;"']+/gi, '$1[REDACTED]')
  .replace(/\b\d{17}[0-9Xx]\b/g, '[IDENTIFIER]');

/** A bounded allowlist of operational files; never includes databases, profiles or credentials. */
export class SupportService {
  constructor(private readonly deps: Dependencies) {}
  private async safeContext(): Promise<SupportContext> {
    const input = await this.deps.context().catch(() => ({} as SupportContext));
    return {
      ...(typeof input.licenseReference === 'string' && /^[a-f0-9-]{36}$/i.test(input.licenseReference) ? { licenseReference: input.licenseReference } : {}),
      ...(typeof input.deviceReference === 'string' && /^[a-f0-9]{12}…[a-f0-9]{8}$/i.test(input.deviceReference) ? { deviceReference: input.deviceReference } : {}),
      recentTasks: (Array.isArray(input.recentTasks) ? input.recentTasks : []).slice(0, 30).filter(t => safeId(t.id) && Number.isSafeInteger(t.createdAt)).map(t => ({
        id: t.id, name: t.systemId ? '业务任务' : '应用任务', status: safeId(t.status) ? t.status : 'unknown',
        ...(safeId(t.systemId) ? { systemId: t.systemId } : {}), ...(safeId(t.matterId) ? { matterId: t.matterId } : {}), createdAt: t.createdAt,
        ...(Number.isSafeInteger(t.finishedAt) ? { finishedAt: t.finishedAt } : {}),
      })),
    };
  }
  private async collect(): Promise<Array<{ name: string; bytes: number; text: string }>> {
    const root = resolve(this.deps.userDataPath), files: Array<{ name: string; bytes: number; text: string }> = [];
    const regularDirectory = async (path: string) => {
      const info = await lstat(path).catch(() => null); return Boolean(info?.isDirectory() && !info.isSymbolicLink());
    };
    const add = async (relative: string) => {
      if (files.length >= MAX_FILES) return;
      const path = resolve(root, relative);
      if (!path.startsWith(root + '/') && !path.startsWith(root + '\\')) return;
      // Check every ancestor, not just the leaf: a profile junction must not expand the allowlist.
      for (let parent = dirname(path); parent !== root; parent = dirname(parent)) if (!await regularDirectory(parent)) return;
      const info = await lstat(path).catch(() => null); if (!info?.isFile() || info.isSymbolicLink()) return;
      const handle = await open(path, 'r'); let raw: Buffer;
      try {
        const current = await handle.stat(); if (current.ino !== info.ino || current.dev !== info.dev) return;
        raw = Buffer.alloc(Math.min(info.size, MAX_BYTES));
        const { bytesRead } = await handle.read(raw, 0, raw.length, Math.max(0, info.size - raw.length)); raw = raw.subarray(0, bytesRead);
      } finally { await handle.close(); }
      const text = redact(raw.toString('utf8'));
      files.push({ name: relative.replaceAll('\\', '/'), bytes: Buffer.byteLength(text), text });
    };
    const updates = join(root, 'updates'), business = join(updates, 'business');
    if (await regularDirectory(updates) && await regularDirectory(business)) {
      for (const name of (await readdir(business)).sort()) {
        if (!/^(?:win32-x64-standard-electron-(?:22|44)|linux-(?:x64-standard|arm64-(?:standard|kirin990))-electron-44)(?:-internal)?$/.test(name)) continue;
        for (const file of ['startup.jsonl', 'startup.jsonl.previous']) await add(join('updates', 'business', name, file));
      }
    }
    if (await regularDirectory(updates)) await add(join('updates', 'update-install-result.json'));
    const backups = join(updates, 'export-backups');
    if (await regularDirectory(backups)) {
      const folders = (await readdir(backups)).filter(name => /^[A-Za-z0-9_.-]{1,160}$/.test(name)).sort().reverse();
      for (const folder of folders.slice(0, 3)) {
        if (!await regularDirectory(join(backups, folder))) continue;
        for (const name of (await readdir(join(backups, folder))).sort()) if (/^(?:installer|update|export)-(?:[a-z-]+)\.(?:log|json)$/.test(name)) await add(join('updates', 'export-backups', folder, name));
      }
    }
    return files;
  }
  private report(files: Array<{ name: string; bytes: number; text: string }>, context: SupportContext): SupportReport {
    let startup: SupportReport['startup'] = {};
    for (const file of files.filter(f => f.name.endsWith('startup.jsonl'))) for (const line of file.text.split(/\r?\n/)) {
      try { const value = JSON.parse(line); if (value.event === 'blocked' && /^[A-Z_]{1,80}$/.test(value.code) && typeof value.at === 'string' && value.at.length < 40 && Number.isFinite(Date.parse(value.at))
        && (!startup.at || Date.parse(value.at) > Date.parse(startup.at))) startup = { code: value.code, at: value.at }; } catch { /* truncated lines are harmless */ }
    }
    return { generatedAt: Date.now(), businessVersion: this.deps.businessVersion, shellVersion: this.deps.shellVersion,
      platform: process.platform, arch: process.arch, electronMajor: Number(process.versions.electron?.split('.')[0] ?? 0), channel: this.deps.channel ?? 'stable',
      context, startup, files: files.map(({ name, bytes }) => ({ name, bytes })) };
  }
  async inspect(): Promise<SupportReport> { return this.report(await this.collect(), await this.safeContext()); }
  async exportPackage(path: string): Promise<{ path: string; files: number; entries: number }> {
    if (resolve(path) !== path || !/\.zip$/i.test(path)) throw new Error('请选择有效的诊断 ZIP 文件位置');
    const files = await this.collect(), context = await this.safeContext();
    const entries = this.deps.operationalLog.list({ limit: 2_000 }).map(entry => ({ timestamp: entry.timestamp, level: entry.level,
      source: redact(entry.source), message: redact(entry.message) }));
    const zip = new JSZip();
    zip.file('environment.json', JSON.stringify(this.report(files, context), null, 2));
    zip.file('application.jsonl', entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    for (const file of files) zip.file(file.name, file.text);
    zip.file('README.txt', '本包仅包含受限运行信息、任务摘要和脱敏诊断日志，不包含数据库、原始业务文件、账号配置、Cookie、授权凭据或私钥。\n');
    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    await writeFile(path, bytes, { mode: 0o600 });
    return { path, files: files.length + 3, entries: entries.length };
  }
}
