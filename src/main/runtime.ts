import { HandlingCacheStore } from './query-handling-cache';
import { WindowAutoReturnService } from './window-auto-return-service';
import { PractitionerNumbers, type PractitionerNumberConfig } from '../core/config/practitioner-numbers';
import { DefaultPluginRegistry, sourceOrigins } from '../core/plugins/types';
import { publicationPlatformsForSystem } from '../core/publication/platforms';
import { marketAccessPlugin } from '../plugins/market-access';
import { configureGovernmentInfoSessionPersistence, governmentInfoPlugin } from '../plugins/government-info';
import { configurePractitionerCredentials, transportPractitionerPlugin } from '../plugins/transport-practitioner';
import { configureOversizeTransportCredentials, oversizeTransportPlugin } from '../plugins/oversize-transport';
import { configureOnlineCarPermitCredentials, onlineCarPermitPlugin } from '../plugins/online-car-permit';
import { createGuangdongHrssPlugin } from '../plugins/guangdong-hrss';
import { prepareHrssBrowserSession } from './hrss-browser-session';
import { prepareBusinessBrowserSessions } from './browser-user-agent';
import { createShenzhenIntegratedPlugin } from '../plugins/shenzhen-integrated-services';
import { SHENZHEN_SYSTEM_ID, SHENZHEN_SYSTEM_NAME, SHENZHEN_VERSION, shenzhenRecordMatterId } from '../plugins/shenzhen-integrated-services/catalog';
import { createShenzhenHazardousPlugin } from '../plugins/shenzhen-hazardous-chemicals';
import { HAZCHEM_SYSTEM_ID, HAZCHEM_SYSTEM_NAME } from '../plugins/shenzhen-hazardous-chemicals/catalog';
import { createSpecialEquipmentPlugin } from '../plugins/guangdong-special-equipment';
import { EQUIPMENT_SYSTEM_ID, EQUIPMENT_SYSTEM_NAME, EQUIPMENT_VERSION } from '../plugins/guangdong-special-equipment/catalog';
import { createFoodDrugPlugin } from '../plugins/guangdong-food-drug';
import { FOOD_DRUG_SYSTEM_ID, FOOD_DRUG_SYSTEM_NAME, FOOD_DRUG_VERSION } from '../plugins/guangdong-food-drug/catalog';
import { buildHrssDashboard } from '../core/hrss/dashboard';
import { isHrssHumanResourcesMatter, isHrssStreetMatter } from '../core/hrss/matter-scopes';
import { requireAuthenticatedSession } from '../core/session/require-authenticated';
import { hrssStreetSubsidyBusType } from '../core/hrss/handling-records';
import { canonicalHrssSubsidyRows } from '../core/hrss/subsidy-identity';
import { WindowWorkloadService, windowWorkloadPermissionKey } from './window-workload-service';
import { createWindowWorkloadWorkbook } from '../core/export/window-workload-workbook';
import { NodeSqliteDriver } from '../core/storage/database';
import { SqliteLocalRepository } from '../core/storage/sqlite-repository';
import { DefaultLocalSyncEngine } from '../core/sync/engine';
import { TaskEngine } from '../core/tasks/engine';
import type { SyncSummary } from '../core/sync/types';
import { LocalLicenseService } from '../core/license/local-license-service';
import { OnlineLicenseMonitor } from '../core/license/online-monitor';
import { EnterpriseEnrichmentService, enterpriseInput, mergeEnterpriseRecord } from '../core/enterprise/service';
import type { LicenseGrant } from '../core/license/types';
import { assertSystemLicensed } from '../core/license/gate';
import { join, dirname } from 'node:path';
import { SqlitePlatformStore, type LocalRecordQuery, type TaskHistoryQuery } from '../core/storage/platform-store';
import type { AppSettings } from '../core/settings/types';
import type { AuditEventType } from '../core/audit/types';
import { LocalExportService } from '../core/export/local-export-service';
import type { ExportBatchContext, ExportFormat } from '../core/export/types';
import { assertGovernmentExportTarget, GOVERNMENT_EXPORT_LABELS, type GovernmentExportTarget } from '../core/export/government-target';
import { ApplicationExportDirectory, type ExportIdentity } from '../core/export/export-directory';
import type { ConfirmExport } from '../core/double-publicity/validation';
import { assertFeatureLicensed } from '../core/license/gate';
import { UpdateService, runtimeUpdateTarget, type UpdateArtifact, type DownloadProgress } from '../core/updater/service';
import { buildRecordKey } from '../core/sync/engine';
import type { TaskContext } from '../core/tasks/engine';
import type { QueryContext } from '../core/query/types';
import { assertMatterQueryAvailable } from '../core/query/validation';
import { catalogOnlySystems, createCatalogOnlySystem } from '../plugins/catalog-only-systems';
import type { StoredRecord } from '../core/storage/types';
import { SecureCredentialStore } from './credential-store';
import { SecureSessionStore } from './session-store';
import { SessionRecoveryService } from './session-recovery';
import { loginTabController } from './login-tab';
import type { BrowserWindow } from 'electron';
import { backendConfiguration } from '../core/config/backend';
import { releaseTrustedKey } from '../core/config/release-trust';
import { HealthPublicityService } from '../core/tools/health-publicity/service';
import { assertToolLicensed } from '../core/license/gate';
import toolCatalog from '../core/tools/catalog.json';
import type { ComponentSummary } from '../core/plugins/components';
import { installSourceCertificateVerifiers } from './source-certificate-trust';
import { HRSS_SOURCE_CERTIFICATE_TRUST } from '../core/config/source-certificate-pins';
import { businessBootstrapContext } from './business-bootstrap-context';
import { createOneWindowPlugin } from '../plugins/shenzhen-one-window';
import oneWindowCatalog from '../plugins/shenzhen-one-window/matter-catalog.json';
import { OneWindowService } from './one-window-service';
import { OneWindowUploader } from '../core/one-window/uploader';
import { ReturnBatchService } from './return-batch-service';
import { createOneWindowWorkbook } from '../core/one-window/workbook';
import { mkdir, writeFile, lstat, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createHousingRentalPlugin, HousingRentalClient } from '../plugins/shenzhen-housing-rental';
import housingCatalog from '../plugins/shenzhen-housing-rental/matter-catalog.json';
import { HousingBindingService } from './housing-binding-service';
import { RentalIntakeService } from './rental-intake-service';
import { RentalIntakeSource } from './rental-intake-source';
import { createHousingTemplate } from '../core/housing-binding/workbook';
import { HOUSING_SYSTEM_ID, HOUSING_MATTER_ID } from '../core/housing-binding/types';
import { ReturnUploadQueue, type ReturnUploadState } from '../core/returns/upload-queue';
import { canonicalRecordQuery, localRecordQuerySystem, visibleRecordMatter } from './shenzhen-record-scope';
import { LocalEnrichmentQueue } from './local-enrichment-queue';
import { exportBatchContext } from './export-batch-context';
import { LocalMaintenanceService, backupBeforeVersionChange } from './local-maintenance';
import { SecureRentalDraftStore } from './rental-draft-store';
import { SupportService } from './support-service';
import { operationalLog } from './operational-log';
import type { AutomaticUpdateState } from '../core/updater/automatic';
import type { ClientInfo } from '../core/license/client-info';
import { QueryCheckpointStore } from '../core/query/checkpoints';
import { bindSessionCheckpoint, type SessionBoundCheckpoint } from './query-checkpoint-session';

const PRODUCT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAn2Th5TQoO3juKQte8Ai+
/C4t/Oa11amYGoiNxDe95TxgmlhPeBR5xHoS8937amVNiEPvx0bjk6b5801km1s9
/e0YuSQUE7UVQgYzbC2QEGlvfvw8ZUmJeAjje3lJJQ9jxKgRpiyF4SN7p70PbMBd
eEzjOLqEZKPqeTLTNhdbYu1Ag+Zc6NVWvkRqP8dMt4Iub64hCMib0p7GblJc3TB6
DfzpUlxRCKTnZ8INRft9TGV/3gBJQV28MvOa/NZsCXXqaS5XyWE7OIfkpx7LlAsx
96DO/x6UIIYToHY75p0lBaU1Xq7dHMVYt0yhXbw2KFbottcxlIZ/47vqSOBGHsrx
cu/nH92sN0tv+hWeQTG5A50Tu1/MDmHRiQzPg5gAsvqMmj5+QxEJROaLtL7k51Es
c/je/tkNQnVphb+BMM40jmA2xU7uNNfwc2Kf5EpwemttCUex7LBm3HUmnX+vmxQ4
b1oByVzE+8Uj5k4ApNg1P0JX3kxWn0qhcUFtRxsMO/nPAgMBAAE=
-----END PUBLIC KEY-----`;

const builtinModules = [
  { id: SHENZHEN_SYSTEM_ID, name: SHENZHEN_SYSTEM_NAME, version: SHENZHEN_VERSION,
    publisher: '数据融合助手', description: '经办业务列表与完整办理过程回流，按接收、受理或办结日期查询' },
  { id: housingCatalog.id, name: housingCatalog.clientName, version: housingCatalog.version,
    publisher: '数据融合助手', description: '根据受理编号、产权证与Excel房屋编码创建自动挂接任务' },
  { id: oneWindowCatalog.id, name: oneWindowCatalog.clientName, version: oneWindowCatalog.version,
    publisher: '数据融合助手', description: '城管事项完整业务详情回流、定时采集与推送后台' },
  {
    id: FOOD_DRUG_SYSTEM_ID, name: FOOD_DRUG_SYSTEM_NAME, version: FOOD_DRUG_VERSION, publisher: '数据融合助手',
    description: '食品生产和第三类医疗器械经营许可回流及双公示导出',
  },
  {
    id: EQUIPMENT_SYSTEM_ID, name: EQUIPMENT_SYSTEM_NAME, version: EQUIPMENT_VERSION, publisher: '数据融合助手',
    description: '特种设备使用登记、作业人员考核及双公示导出',
  },
  {
    id: HAZCHEM_SYSTEM_ID, name: HAZCHEM_SYSTEM_NAME, version: '0.1.0', publisher: '数据融合助手',
    description: '已办流程结束记录关联制证数据，生成省执法和南山双公示',
  },
  {
    id: 'market-access', name: '广东省市场准入系统', version: '1.0.0', publisher: '数据融合助手',
    description: '市场准入业务办理查询与本地回流',
  },
  {
    id: 'government-info', name: '政务综合信息平台', version: '1.0.0', publisher: '数据融合助手',
    description: '双公示审批数据回流',
  },
  {
    id: 'transport-practitioner', name: '广东省道路运输从业人员管理服务平台', version: '0.1.0', publisher: '数据融合助手',
    description: '从业人员行政许可双公示数据回流',
  },
  {
    id: 'oversize-transport', name: '广东省交通运输厅大件运输许可系统', version: '0.1.0', publisher: '数据融合助手',
    description: '通过公路路政平台登录大件运输3.0，按办理日期回流惠州许可数据',
  },
  {
    id: 'online-car-permit', name: '惠州市网约车监管系统（车证）', version: '0.1.0', publisher: '数据融合助手',
    description: '网络预约出租汽车运输证双公示数据回流',
  },
  {
    id: 'guangdong-hrss', name: '广东省集中式人力资源和社会保障一体化门户系统', version: '0.1.0', publisher: '数据融合助手',
    description: '就业服务与补贴列表回流、本地业务台账及全屏数据看板',
  },
  ...catalogOnlySystems.map(({ id, name, version, description }) => ({ id, name, version, description, publisher: '数据融合助手' })),
];

interface PendingSyncPreview {
  systemId: string;
  matterId: string;
  createdAt: number;
  summary: SyncSummary<Record<string, unknown>>;
}

export interface SyncPreviewReceipt {
  previewId: string;
  total: number;
  inserted: number;
  updated: number;
  unchanged: number;
}

export class AppRuntime {
  readonly plugins = new DefaultPluginRegistry();
  tasks = new TaskEngine();
  private repository?: SqliteLocalRepository;
  practitionerNumbers?: PractitionerNumbers;
  private syncEngine?: DefaultLocalSyncEngine;
  private platformStore?: SqlitePlatformStore;
  private readonly exportService = new LocalExportService();
  private exportDirectory?: ApplicationExportDirectory;
  private updateService?: UpdateService;
  private credentialStore?: SecureCredentialStore;
  private appVersion = '0.0.0';
  private userDataPath = '';
  license?: LocalLicenseService;
  private readonly pendingPreviews = new Map<string, PendingSyncPreview>();
  private sessionRecovery?: SessionRecoveryService;
  private sessionStore?: SecureSessionStore;
  private shuttingDown = false;
  private licenseMonitor?: OnlineLicenseMonitor;
  private enterpriseService?: EnterpriseEnrichmentService;
  private healthPublicityService?: HealthPublicityService;
  private activeBusinessOperations = 0;
  private readonly businessDrainWaiters = new Set<() => void>();
  private readonly localEnrichment = new LocalEnrichmentQueue();
  private readonly recordListeners = new Set<(scope: { systemId: string; matterId: string }) => void>();
  private shutdownPromise?: Promise<void>;
  private updateInstallation = false;
  private hrssReturnTail: Promise<void> = Promise.resolve();
  private hrssReturnPending = 0;
  private oneWindowService?: OneWindowService;
  private housingBindingService?: HousingBindingService;
  private rentalIntakeService?: RentalIntakeService;
  private housingTemplate?: { file: string; directory: string };
  private returnBatchService?: ReturnBatchService;
  private returnUploads?: ReturnUploadQueue;
  private localMaintenance?: LocalMaintenanceService;
  private rentalDraftStore?: SecureRentalDraftStore;
  private supportService?: SupportService;
  private updateSnapshot?: () => AutomaticUpdateState;
  private checkpoints?: QueryCheckpointStore;
  private handlingCacheStore?: HandlingCacheStore;
  private windowAutoReturnService?: WindowAutoReturnService;
  windowAutoReturn(): WindowAutoReturnService {
    if (!this.windowAutoReturnService) throw new Error('自动回流模块尚未就绪');
    return this.windowAutoReturnService;
  }

  configureUpdateSnapshot(snapshot: () => AutomaticUpdateState): void { this.updateSnapshot = snapshot; }
  private clientInfo(): ClientInfo {
    const state = this.updateSnapshot?.();
    const status = state?.offline ? 'offline' : state?.status === 'installing' ? 'applying' : state?.status ?? 'idle';
    return { businessVersion: this.appVersion, shellVersion: businessBootstrapContext()?.shellVersion ?? this.appVersion,
      ...(process.platform === 'win32' || process.platform === 'linux' ? { platform: process.platform } : {}),
      ...(process.arch === 'x64' || process.arch === 'arm64' ? { arch: process.arch } : {}),
      updateState: status as ClientInfo['updateState'], ...(status === 'error' ? { updateErrorCode: 'UPDATE_CHECK_FAILED' as const } : {}) };
  }
  async maintenance(): Promise<LocalMaintenanceService> {
    if (!await this.currentGrant()) throw new Error('请先激活软件');
    if (this.shuttingDown || !this.localMaintenance) throw new Error('资料管理模块尚未就绪');
    return this.localMaintenance;
  }
  async stageDataRestore(id:string):Promise<void>{
    const maintenance=await this.maintenance();
    if(this.shuttingDown||this.updateInstallation||this.updateBusy())throw new Error('请等待查询、回流或导出完成后恢复');
    this.updateInstallation=true;
    try{await maintenance.stageRestore(id);}catch(error){this.updateInstallation=false;throw error;}
  }
  support(): SupportService {
    if (!this.supportService) throw new Error('故障反馈模块尚未就绪');
    return this.supportService;
  }

  returnBatches(): ReturnBatchService {
    if (!this.platformStore) throw new Error('回流任务模块未就绪');
    return this.returnBatchService ??= new ReturnBatchService({
      plugin: id => this.plugins.get(id),
      requireLicense: (id,matter) => this.requireLicense(id,matter),
      tasks: () => this.tasks,
      storedTasks: (id,batch) => this.platformStore!.returnBatchTasks(id,batch),
      storedTask: id => this.platformStore!.getTask(id),
      execute: (id,matter,context,query) => this.runOneClickReturn(id,matter,context,query),
      audit: (type,id,matter,task) => this.audit(type,id,matter,task),
    });
  }

  resumeReturnQueue(state: {systemId:string;status:string}): void {
    if (state.status==='authenticated') this.tasks.resumeSystem(state.systemId);
    this.windowAutoReturnService?.onSessionState(state.systemId, state.status);
    if (state.systemId === HOUSING_SYSTEM_ID) this.housingBindingService?.setAuthenticated(state.status === 'authenticated');
  }

  /** Each HRSS return owns its slot through query and commit; waiting cancellation never breaks the chain. */
  private async waitForHrssReturn(context: TaskContext): Promise<() => void> {
    if (context.signal.aborted) throw new Error('任务已取消');
    const previous = this.hrssReturnTail;
    let unlock!: () => void;
    const turn = new Promise<void>(resolve => { unlock = resolve; });
    this.hrssReturnTail = previous.then(() => turn);
    const waiting = this.hrssReturnPending++ > 0;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.hrssReturnPending--;
      unlock();
    };
    let removeAbortListener = () => {};
    try {
      if (waiting) context.report({ current: 0, message: '等待前一人社任务完成' });
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(new Error('任务已取消'));
        context.signal.addEventListener('abort', onAbort, { once: true });
        removeAbortListener = () => context.signal.removeEventListener('abort', onAbort);
        if (context.signal.aborted) onAbort();
        previous.then(resolve);
      });
      if (context.signal.aborted) throw new Error('任务已取消');
      return release;
    } catch (error) {
      release();
      throw error;
    } finally { removeAbortListener(); }
  }

  async businessOperation<T>(operation: () => Promise<T>): Promise<T> {
    if (this.updateInstallation || this.shuttingDown || this.localMaintenance?.isBusy()) throw new Error('应用正在保存资料，请稍后再操作');
    this.activeBusinessOperations++;
    try { return await operation(); } finally {
      if (--this.activeBusinessOperations === 0) {
        for (const resolve of this.businessDrainWaiters) resolve();
        this.businessDrainWaiters.clear();
      }
    }
  }
  updateBusy(): boolean {
    return this.localMaintenance?.isBusy() || this.businessBusy();
  }
  private businessBusy(): boolean { return this.activeBusinessOperations > 0 || this.tasks.list().some(task => ['queued', 'running'].includes(task.status) && task.type !== 'app-update'); }
  beginUpdateInstallation(): void {
    if (this.shuttingDown || this.updateInstallation || this.updateBusy()) throw new Error('请等待查询、回流或导出完成后更新');
    this.updateInstallation = true;
  }
  cancelUpdateInstallation(): void { if (!this.shuttingDown) this.updateInstallation = false; }

  async initialize(userDataPath: string, allowDevelopmentLicense: boolean, appVersion: string, exportDirectory?: string): Promise<void> {
    this.appVersion = appVersion;
    this.userDataPath = userDataPath;
    if (exportDirectory) this.exportDirectory = new ApplicationExportDirectory(exportDirectory);
    await backupBeforeVersionChange(userDataPath,appVersion);
    const database = new NodeSqliteDriver(join(userDataPath, 'data-fusion.sqlite'));
    const repository = new SqliteLocalRepository(database);
    await repository.initialize();
    this.repository = repository;
    this.syncEngine = new DefaultLocalSyncEngine(repository);
    this.practitionerNumbers = new PractitionerNumbers(database);
    await this.practitionerNumbers.initialize();
    this.platformStore = new SqlitePlatformStore(database);
    await this.platformStore.initialize();
    this.checkpoints = new QueryCheckpointStore(database);await this.checkpoints.initialize();
    this.handlingCacheStore = new HandlingCacheStore(database);await this.handlingCacheStore.initialize();
    this.healthPublicityService = new HealthPublicityService(database);
    await this.healthPublicityService.initialize();
    await this.platformStore.recoverInterruptedTasks();
    this.tasks = new TaskEngine(this.platformStore, (await this.platformStore.get()).taskConcurrency);
    loginTabController.configureSessionObserver(state => this.resumeReturnQueue(state));

    const backend = backendConfiguration(process.env, businessBootstrapContext()?.backend);
    this.license = new LocalLicenseService({
      storagePath: join(userDataPath, 'license.json'),
      publicKeyPem: releaseTrustedKey(PRODUCT_PUBLIC_KEY, process.env.DATA_FUSION_LICENSE_PUBLIC_KEY, allowDevelopmentLicense),
      activationEndpoint: backend.activationUrl,
      statusEndpoint: backend.statusUrl,
      allowDevelopmentLicense,
      clientInfo: () => this.clientInfo(),
    });
    await this.license.refreshOnline().catch((error) => console.warn('在线授权状态刷新失败，将使用本地签名授权', error));
    if (process.env.DATA_FUSION_DEPLOYMENT === 'huizhou-intranet') {
      this.returnUploads = new ReturnUploadQueue(database, backend.origin, () => this.license!.clientAuthorization());
      await this.returnUploads.initialize();
      this.returnUploads.start();
    }
    this.enterpriseService = new EnterpriseEnrichmentService(backend.enterpriseUrl,
      () => this.license!.enterpriseAuthorization(), fetch, backend.insecureHttpOrigin);
    this.updateService = new UpdateService(backend.updateUrl, releaseTrustedKey(PRODUCT_PUBLIC_KEY, process.env.DATA_FUSION_UPDATE_PUBLIC_KEY, allowDevelopmentLicense), runtimeUpdateTarget(process.platform, process.arch));
    this.credentialStore = new SecureCredentialStore(join(userDataPath, 'credentials.secure.json'));
    const sessionStore = new SecureSessionStore(join(userDataPath, 'sessions.secure.json'));
    this.sessionStore = sessionStore;
    configureGovernmentInfoSessionPersistence({
      load: () => sessionStore.get('government-info.lid'),
      save: (lid) => sessionStore.set('government-info.lid', lid),
      clear: () => sessionStore.delete('government-info.lid'),
    });
    const credentialBindings = [
      ['transport-practitioner', configurePractitionerCredentials],
      ['oversize-transport', configureOversizeTransportCredentials],
      ['online-car-permit', configureOnlineCarPermitCredentials],
    ] as const;
    for (const [systemId, configure] of credentialBindings) {
      const credentials = await this.credentialStore.get(systemId).catch((error) => { console.warn(`${systemId} 登录配置读取失败`, error); return null; });
      if (credentials) configure(credentials);
    }
    this.plugins.register(marketAccessPlugin);
    this.plugins.register(governmentInfoPlugin);
    this.plugins.register(transportPractitionerPlugin);
    this.plugins.register(oversizeTransportPlugin);
    this.plugins.register(onlineCarPermitPlugin);
    this.plugins.register(createGuangdongHrssPlugin());
    this.plugins.register(createShenzhenIntegratedPlugin());
    this.plugins.register(createShenzhenHazardousPlugin());
    this.plugins.register(createSpecialEquipmentPlugin());
    this.plugins.register(createFoodDrugPlugin());
    const housingClient = new HousingRentalClient();
    const housingPlugin = createHousingRentalPlugin({ client: housingClient });
    housingPlugin.workspaceMode = 'automation';
    this.plugins.register(housingPlugin);
    const oneWindowPlugin = createOneWindowPlugin();
    this.plugins.register(oneWindowPlugin);
    for (const definition of catalogOnlySystems) this.plugins.register(createCatalogOnlySystem(definition));
    const plugins = this.plugins.list();
    const sources = plugins.flatMap(({ id, loginPage }) => [
      ...(loginPage ? [{ partition: loginPage.partition, origins: sourceOrigins(loginPage) }] : []),
      ...publicationPlatformsForSystem(id).map(({ partition, allowedOrigin }) => ({ partition, origins: [allowedOrigin] })),
    ]);
    await installSourceCertificateVerifiers(sources, { ...HRSS_SOURCE_CERTIFICATE_TRUST, vault: sessionStore })
      .catch(() => console.warn('原系统公共证书复验配置未能完整加载，将继续使用内置浏览器的证书校验'));
    prepareBusinessBrowserSessions(sources.map(source => source.partition));
    await prepareHrssBrowserSession();
    for (const plugin of plugins) await plugin.initialize();
    this.sessionRecovery = new SessionRecoveryService(sessionStore);
    for (const plugin of this.plugins.list()) await this.sessionRecovery.register(plugin);
    loginTabController.configurePersistence({
      load: (id) => this.sessionRecovery!.storage(id),
      save: (id, value) => this.sessionRecovery!.saveStorage(id, value),
      forget: (id) => {
        const plugin = this.plugins.get(id);
        const awaitApiLogin = Boolean(plugin?.sessionRecovery?.apiCredentials || plugin?.loginPage?.browserAuth);
        return this.sessionRecovery!.forget(id, { awaitApiLogin });
      },
    });
    this.licenseMonitor = new OnlineLicenseMonitor(() => this.license!.refreshOnline());
    this.licenseMonitor.start();
    const uploader = new OneWindowUploader(backend.origin, () => this.license!.clientAuthorization());
    this.oneWindowService = new OneWindowService({ database, platformStore: this.platformStore,
      deliveryMode: this.returnUploads ? 'records' : 'workbook',
      recordUploadState: taskId => this.returnUploads!.batchState(taskId),
      retryRecords: async () => { await this.returnUploads!.retry(); },
      syncEngine: this.syncEngine, plugin: oneWindowPlugin, tasks: this.tasks,
      exportDirectory: this.exportDirectory?.directory ?? join(userDataPath, 'exports'),
      authorize: async (matterId, automatic, requireExport) => {
        const grant = await this.requireLicense(oneWindowCatalog.id, matterId);
        if (requireExport) assertFeatureLicensed(grant, 'export');
        if (automatic) assertFeatureLicensed(grant, 'auto-sync');
      },
      upload: (input, signal) => uploader.upload(input, signal),
      capture: (taskId, matterId, rows) => this.captureReturn(taskId, oneWindowCatalog.id, matterId, rows),
      businessOperation: operation => this.businessOperation(operation),
    });
    this.windowAutoReturnService = new WindowAutoReturnService({ database, plugin: id => this.plugins.get(id),
      authorize: id => this.requireLicense(id), tasks: () => this.tasks, batches: () => this.returnBatches(),
      storedTasks: (id, batch) => this.platformStore!.returnBatchTasks(id, batch),
      operation: work => this.businessOperation(work) });
    await this.windowAutoReturnService.initialize(); this.windowAutoReturnService.start();
    await this.oneWindowService.initialize();
    this.oneWindowService.start();
    this.housingBindingService = new HousingBindingService({ database, tasks: this.tasks, client: housingClient,
      authorize: () => this.requireLicense(HOUSING_SYSTEM_ID, HOUSING_MATTER_ID),
      session: () => housingPlugin.getSessionState({ force: true }) });
    await this.housingBindingService.initialize();
    this.rentalDraftStore = new SecureRentalDraftStore(join(userDataPath, 'rental-drafts.secure.json'));
    this.rentalIntakeService = new RentalIntakeService({ database, tasks: this.tasks, draftStore: this.rentalDraftStore,
      source: new RentalIntakeSource(() => loginTabController.getSourceContents(oneWindowCatalog.id)),
      authorize: matterId => this.requireLicense(oneWindowCatalog.id, matterId),
      session: () => oneWindowPlugin.getSessionState({ force: true }),
      businessOperation: operation => this.businessOperation(operation) });
    await this.rentalIntakeService.initialize();
    this.localMaintenance = new LocalMaintenanceService({userDataPath,exportDirectory:this.exportDirectory?.directory ?? join(userDataPath,'exports'),version:appVersion,database,
      busy:()=>this.businessBusy()||this.shuttingDown,authorize:async()=>{if(!await this.currentGrant())throw new Error('请先激活软件');}});
    await this.localMaintenance.initialize();this.localMaintenance.start();
    this.supportService = new SupportService({userDataPath,businessVersion:appVersion,shellVersion:businessBootstrapContext()?.shellVersion ?? appVersion,
      channel:businessBootstrapContext()?.channel ?? 'stable',operationalLog,context:async()=>{
        const status=await this.license?.getStatus();const device=status?.deviceId;
        return {licenseReference:status?.identity?.licenseId??status?.grant?.licenseId,
          deviceReference:device?device.slice(0,12)+'…'+device.slice(-8):undefined,
          recentTasks:(await this.taskPage({page:1,pageSize:30})).rows.map(({id,name,status,systemId,matterId,createdAt,finishedAt})=>({id,name,status,systemId,matterId,createdAt,finishedAt}))};}});
  }

  async restoreSourceTabs(window: BrowserWindow): Promise<void> {
    if (!this.sessionRecovery || this.shuttingDown || window.isDestroyed()) return;
    const initialActivity = loginTabController.activityVersion();
    const closeVersions = new Map(this.plugins.list().map((plugin) => [plugin.id, loginTabController.closeVersion(plugin.id)]));
    const grant = await this.currentGrant();
    if (!grant || grant.expiresAt <= Date.now()) return;
    const recovered = await this.sessionRecovery.recoverableSystems(grant.allowedSystems);
    const currentGrant = await this.currentGrant();
    if (this.shuttingDown || window.isDestroyed() || !currentGrant || currentGrant.expiresAt <= Date.now()) return;
    for (const id of recovered) {
      if (!currentGrant.allowedSystems.includes(id) || !this.sessionRecovery.canRestore(id)
        || loginTabController.closeVersion(id) !== closeVersions.get(id)) continue;
      const plugin = this.plugins.get(id);
      if (!plugin?.sessionRecovery) continue;
      // Do not interrupt a tab the user has already opened while validation was running.
      if (!loginTabController.state().tabs.some((tab) => tab.systemId === id)) {
        loginTabController.open(window, plugin, null, { url: plugin.sessionRecovery!.homeUrl(), background: true });
      }
    }
    const state = loginTabController.state();
    if (!window.isDestroyed() && loginTabController.activityVersion() === initialActivity
      && !state.activeSystemId && state.tabs.length && recovered.includes(state.tabs[0].systemId)) {
      loginTabController.activate(state.tabs[0].systemId);
    }
  }

  async forgetSession(systemId: string): Promise<void> { await this.sessionRecovery?.forget(systemId); }

  async housingBinding(): Promise<HousingBindingService> {
    await this.requireLicense(HOUSING_SYSTEM_ID, HOUSING_MATTER_ID);
    if (!this.housingBindingService) throw new Error('房屋自动绑定模块尚未就绪');
    return this.housingBindingService;
  }
  async rentalIntake(): Promise<RentalIntakeService> {
    await this.requireLicense(oneWindowCatalog.id);
    if (!this.rentalIntakeService) throw new Error('申请表受理模块尚未就绪');
    return this.rentalIntakeService;
  }
  async housingBindingTemplate(): Promise<{ fileName: string; directory: string }> {
    await this.housingBinding();
    const directory = this.exportDirectory?.directory ?? join(this.userDataPath, '导出文件');
    await mkdir(directory, { recursive: true });
    const fileName = `房屋编码导入模板-${randomUUID().slice(0, 8)}.xlsx`;
    await writeFile(join(directory, fileName), await createHousingTemplate(), { flag: 'wx' });
    this.housingTemplate = { file: join(directory, fileName), directory };
    return { fileName, directory };
  }
  async housingTemplateFolder(): Promise<{ file: string; directory: string }> {
    await this.housingBinding();
    const template = this.housingTemplate;
    if (!template) throw new Error('请先下载房屋编码模板');
    const info = await lstat(template.file);
    if (!info.isFile() || info.isSymbolicLink() || dirname(await realpath(template.file)) !== await realpath(template.directory)) throw new Error('模板已移动或位置无效，请重新下载');
    return template;
  }
  async oneWindow(): Promise<OneWindowService> {
    await this.requireLicense(oneWindowCatalog.id);
    if (!this.oneWindowService) throw new Error('一窗业务详情模块尚未就绪');
    return this.oneWindowService;
  }

  async currentGrant(): Promise<LicenseGrant | null> {
    return this.license?.getCurrent() ?? null;
  }

  async healthTool(): Promise<HealthPublicityService> {
    assertToolLicensed(await this.currentGrant(), 'health-publicity');
    if (!this.healthPublicityService) throw new Error('卫健局双公示工具尚未就绪');
    return this.healthPublicityService;
  }

  async backendStatus() {
    const origin = new URL(backendConfiguration(process.env, businessBootstrapContext()?.backend).activationUrl).origin;
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(5000) });
      const body = await response.json() as { status?: string };
      return { origin, connected: response.ok && body.status === 'ok', insecure: origin.startsWith('http:') };
    } catch { return { origin, connected: false, insecure: origin.startsWith('http:') }; }
  }

  async exportHealthDocuments(ids: string[], path?: string, confirm?: ConfirmExport) {
    const tool = await this.healthTool();
    assertFeatureLicensed(await this.currentGrant(), 'export');
    let records = await tool.records(ids);
    if (this.enterpriseService) {
      const enriched = await this.enterpriseService.enrich('health-publicity', 'word-to-publicity', records.map(record => record.data));
      await tool.applyEnterpriseResults(records, enriched);
      records = await tool.records(ids);
    }
    return this.exportRecords(records, 'xlsx', { businessName: '卫健局双公示工具' }, path, confirm);
  }

  private businessName(systemId: string, matterId: string): string {
    const plugin = this.plugins.get(systemId);
    return plugin?.matters.find(matter => matter.id === matterId)?.name ?? plugin?.name ?? matterId;
  }

  private async exportRecords(records: StoredRecord[], format: ExportFormat, identity: ExportIdentity, path?: string, confirm?: ConfirmExport, target?: GovernmentExportTarget, batchContext?: ExportBatchContext) {
    assertFeatureLicensed(await this.currentGrant(), 'export');
    if (records.some(record => record.systemId === oneWindowCatalog.id)) {
      if (records.some(record => record.systemId !== oneWindowCatalog.id) || target || format !== 'xlsx') throw new Error('一窗业务详情请单独导出为 Excel');
      const bytes = await createOneWindowWorkbook(records.map(record => record.data), { businessName: identity.businessName,
        startDate: typeof identity.startDate === 'string' ? identity.startDate : undefined,
        endDate: typeof identity.endDate === 'string' ? identity.endDate : undefined });
      const writer = async (destination: string) => {
        await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
        return { path: destination, rowCount: records.length, createdAt: Date.now() };
      };
      if (path) return writer(path);
      if (!this.exportDirectory) throw new Error('固定导出目录尚未就绪');
      return this.exportDirectory.export(records, { ...identity, kind: 'list-ledger' }, 'xlsx', writer);
    }
    assertGovernmentExportTarget(target, format, records.map(record => record.systemId));
    if (target) identity = { ...identity, businessName: `${GOVERNMENT_EXPORT_LABELS[target]}-${identity.businessName}` };
    const columnScopes = records.length ? records : batchContext?.matterId ? [{ systemId: batchContext.systemId, matterId: batchContext.matterId }] : [];
    const isHrss = columnScopes.some(record => record.systemId === 'guangdong-hrss' || record.systemId === SHENZHEN_SYSTEM_ID);
    const listColumns = isHrss ? [...new Map(columnScopes.flatMap(record =>
      this.plugins.get(record.systemId)?.matters.find(matter => matter.id === record.matterId)?.listColumns ?? []).map(column => [column.key, column])).values()] : undefined;
    if (isHrss) identity = { ...identity, kind: 'list-ledger' };
    if (path) return this.exportService.export(path, format, records, confirm, listColumns, target, batchContext);
    if (!this.exportDirectory) throw new Error('固定导出目录尚未就绪，请重新启动应用');
    let confirmed: boolean | undefined;
    const confirmOnce: ConfirmExport | undefined = confirm ? async (validation, targetFormat) => {
      if (confirmed === undefined) confirmed = await confirm(validation, targetFormat);
      return confirmed;
    } : undefined;
    return this.exportDirectory.export(records, identity, format, destination => this.exportService.export(destination, format, records, confirmOnce, listColumns, target, batchContext));
  }

  async exportFolder(path: unknown): Promise<string> {
    if (!this.exportDirectory) throw new Error('固定导出目录尚未就绪');
    return this.exportDirectory.folderForExport(path);
  }

  async requireLicense(systemId: string, matterId?: string): Promise<LicenseGrant> {
    const grant = await this.currentGrant();
    assertSystemLicensed(grant, systemId, matterId);
    return grant!;
  }

  async listPractitionerNumbers(year: number): Promise<PractitionerNumberConfig[]> {
    const systemId = 'transport-practitioner';
    const grant = await this.requireLicense(systemId);
    if (!this.practitionerNumbers) throw new Error('编号模块未就绪');
    const configs = await this.practitionerNumbers.list(year, grant.allowedMatters?.[systemId]);
    const latest = (await this.requireLicense(systemId)).allowedMatters?.[systemId];
    return latest ? configs.filter(config => latest.includes(config.matterId)) : configs;
  }

  async savePractitionerNumber(config: PractitionerNumberConfig): Promise<void> {
    const numbers = this.practitionerNumbers;
    if (!numbers || !this.platformStore) throw new Error('编号模块未就绪');
    await this.platformStore.transaction(async () => {
      await this.requireLicense('transport-practitioner', config.matterId);
      await numbers.save(config);
    });
  }

  async hrssDashboard() {
    const systemId = 'guangdong-hrss';
    const grant = await this.requireLicense(systemId);
    if (!this.platformStore) throw new Error('本地人社台账尚未就绪');
    const allowed = grant.allowedMatters?.[systemId];
    const matters = this.plugins.get(systemId)!.matters.filter(matter => isHrssHumanResourcesMatter(matter.id) && (!allowed || allowed.includes(matter.id)));
    const matterIds = matters.map(matter => matter.id);
    const snapshot = await this.platformStore.successfulSnapshots(systemId,
      matters.filter(matter => matter.queryAvailable !== false).map(matter => matter.id));
    const latestGrant = await this.requireLicense(systemId);
    for (const matterId of matterIds) assertSystemLicensed(latestGrant, systemId, matterId);
    return buildHrssDashboard({ allowedMatterIds: matterIds, records: snapshot.records,
      tasks: snapshot.tasks.map(task => ({ ...task, matterId: task.matterId! })) });
  }

  private workloadService() {
    if (!this.platformStore) throw new Error('本地窗口办件台账尚未就绪');
    const store = this.platformStore;
    return new WindowWorkloadService({ grant: () => this.currentGrant(),
      matters: systemId => this.plugins.get(systemId)?.matters ?? [],
      read: scopes => store.windowWorkloadSnapshot(scopes) });
  }

  async windowWorkload(filters?: unknown) { return this.workloadService().preview(filters); }
  async windowWorkloadAccess() { return this.workloadService().access(); }

  async exportWindowWorkload(filters: unknown) {
    const grant = await this.currentGrant();
    assertFeatureLicensed(grant, 'export');
    const data = await this.workloadService().full(filters);
    if (!this.exportDirectory) throw new Error('固定导出目录尚未就绪');
    return this.exportDirectory.export([], { kind: 'list-ledger', businessName: '窗口人员办件统计',
      startDate: data.filters.startDate, endDate: data.filters.endDate }, 'xlsx', async destination => {
      const bytes = await createWindowWorkloadWorkbook(data);
      const latest = await this.currentGrant();
      assertFeatureLicensed(latest, 'export');
      if (!latest || latest.expiresAt <= Date.now() || windowWorkloadPermissionKey(latest) !== windowWorkloadPermissionKey(grant!)) {
        throw new Error('LICENSE_SCOPE_CHANGED: 授权已变化，请刷新后重新导出');
      }
      await writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
      return { path: destination, rowCount: data.cases.length, caseCount: data.cases.length,
        eventCount: data.events.length, createdAt: Date.now() };
    });
  }

  async audit(type: AuditEventType, systemId?: string, matterId?: string, taskId?: string, metadata?: Record<string, unknown>): Promise<void> {
    await this.platformStore?.append({ id: globalThis.crypto.randomUUID(), type, systemId, matterId, taskId, metadata, createdAt: Date.now() });
  }

  async listLocalRecords(query: LocalRecordQuery) {
    if (!this.platformStore) throw new Error('本地数据模块未就绪');
    const grant = await this.currentGrant();
    if (!grant || grant.expiresAt <= Date.now()) throw new Error('请先激活软件');
    const selectedSystem = localRecordQuerySystem(query);
    if (selectedSystem) await this.requireLicense(selectedSystem, query.matterId);
    const result = await this.platformStore.listRecords(canonicalRecordQuery(query, grant));
    const visibleRows = result.rows.map(row => visibleRecordMatter(row, query, grant));
    for (const matter of new Set(visibleRows.filter(row => row.systemId === SHENZHEN_SYSTEM_ID).map(row => row.matterId))) {
      await this.requireLicense(SHENZHEN_SYSTEM_ID, matter);
    }
    this.scheduleLocalEnrichment(result.rows, true);
    return { ...result, rows: visibleRows };
  }

  private notifyRecordsChanged(systemId: string, matterId: string): void {
    for (const listener of this.recordListeners) { try { listener({ systemId, matterId }); } catch { console.warn('本地数据刷新通知暂未送达'); } }
  }
  onRecordsChanged(listener: (scope: { systemId: string; matterId: string }) => void): () => void {
    this.recordListeners.add(listener);
    return () => { this.recordListeners.delete(listener); };
  }

  private scheduleLocalEnrichment(records: Array<{ systemId: string; matterId: string; recordKey: string; data: Record<string, unknown> }>, ledger: boolean): void {
    if (this.shuttingDown || !this.enterpriseService) return;
    const eligible = records.filter(row => enterpriseInput(row.systemId, row.data));
    if (!eligible.length) return;
    const key = JSON.stringify([ledger, ...eligible.map(row => [row.systemId, row.matterId, row.recordKey])]);
    // The renderer's first response is a stable snapshot, even if the lookup finishes immediately.
    const snapshot = structuredClone(eligible);
    this.localEnrichment.schedule(key, async signal => {
      for (const row of new Map(snapshot.map(row => [`${row.systemId}:${row.matterId}`, row])).values()) {
        if (signal.aborted) return;
        await this.requireLicense(row.systemId, row.matterId);
      }
      await this.refreshEnterpriseRecords(snapshot, ledger, signal);
    });
  }

  private async refreshEnterpriseRecords<T extends { systemId: string; matterId: string; recordKey: string; data: Record<string, unknown> }>(records: T[], readLatestLedger = false, signal?: AbortSignal): Promise<void> {
    if (!this.enterpriseService || !this.platformStore) return;
    const groups = new Map<string, T[]>();
    for (const row of records) {
      const key = `${row.systemId}:${row.matterId}`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    for (const rows of groups.values()) {
      if (signal?.aborted) return;
      const { systemId, matterId } = rows[0];
      if (systemId === 'guangdong-hrss' || systemId === SHENZHEN_SYSTEM_ID || systemId === oneWindowCatalog.id) continue;
      const enriched = await this.enterpriseService.enrich(systemId, matterId, rows.map(row => row.data), signal);
      if (signal?.aborted) return;
      if (signal) await this.requireLicense(systemId, matterId);
      if (signal?.aborted) return;
      let changed = false;
      const matter = this.plugins.get(systemId)?.matters.find(item => item.id === matterId);
      for (let i = 0; i < rows.length; i++) {
        if (JSON.stringify(rows[i].data) === JSON.stringify(enriched[i])) continue;
        if (matter && buildRecordKey(enriched[i], matter.uniqueKey) !== rows[i].recordKey) continue;
        await this.platformStore.applyEnterpriseEnrichment(systemId, matterId, rows[i].recordKey, rows[i].data, enriched[i]);
        changed = true;
        rows[i].data = readLatestLedger
          ? (await this.repository?.find(systemId, matterId, rows[i].recordKey))?.data ?? enriched[i]
          : enriched[i];
      }
      if (changed) for (const listener of this.recordListeners) {
        try { listener({ systemId, matterId }); } catch { /* A closed renderer must not fail an export. */ }
      }
    }
  }

  async exportLocalRecords(query: LocalRecordQuery, path: string | undefined, format: ExportFormat, confirm?: ConfirmExport, target?: GovernmentExportTarget) {
    const grant = await this.currentGrant();
    assertFeatureLicensed(grant, 'export');
    if (target) assertGovernmentExportTarget(target, format, [query.systemId ?? '']);
    if (!this.platformStore) throw new Error('本地数据模块未就绪');
    const selectedSystem = localRecordQuerySystem(query);
    if (selectedSystem) await this.requireLicense(selectedSystem, query.matterId);
    let records = (await this.platformStore.recordsForExport(canonicalRecordQuery(query, grant!)))
      .map(row => visibleRecordMatter(row, query, grant!));
    if (records.length === 0) throw new Error('当前筛选条件没有可导出的数据');
    const matters = new Map(records.map(record => [`${record.systemId}:${record.matterId}`, record]));
    for (const record of matters.values()) await this.requireLicense(record.systemId, record.matterId);
    await this.refreshEnterpriseRecords(records);
    if (this.enterpriseService) {
      records = (await this.platformStore.recordsForExport(canonicalRecordQuery(query, grant!)))
        .map(row => visibleRecordMatter(row, query, grant!));
      for (const record of new Map(records.map(row => [`${row.systemId}:${row.matterId}`, row])).values()) await this.requireLicense(record.systemId, record.matterId);
      if (!records.length) throw new Error('当前筛选条件没有可导出的数据');
    }
    const names = [...new Set([...matters.values()].map(record => this.businessName(record.systemId, record.matterId)))];
    return this.exportRecords(records, format, { businessName: names.length > 3 ? `${names.slice(0, 3).join('、')}等${names.length}项业务` : names.join('、') }, path, confirm, target);
  }

  async listRecordVersions(systemId: string, matterId: string, recordKey: string) {
    await this.requireLicense(systemId, matterId);
    if (!this.repository) throw new Error('本地数据模块未就绪');
    const versions = await this.repository.listVersions(systemId, shenzhenRecordMatterId(systemId, matterId), recordKey);
    return versions.map(version => version.matterId === matterId ? version : { ...version, matterId });
  }

  async updateLocalRecord(systemId: string, matterId: string, recordKey: string, data: Record<string, unknown>) {
    await this.requireLicense(systemId, matterId);
    if (systemId === oneWindowCatalog.id) throw new Error('一窗业务台账只读，请重新回流更新源系统数据');
    if (systemId === 'guangdong-hrss') throw new Error('人社列表台账只读，请重新回流更新源系统数据');
    if (systemId === SHENZHEN_SYSTEM_ID) throw new Error('深圳一体化办件台账只读，请重新回流更新源系统数据');
    const matter = this.plugins.get(systemId)?.matters.find((item) => item.id === matterId);
    if (!matter || !this.platformStore) throw new Error('业务事项数据模块未就绪');
    const newRecordKey = buildRecordKey(data, matter.uniqueKey);
    const updated = await this.platformStore.updateRecord(systemId, matterId, recordKey, newRecordKey, data);
    await this.audit('record.updated', systemId, matterId, undefined, { oldRecordKey: recordKey, newRecordKey });
    return updated;
  }

  async taskPage(query: TaskHistoryQuery) {
    if (!this.platformStore) throw new Error('任务模块未就绪');
    const grant = await this.currentGrant();
    if (query.systemId) assertSystemLicensed(grant, query.systemId, query.matterId);
    if (!grant || grant.expiresAt <= Date.now()) return { rows: [], total: 0 };
    const scopes = grant.allowedSystems.map(systemId => ({ systemId, matterIds: grant.allowedMatters?.[systemId] }));
    return this.platformStore.taskPage(query, scopes);
  }

  async cancelTask(id: string) {
    const task = this.tasks.get(id);
    if (!task?.systemId || !task.matterId) return false;
    await this.requireLicense(task.systemId, task.matterId);
    return this.tasks.cancel(id);
  }

  async listTaskOutput(taskId: string, page?: number, pageSize?: number, keyword?: string) {
    if (!this.platformStore) throw new Error('任务结果模块未就绪');
    const task = await this.platformStore.getTask(taskId);
    if (task?.type !== 'data-return' || !task.systemId || !task.matterId) throw new Error('回流批次不存在');
    await this.requireLicense(task.systemId, task.matterId);
    const result = await this.platformStore.listTaskOutput(taskId, page, pageSize, keyword);
    this.scheduleLocalEnrichment(result.rows, false);
    return result;
  }

  async exportTaskOutput(taskId: string, path?: string, keyword?: string, confirm?: ConfirmExport, target?: GovernmentExportTarget) {
    assertFeatureLicensed(await this.currentGrant(), 'export');
    if (!this.platformStore) throw new Error('任务结果模块未就绪');
    const task = await this.platformStore.getTask(taskId);
    if (task?.type !== 'data-return' || !task.systemId || !task.matterId) throw new Error('回流批次不存在');
    assertGovernmentExportTarget(target, 'xlsx', [task.systemId]);
    await this.requireLicense(task.systemId, task.matterId);
    const rows = await this.platformStore.taskRowsForExport(taskId, keyword);
    const batchContext = exportBatchContext(task, this.businessName(task.systemId, task.matterId));
    if (batchContext) Object.assign(batchContext, await this.platformStore.taskOutputCompleteness(taskId));
    let records: StoredRecord[] = rows.map(row => ({
      systemId: row.systemId, matterId: row.matterId, recordKey: row.recordKey, data: row.data,
      firstSeenAt: task.createdAt, updatedAt: task.finishedAt ?? task.createdAt,
    }));
    if (records.length === 0 && !(batchContext && (batchContext.skippedRequests ?? 0) > 0)) throw new Error('当前批次没有可导出的数据');
    if (this.enterpriseService && !['guangdong-hrss', oneWindowCatalog.id].includes(task.systemId)) {
      const enriched = await this.enterpriseService.enrich(task.systemId, task.matterId, records.map(row => row.data));
      for (let i = 0; i < records.length; i++) {
        await this.platformStore.applyEnterpriseEnrichment(task.systemId, task.matterId, records[i].recordKey, records[i].data, enriched[i]);
      }
      // A compare-and-set can reject an obsolete response after a newer edit/enrichment.
      // Export the saved batch, never the uncommitted response from the provider.
      await this.requireLicense(task.systemId, task.matterId);
      records = (await this.platformStore.taskRowsForExport(taskId, keyword)).map(row => ({
        ...row, firstSeenAt: task.createdAt, updatedAt: task.finishedAt ?? task.createdAt,
      }));
    }
    return this.exportRecords(records, 'xlsx', {
      businessName: this.businessName(task.systemId, task.matterId),
      startDate: task.details?.dateFilterStatus === 'pending' ? undefined : task.details?.startDate,
      endDate: task.details?.dateFilterStatus === 'pending' ? undefined : task.details?.endDate,
    }, path, confirm, target, batchContext);
  }

  async runOneClickReturn(systemId: string, matterId: string, context: TaskContext, requestedContext?: QueryContext) {
    const plugin = this.plugins.get(systemId);
    const matter = plugin?.matters.find((item) => item.id === matterId);
    await this.requireLicense(systemId, matterId);
    if (!plugin || !matter || !this.syncEngine || !this.platformStore) throw new Error('数据回流模块未就绪');
    assertMatterQueryAvailable(matter);
    if (matter.executionMode !== 'one-click-return' || !matter.createDefaultContext) throw new Error('该业务事项不支持一键回流');
    requireAuthenticatedSession(await plugin.getSessionState());
    await plugin.auth.getSessionForRequest();

    if (systemId !== 'guangdong-hrss') context.report({ current: 1, total: 4, message: '正在从业务系统提取数据' });
    const defaults = matter.createDefaultContext();
    const queryContext: QueryContext = requestedContext
      ? { ...defaults, ...requestedContext, filters: { ...defaults.filters, ...requestedContext.filters } }
      : defaults;
    let checkpoint: SessionBoundCheckpoint | undefined;
    let handlingCache: ReturnType<HandlingCacheStore['bind']>;
    const bindCheckpoint = async () => {
      checkpoint = this.checkpoints && plugin.sessionRecovery
        ? await bindSessionCheckpoint(this.checkpoints, { taskId: context.taskId, resumeTaskId: queryContext.resumeFromTaskId,
          systemId, matterId, filters: queryContext.filters, snapshot: () => plugin.sessionRecovery!.snapshot() }) : undefined;
      if (checkpoint) queryContext.checkpoint = checkpoint;
      if ((systemId === SHENZHEN_SYSTEM_ID || systemId === 'guangdong-hrss' && isHrssStreetMatter(matterId)) && plugin.sessionRecovery?.handlingCacheScope) {
        handlingCache = this.handlingCacheStore?.bind(systemId, shenzhenRecordMatterId(systemId, matterId), () => plugin.sessionRecovery!.handlingCacheScope!());
        queryContext.handlingCache = handlingCache;
      }
    };
    if (systemId === 'guangdong-hrss') {
      const release = await this.waitForHrssReturn(context);
      try {
        await this.requireLicense(systemId, matterId);
        if (context.signal.aborted) throw new Error('任务已取消');
        requireAuthenticatedSession(await plugin.getSessionState());
        await plugin.auth.getSessionForRequest();
        if (context.signal.aborted) throw new Error('任务已取消');
        await matter.prepareQuery?.({ ...queryContext, signal: context.signal });
        if (context.signal.aborted) throw new Error('任务已取消');
        await bindCheckpoint();
        context.report({ current: 1, total: 4, message: '正在从业务系统提取数据' });
        let queryCompletionMessage: string | undefined;
        const result = await matter.query({ ...queryContext, signal: context.signal, onProgress: progress => {
          if (progress.message) queryCompletionMessage = progress.message;
          context.report(progress);
        } });
        if (context.signal.aborted) throw new Error('任务已取消');
        await checkpoint?.assertCurrent();
        handlingCache?.assertCurrent();
        const skippedRequests = Number.isSafeInteger(result.skippedRequestCount) && result.skippedRequestCount! > 0
          ? result.skippedRequestCount! : 0;
        const skippedRecords = Number.isSafeInteger(result.skippedRecordCount) && result.skippedRecordCount! > 0
          ? result.skippedRecordCount! : 0;
        const partial = skippedRequests > 0 || skippedRecords > 0 || Boolean(result.collectionRanges?.some(range => range.partial));
        const outcome = { ...(skippedRequests ? { skippedRequests } : {}), ...(skippedRecords ? { skippedRecords } : {}),
          ...(partial ? { partial: true } : {}), ...(result.collectionRanges ? { collectionRanges: result.collectionRanges } : {}) };
        await this.requireLicense(systemId, matterId);
        const summary = await this.platformStore.transaction(async () => {
          if (context.signal.aborted) throw new Error('任务已取消');
          await checkpoint?.assertCurrent();
          handlingCache?.assertCurrent();
          const rows = hrssStreetSubsidyBusType(matterId)
            ? canonicalHrssSubsidyRows(result.rows, await this.platformStore!.recordsForExport({ systemId, matterId })) : result.rows;
          const summary = await this.syncEngine!.preview(systemId, matterId, matter.uniqueKey, rows);
          context.report({ current: 0, total: summary.total, ...outcome,
            message: partial ? '正在保存已获取的数据，少量缺项已跳过' : '正在保存回流数据' });
          await this.syncEngine!.commit(systemId, matterId, summary);
          await handlingCache?.save(result.rows);
          await this.platformStore!.replaceTaskOutput(context.taskId, systemId, matterId,
            summary.changes.map(change => ({ recordKey: change.key, data: change.current })));
          await this.captureReturn(context.taskId, systemId, matterId, summary.changes.map(change => ({ recordKey: change.key, data: change.current })));
          if (context.signal.aborted) throw new Error('任务已取消');
          return summary;
        });
        this.notifyRecordsChanged(systemId, matterId);
        void this.returnUploads?.flush();
        if (!partial) await checkpoint?.clear();
        let completion = queryCompletionMessage ?? `回流完成，已保存 ${summary.total} 条`;
        if (partial && !/缺项|跳过/.test(completion)) {
          completion += `；有缺项已跳过，成功获取的数据已保留`;
        }
        context.report({ current: summary.total, total: summary.total, recordCount: summary.total, ...outcome, message: completion });
        return { total: summary.total, inserted: summary.inserted, updated: summary.updated, unchanged: summary.unchanged,
          ...outcome };
      } finally { release(); }
    }
    await bindCheckpoint();
    const result = await matter.query({ ...queryContext, signal: context.signal, onProgress: context.report });
    if (context.signal.aborted) throw new Error('任务已取消');
    await checkpoint?.assertCurrent();
    handlingCache?.assertCurrent();
    const storageMatterId = shenzhenRecordMatterId(systemId, matterId);

    const localRows: Record<string, unknown>[] = [];
    for (const row of result.rows) {
      if (context.signal.aborted) throw new Error('任务已取消');
      if (systemId === SHENZHEN_SYSTEM_ID || !enterpriseInput(systemId, row) || !this.repository) { localRows.push(row); continue; }
      const previous = await this.repository.find(systemId, matterId, buildRecordKey(row, matter.uniqueKey));
      let reused = previous ? mergeEnterpriseRecord(systemId, row, previous.data) : row;
      // A matching local traffic record may also contain manually verified fields.
      // Fill blanks only; never let older local data replace a fresh source value.
      if (previous && ['oversize-transport', 'online-car-permit'].includes(systemId)
        && String(row.xkXdrMc ?? '').trim() === String(previous.data.xkXdrMc ?? '').trim()
        && (!String(row.xkXdrShxym ?? '').trim() || !String(previous.data.xkXdrShxym ?? '').trim()
          || row.xkXdrShxym === previous.data.xkXdrShxym)) {
        reused = { ...reused };
        for (const key of ['xkFrdb', 'xkXdrShxym']) {
          if (!String(reused[key] ?? '').trim() && String(previous.data[key] ?? '').trim()) reused[key] = previous.data[key];
        }
      }
      localRows.push(reused);
    }
    const enterpriseCandidates = systemId === SHENZHEN_SYSTEM_ID ? 0 : localRows.filter(row => enterpriseInput(systemId, row)).length;
    context.report({ current: 2, total: 4, message: enterpriseCandidates
      ? `已提取 ${result.rows.length} 条，正在补充 ${enterpriseCandidates} 条缺失的企业法人或信用代码`
      : `已提取 ${result.rows.length} 条，正在去重比对` });
    const enriched = this.enterpriseService && systemId !== SHENZHEN_SYSTEM_ID ? await this.enterpriseService.enrich(systemId, matterId, localRows, context.signal) : localRows;
    if (context.signal.aborted) throw new Error('任务已取消');
    context.report({ current: 3, total: 4, message: '正在保存本次回流数据' });
    const commitRows = async (numbered: Record<string, unknown>[]) => {
      const summary = await this.syncEngine!.preview(systemId, storageMatterId, matter.uniqueKey, numbered,
        (incoming, previous) => mergeEnterpriseRecord(systemId, matter.mergeRecord ? matter.mergeRecord(incoming, previous) : incoming, previous));
      if (context.signal.aborted) throw new Error('任务已取消');
      await checkpoint?.assertCurrent();
    handlingCache?.assertCurrent();
      await this.syncEngine!.commit(systemId, storageMatterId, summary);
      await handlingCache?.save(result.rows);
      await this.platformStore!.replaceTaskOutput(context.taskId, systemId, matterId,
        summary.changes.map(change => ({ recordKey: change.key, data: change.current })));
      await this.captureReturn(context.taskId, systemId, matterId, summary.changes.map(change => ({ recordKey: change.key, data: change.current })));
      if (context.signal.aborted) throw new Error('任务已取消');
      return summary;
    };
    const summary = await this.platformStore.transaction(async () => {
      await this.requireLicense(systemId, matterId);
      if (context.signal.aborted) throw new Error('任务已取消');
      if (systemId !== 'transport-practitioner') return commitRows(enriched);
      if (!this.practitionerNumbers) throw new Error('编号模块未就绪');
      return this.practitionerNumbers.withNumbers(matterId, enriched, commitRows);
    });
    this.notifyRecordsChanged(systemId, matterId);
    void this.returnUploads?.flush();
    await checkpoint?.clear();
    const undated = result.undatedExcludedCount;
    const warning = undated ? systemId === SHENZHEN_SYSTEM_ID
      ? `。另有 ${undated} 笔所选日期类型的时间无法确认，未纳入本批次，请在原系统核对。`
      : `。另有 ${undated} 条许可决定日期无法确认，未纳入本批次。可清空日期回流后核对。` : '';
    const incompleteHandlingCount = systemId === SHENZHEN_SYSTEM_ID ? result.rows.filter(row => row.handlingRecordStatus === 'failed').length : 0;
    const skippedRequests = systemId === SHENZHEN_SYSTEM_ID && Number.isSafeInteger(result.skippedRequestCount) && result.skippedRequestCount! > 0 ? result.skippedRequestCount! : 0;
    const gaps = { ...(incompleteHandlingCount || skippedRequests ? { partial: true } : {}),
      ...(incompleteHandlingCount ? { skippedRecords: incompleteHandlingCount } : {}), ...(skippedRequests ? { skippedRequests } : {}) };
    context.report({ current: 4, total: 4, recordCount: summary.total, ...gaps, message: `回流完成，共 ${summary.total} 条${incompleteHandlingCount ? `，办理过程待补齐${incompleteHandlingCount}笔` : ''}${warning}` });
    return {
      total: summary.total,
      inserted: summary.inserted,
      updated: summary.updated,
      unchanged: summary.unchanged,
      ...(undated ? { undatedExcludedCount: undated } : {}),
      ...(incompleteHandlingCount ? { partial: true, incompleteHandlingCount } : {}),
    };
  }

  async getSettings(): Promise<AppSettings> {
    if (!this.platformStore) throw new Error('设置模块未就绪');
    return this.platformStore.get();
  }

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    if (!this.platformStore) throw new Error('设置模块未就绪');
    const settings = await this.platformStore.update(patch);
    this.tasks.setConcurrency(settings.taskConcurrency);
    return settings;
  }

  async credentialStatus(systemId: string) {
    this.requireCredentialConfiguration(systemId);
    const credentials = await this.credentialStore?.get(systemId);
    return { configured: Boolean(credentials), account: credentials?.account ?? '' };
  }

  async credentialsForLogin(systemId: string) {
    this.requireCredentialConfiguration(systemId);
    return this.credentialStore?.get(systemId) ?? null;
  }

  private requireCredentialConfiguration(systemId: string): void {
    if (!this.plugins.get(systemId)?.supportsCredentialConfiguration) throw new Error('该业务系统暂不支持账号密码配置');
  }

  async saveCredentials(systemId: string, account: string, password: string) {
    this.requireCredentialConfiguration(systemId);
    if (!this.credentialStore) throw new Error('登录配置模块未就绪');
    const credentials = { account, password };
    await this.credentialStore.set(systemId, credentials);
    if (systemId === 'transport-practitioner') configurePractitionerCredentials(credentials);
    else if (systemId === 'oversize-transport') configureOversizeTransportCredentials(credentials);
    else if (systemId === 'online-car-permit') configureOnlineCarPermitCredentials(credentials);
    return { configured: true, account };
  }

  async listAudit() {
    return this.platformStore?.list() ?? [];
  }

  async listSystemModules() {
    const grant = await this.currentGrant();
    if (!grant || grant.expiresAt <= Date.now()) return [];
    return builtinModules.filter((module) => grant.allowedSystems.includes(module.id))
      .map((module) => ({ ...module, authorized: true }));
  }

  async listComponents(): Promise<ComponentSummary[]> {
    const grant = await this.currentGrant();
    if (!grant || grant.expiresAt <= Date.now()) return [];
    const systems: ComponentSummary[] = builtinModules.filter(module => grant.allowedSystems.includes(module.id)).map(module => {
      const plugin = this.plugins.get(module.id);
      return { ...module, kind: 'system', authorized: true, workspaceMode: plugin?.workspaceMode ?? 'standard',
        supportsCredentialConfiguration: Boolean(plugin?.supportsCredentialConfiguration) };
    });
    const tools: ComponentSummary[] = toolCatalog.filter(tool => grant.allowedTools?.includes(tool.id))
      .map(tool => ({ ...tool, kind: 'tool', publisher: '数据融合助手', authorized: true }));
    return [...systems, ...tools];
  }

  async checkUpdates() {
    if (!runtimeUpdateTarget(process.platform, process.arch)) return { configured: false, checkedAt: Date.now(), message: '当前系统或芯片架构暂不支持在线更新' };
    if (!this.updateService) throw new Error('更新模块未就绪');
    const grant = await this.currentGrant();
    if (!grant || grant.activationMode !== 'online' || !grant.allowAutoUpdate) {
      return { configured: false, checkedAt: Date.now(), message: '当前授权未开通在线更新，请联系管理员或手动安装新版' };
    }
    const authorization = await this.license!.clientAuthorization();
    if (!authorization) throw new Error('当前设备缺少签名授权凭据，请重新激活');
    const result = await this.updateService.check(
      this.appVersion,
      { licenseId: grant.licenseId, ...authorization },
    );
    await this.audit('update.checked', undefined, undefined, undefined, { app: result.app?.version });
    return result;
  }

  async downloadAppUpdate() {
    if (!this.updateService) throw new Error('更新模块未就绪');
    const check = await this.checkUpdates();
    if (!check.configured || !check.app) throw new Error(check.message ?? '当前没有可安装的新版本');
    return this.updateService.downloadApp(check.app, join(this.userDataPath, 'updates'));
  }

  async downloadUpdateArtifact(artifact: UpdateArtifact, progress: (value: DownloadProgress) => void, signal: AbortSignal): Promise<string> {
    if (!this.updateService) throw new Error('更新模块未就绪');
    return this.updateService.downloadApp(artifact, join(this.userDataPath, 'updates'), progress, signal);
  }
  async verifyUpdateArtifact(path: string, artifact: UpdateArtifact): Promise<void> {
    if (!this.updateService) throw new Error('更新模块未就绪');
    return this.updateService.verifyFile(path, artifact);
  }

  async createSyncPreview(
    systemId: string,
    matterId: string,
    rows: Record<string, unknown>[],
  ): Promise<SyncPreviewReceipt> {
    if (systemId === oneWindowCatalog.id) throw new Error('一窗业务详情请通过回流任务保存');
    if (systemId === 'guangdong-hrss') throw new Error('人社数据请通过列表回流任务保存');
    if (systemId === SHENZHEN_SYSTEM_ID) throw new Error('深圳一体化数据请通过列表回流任务保存');
    const plugin = this.plugins.get(systemId);
    const matter = plugin?.matters.find((item) => item.id === matterId);
    await this.requireLicense(systemId, matterId);
    if (!plugin || !matter || !this.syncEngine) throw new Error('同步模块未就绪');
    assertMatterQueryAvailable(matter);
    if ((await plugin.getSessionState()).status !== 'authenticated') throw new Error('请先登录该业务系统');

    const enriched = this.enterpriseService ? await this.enterpriseService.enrich(systemId, matterId, rows) : rows;
    const summary = await this.syncEngine.preview(systemId, matterId, matter.uniqueKey, enriched,
      (incoming, previous) => mergeEnterpriseRecord(systemId, matter.mergeRecord ? matter.mergeRecord(incoming, previous) : incoming, previous));
    const previewId = globalThis.crypto.randomUUID();
    this.removeExpiredPreviews();
    this.pendingPreviews.set(previewId, { systemId, matterId, summary, createdAt: Date.now() });
    return {
      previewId,
      total: summary.total,
      inserted: summary.inserted,
      updated: summary.updated,
      unchanged: summary.unchanged,
    };
  }

  syncPreviewScope(previewId: string) {
    this.removeExpiredPreviews();
    const pending = this.pendingPreviews.get(previewId);
    if (!pending) throw new Error('同步预览已失效，请重新预览');
    return { systemId: pending.systemId, matterId: pending.matterId };
  }

  async commitSyncPreview(previewId: string): Promise<Omit<SyncPreviewReceipt, 'previewId'>> {
    const { systemId, matterId } = this.syncPreviewScope(previewId);
    await this.requireLicense(systemId, matterId);
    this.removeExpiredPreviews();
    const pending = this.pendingPreviews.get(previewId);
    if (!pending || !this.syncEngine) throw new Error('同步预览已失效，请重新预览');
    this.pendingPreviews.delete(previewId);
    try {
      if (!this.platformStore) throw new Error('数据模块未就绪');
      await this.platformStore.transaction(async () => {
        await this.syncEngine!.commit(pending.systemId, pending.matterId, pending.summary);
        await this.captureReturn(previewId, pending.systemId, pending.matterId,
          pending.summary.changes.map(change => ({ recordKey: change.key, data: change.current })));
      });
    } catch (error) {
      this.pendingPreviews.set(previewId, pending);
      throw error;
    }
    const { total, inserted, updated, unchanged } = pending.summary;
    void this.returnUploads?.flush();
    return { total, inserted, updated, unchanged };
  }

  private async captureReturn(taskId: string, systemId: string, matterId: string, rows: Array<{ recordKey: string; data: Record<string, unknown> }>): Promise<void> {
    if (!this.returnUploads) return;
    const task = await this.platformStore?.getTask(taskId), finishedAt = Date.now();
    await this.returnUploads.capture({ clientBatchId: taskId, systemId, matterId,
      startedAt: task?.startedAt ?? task?.createdAt ?? finishedAt, finishedAt,
      rows: rows.map(row => ({ ...row, firstSeenAt: task?.createdAt ?? finishedAt, updatedAt: finishedAt })) });
  }

  async returnUploadState(): Promise<ReturnUploadState> {
    return this.returnUploads?.snapshot() ?? { enabled: false, pending: 0, completed: 0, blocked: 0, sending: false };
  }

  async retryReturnUploads(includeHistory = false): Promise<ReturnUploadState> {
    if (!this.returnUploads || !this.platformStore) throw new Error('此客户端未启用后台数据同步');
    if (includeHistory) {
      // History is explicit: only the currently licensed business scopes may be backfilled.
      let page = 1;
      for (;;) {
        const grant = await this.currentGrant();
        if (!grant || grant.expiresAt <= Date.now()) throw new Error('请刷新当前设备授权后补传');
        const scopes = grant.allowedSystems.map(systemId => ({ systemId, matterIds: grant.allowedMatters?.[systemId] }));
        const tasks = await this.platformStore.taskPage({ completedBatches: true, page, pageSize: 50 }, scopes);
        for (const task of tasks.rows) {
          if (!task.systemId || !task.matterId) continue;
          if (await this.returnUploads.hasCaptured(task.id)) continue;
          await this.requireLicense(task.systemId, task.matterId);
          const rows = await this.platformStore.taskRowsForExport(task.id);
          await this.captureReturn(task.id, task.systemId, task.matterId, rows);
        }
        if (page * 50 >= tasks.total) break;
        page++;
      }
    }
    return this.returnUploads.retry();
  }

  shutdown(): Promise<void> {
    return this.shutdownPromise ??= this.drainAndShutdown();
  }

  private async drainAndShutdown(): Promise<void> {
    this.shuttingDown = true;
    // Abort the queue before waiting for collectors that may be awaiting its HTTP work.
    const drains = [this.tasks.stop(), this.localEnrichment.stop(), this.returnUploads?.stop(),
      this.housingBindingService?.stop(), this.rentalIntakeService?.stop(), this.oneWindowService?.stop(), this.windowAutoReturnService?.stop(), this.licenseMonitor?.stop(), this.localMaintenance?.stop(),
      ...this.plugins.list().map(plugin => plugin.loginPage?.cancelBackgroundWork?.()),
      this.activeBusinessOperations > 0 ? new Promise<void>(resolve => this.businessDrainWaiters.add(resolve)) : undefined];
    // Even a failed final write must not short-circuit draining other work.
    const settled = await Promise.allSettled(drains);
    for (const flush of [
      () => loginTabController.flushSessionStorage(), () => this.credentialStore?.flush(),
      () => this.sessionRecovery?.flush(), () => this.sessionStore?.flush(), () => this.rentalDraftStore?.flush(), () => this.repository?.close(),
    ]) {
      try { await flush(); } catch (reason) { settled.push({ status: 'rejected', reason }); }
    }
    this.repository = undefined;
    this.syncEngine = undefined;
    this.platformStore = undefined;
    this.recordListeners.clear();
    if (settled.some(result => result.status === 'rejected')) throw new Error('部分后台任务未能正常保存，请检查退出日志');
  }

  private removeExpiredPreviews(): void {
    const cutoff = Date.now() - 5 * 60 * 1000;
    for (const [id, preview] of this.pendingPreviews) {
      if (preview.createdAt < cutoff) this.pendingPreviews.delete(id);
    }
  }
}

export const appRuntime = new AppRuntime();
