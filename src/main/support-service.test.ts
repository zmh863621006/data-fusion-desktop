import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { SupportService } from './support-service';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture() {
 const root = await mkdtemp(join(tmpdir(), 'fusion-support-')); roots.push(root);
 const lane = join(root, 'updates/business/win32-x64-standard-electron-44'); await mkdir(lane, { recursive: true });
 await writeFile(join(lane, 'startup.jsonl'), JSON.stringify({ at: '2026-12-01T12:00:00Z', event: 'blocked', code: 'MIN_SHELL_REQUIRED' }) + '\n');
 await writeFile(join(root, 'license.json'), 'DO-NOT-INCLUDE-LICENSE'); await writeFile(join(root, 'data-fusion.sqlite'), 'DO-NOT-INCLUDE-BUSINESS');
 const service = new SupportService({ userDataPath: root, businessVersion: '1.1.21', shellVersion: '1.1.17', channel: 'internal',
  operationalLog: { list: () => [{ timestamp: 1, level: 'error', source: 'fixture', message: 'Access-Token=keep-secret x-oss-signature=keep-secret Cookie: keep-secret' }] },
  context: async () => ({ licenseReference: 'a'.repeat(64), deviceReference: 'b'.repeat(64), recentTasks: [{ id: 'task-fixture', name: '回流任务', status: 'failed', createdAt: 1, details: 'business-do-not-include' } as never] }) });
 return { root, service };
}
describe('support package boundary', () => {
 it('collects startup and application evidence without profile data, full device identifiers or task bodies', async () => {
  const { root, service } = await fixture(), report = await service.inspect();
  expect(report).toMatchObject({ businessVersion: '1.1.21', shellVersion: '1.1.17', channel: 'internal', startup: { code: 'MIN_SHELL_REQUIRED' } });
  expect(report.context.licenseReference).toBeUndefined(); expect(report.context.deviceReference).toBeUndefined();
  const path = join(root, 'diagnostic.zip'); await service.exportPackage(path);
  const zip = await JSZip.loadAsync(await readFile(path)); const contents = (await Promise.all(Object.values(zip.files).filter(f => !f.dir).map(f => f.async('string')))).join('\n');
  expect(contents).not.toContain('keep-secret'); expect(contents).not.toContain('DO-NOT-INCLUDE'); expect(contents).not.toContain('business-do-not-include');
  expect(Object.keys(zip.files)).toContain('updates/business/win32-x64-standard-electron-44/startup.jsonl');
  expect(Object.keys(zip.files)).not.toContain('license.json'); expect(Object.keys(zip.files)).not.toContain('data-fusion.sqlite');
 });
 it('does not follow a linked installer log directory or accept an arbitrary relative export path', async () => {
  const { root, service } = await fixture(); const outside = await mkdtemp(join(tmpdir(), 'fusion-support-outside-')); roots.push(outside);
  await writeFile(join(outside, 'installer-graphics.log'), 'outside-data');
  const backups = join(root, 'updates/export-backups'); await mkdir(backups, { recursive: true });
  await symlink(outside, join(backups, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  expect((await service.inspect()).files.some(f => f.name.includes('linked'))).toBe(false);
  await expect(service.exportPackage('../not-owned.zip')).rejects.toThrow('诊断');
 });
});
