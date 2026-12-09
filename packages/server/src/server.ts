import { installAppPackage, type InstallAppPackageInput } from "@localapp/app-foundation/app-installer";
import { copyPostgresApplicationRows, postgresVerificationStore } from "./lib/postgres-verification.js";
import { createPostgresDeviceActionStore } from "@localapp/dsh-device-services/desktop-actions-db";
import { deleteAppObjects } from "./lib/s3-client.js";
import { copyPostgresPreviewContent } from "./lib/postgres-preview-content.js";
import { postgresAppBackups } from "./lib/postgres-app-backups.js";
import { postgresDevelopmentProjects } from "./lib/postgres-development-projects.js";
import { postgresTasks } from "./lib/postgres-tasks.js";
import { postgresWorkspaces } from "./lib/postgres-workspaces.js";
import { withAppDataMaintenance, withAppDataObjectWrite } from "@localapp/app-foundation/app-data-maintenance";
import { postgresArchiveSignature } from "./lib/postgres-archive-signature.js";
import { postgresAppActivationVerifier, postgresAppMigrationVerifier } from "./lib/postgres-app-install.js";
import { postgresCrdt } from "./lib/postgres-crdt.js";
import { postgresIssueContent } from "./lib/postgres-issue-content.js";
import { postgresIssueSavedViews } from "./lib/postgres-issue-saved-views.js";
import { postgresAgentSettings } from "./lib/agent-settings.js";
import { systemEnvironment } from "./lib/system-agent-environment.js";
import { PostgresApplications } from "./lib/postgres-apps.js";
import { PostgresAuthStore } from "./lib/postgres-auth.js";
import { PostgresAnalyticsStore } from "./lib/postgres-analytics.js";
import { PostgresFavoritesStore } from "./lib/postgres-favorites.js";
import { PostgresGroupsStore } from "./lib/postgres-groups.js";
import { withGroupMembershipResolver } from "@localapp/app-foundation/access-control";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { accountServices } from "./lib/meta-sqlite.js";
import { applicationStore } from "./lib/agent-app.js";
import { developmentClientResources } from "./lib/native-client-resources.js";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import cookie from "@fastify/cookie";
import * as path from "node:path";
import { storagePlugin } from "./plugins/storage.js";
import { verificationPlugin } from "./plugins/verification.js";
import { authPlugin, registerVersionCheck } from "./plugins/auth.js";
import { registerShadowSessions } from "./lib/shadow-session.js";
import { createBrowserSessionHost } from "./plugins/session.js";
import { createKeyRoutesHost } from "./routes/keys.js";
import { createApplicationUploadHost } from "./routes/upload.js";
import { createApplicationPagesHost } from "./routes/pages.js";
import { createApplicationEntryHost } from "./routes/serve.js";
import { createApplicationSchemaHost } from "./routes/schemas.js";
import { createAuthenticationHost } from "./routes/auth.js";
import { createOwnApplicationPagesHost, createProfileHost } from "./routes/profile.js";
import { createApplicationDataSettingsHost, createApplicationSettingsHost } from "./routes/app-settings.js";
import { createGroupRoutesHost } from "./routes/groups.js";
import { createAdministratorApplicationsHost, createAdministratorAccountsHost } from "./routes/admin.js";
import { adminAuth } from "./plugins/auth.js";
import { createPersonalPagesHost } from "./routes/my-serve.js";
import { PostgresSavedRepliesStore } from "./lib/postgres-saved-replies.js";
import { createIssueRoutesHost } from "./routes/issues.js";
import { createApplicationFavoritesHost } from "./routes/favorites.js";
import { createSubscriptionRoutesHost } from "./routes/subscribe.js";
import { PostgresSubscriptionStore } from "./lib/postgres-subscriptions.js";
import type { NotificationRecord } from "./lib/notifications-db.js";
import { PostgresInboxStore } from "./lib/postgres-inbox.js";
import { PostgresNotificationDeliveryStore } from "./lib/postgres-notification-delivery.js";
import { wsManager } from "./lib/ws-manager.js";
import { createApplicationInboxHost } from "./routes/inbox.js";
import { createWebSocketHost } from "./routes/ws.js";
import { createAgentRoutesHost } from "./routes/agent.js";
import { createLlmRoutesHost } from "./routes/llm.js";
import { createPlatformDataHost } from "./routes/platform-data.js";
import { createApplicationDatabaseHost } from "./routes/db.js";
import { desktopActionContribution } from "./routes/desktop-actions.js";
import { deviceActionContribution } from "./routes/device-actions.js";
import { createDeviceControlHost } from "./routes/device-control.js";
import { createVerificationHost } from "./routes/verification.js";
import { createSetupHost } from "./routes/setup.js";
import { listUsers, getDb, flushMetaDb, findUserById, validateApiKey } from "./lib/meta-sqlite.js";
import { SetupTokenStore } from "./lib/setup-token-store.js";
import { createServerConfigStore, type ServerConfigStore } from "./lib/server-config-store.js";
import { systemRoutes, type RestartController } from "./routes/system.js";
import { scheduledScriptRoutes } from "./routes/scheduled-scripts.js";
import { createBuildOperations } from "./lib/development/builds.js";
import { previewHost } from "./lib/development/previews.js";
import { createDevelopmentRoutesHost } from "./routes/development.js";
import { createApplicationInstallHost } from "./routes/apps.js";
import { MAX_APP_PACKAGE_BYTES } from "./lib/app-package.js";
import { createWorkspaceRoutesHost } from "./routes/workspaces.js";
import { createTaskRoutesHost } from "./routes/tasks.js";
import { createSyncTargetAuthentication } from "./routes/sync.js";
import { devToolkitContribution } from "./routes/dev.js";
import { PostgresSyncJobStore } from "./lib/postgres-sync-jobs.js";
import { PostgresPeerStore } from "./lib/postgres-peers.js";
import { PostgresDeviceNotificationSources } from "./lib/postgres-device-notification-sources.js";
import { createDeviceNotificationPersistence } from "./lib/device-notification-source-store.js";
import { createDeviceNotificationRoutesHost } from "./routes/device-notifications.js";
import type { Context as DshContext } from "@deepseek-ai/cordis" with { "resolution-mode": "import" };

export interface BuildServerOptions {
  env?: NodeJS.ProcessEnv;
  webRoot?: string;
  nativeClientRoot?: string;
  setupTokens?: SetupTokenStore;
  restartController?: RestartController;
  configStore?: ServerConfigStore;
  enableDevTools?: boolean;
  pluginCombination?: "multiuser" | "platform" | "full";
  agentUI?: boolean;
  synchronization?:boolean;
  collaboration?:boolean;
  deviceServices?:boolean;
  documents?: false | { root?: string };
}

export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  const env = options.env ?? process.env;
  const configStore = options.configStore ?? createServerConfigStore({ env });
  const config = await configStore.read();
  const { Context } = await import("@deepseek-ai/cordis");
  const { default: EmbeddedWebServer } = await import("@localapp/dsh-agent-runtime/native-server");
  const context = new Context();
  await context.plugin(EmbeddedWebServer, { host: "127.0.0.1", port: 0 });
  const carrier = context.webServer as InstanceType<typeof EmbeddedWebServer>;
  const app = Fastify({ ignoreTrailingSlash: true, maxParamLength: 1024,
    serverFactory: handler => carrier.createListener(handler),
  });
  app.decorate("config", config);
  try {
  await registerServerPluginsAndRoutes(app, {
    context,
    env,
    pluginCombination: options.pluginCombination ?? config.pluginCombination ?? "full",
    pluginCombinationControlled: options.pluginCombination !== undefined || Boolean(env.LOCALAPP_PLUGIN_COMBINATION),
    documents: options.documents ?? (config.documentsEnabled === false ? false : undefined),
    documentsControlled: options.documents !== undefined,
    agentUI: options.agentUI ?? env.LOCALAPP_AGENT_UI !== "0",
    synchronization:options.synchronization??env.LOCALAPP_APP_SYNC!=="0",
    collaboration:options.collaboration??env.LOCALAPP_COLLABORATION!=="0",
    deviceServices:options.deviceServices??env.LOCALAPP_DEVICE_SERVICES!=="0",
    webRoot: options.webRoot,
    remoteAppsFile: env.LOCALAPP_REMOTE_APPS_FILE,
    postgresAppsFile: env.LOCALAPP_POSTGRES_APPS_FILE,
    postgresPlatformUrlFile: env.LOCALAPP_POSTGRES_PLATFORM_URL_FILE,
    nativeClientRoot: options.nativeClientRoot ?? env.LOCALAPP_NATIVE_CLIENT_ROOT ?? path.resolve(__dirname, "../../../tmp/native-client-entry"),
    setupTokens: options.setupTokens ?? new SetupTokenStore(),
    configStore,
    restartController: options.restartController ?? { requestRestart: (exitCode) => process.exit(exitCode) },
    enableDevTools: options.enableDevTools ?? env.LOCALAPP_DEV_TOOLS === "1",
  });
  return app;
  } catch (error) {
    await app.close();
    await context.fiber.dispose();
    throw error;
  }
}

async function registerServerPluginsAndRoutes(
  app: FastifyInstance,
  options: {
    context: DshContext;
    env: NodeJS.ProcessEnv;
    remoteAppsFile?: string;
    postgresAppsFile?: string;
    postgresPlatformUrlFile?: string;
    webRoot?: string;
    nativeClientRoot?: string;
    setupTokens: SetupTokenStore;
    configStore: ServerConfigStore;
    restartController: RestartController;
    enableDevTools: boolean;
    pluginCombination: "multiuser" | "platform" | "full";
    pluginCombinationControlled: boolean;
    documents?: false | { root?: string };
    documentsControlled: boolean;
    agentUI?: boolean;
  synchronization?:boolean;
  collaboration?:boolean;
  deviceServices?:boolean;
  },
): Promise<void> {
  const { default: websocket } = await import("@fastify/websocket");
  // Close plugin streams and native connections before Fastify waits for sockets.
  app.addHook("preClose",()=>options.context.fiber.dispose());
  await app.register(websocket);
  const hasPlatform = options.pluginCombination !== "multiuser";
  const postgresApps = hasPlatform && options.postgresAppsFile
    ? await PostgresApplications.fromFile(options.postgresAppsFile)
    : undefined;
  if (postgresApps) app.addHook("onClose", () => postgresApps.close());
  const postgresPlatformUrl = options.postgresPlatformUrlFile
    ? (await readFile(options.postgresPlatformUrlFile, "utf8")).trim()
    : undefined;
  const postgresPlatformPool = postgresPlatformUrl
    ? new Pool({ connectionString: postgresPlatformUrl, max: 8, connectionTimeoutMillis: 5_000 })
    : undefined;
  const postgresIssuePool = postgresPlatformUrl && postgresApps
    ? new Pool({ connectionString: postgresApps.platformConnectionString(postgresPlatformUrl), max: 4, connectionTimeoutMillis: 5_000 })
    : undefined;
  if (postgresIssuePool) {
    postgresIssuePool.on("error", () => console.error("[localapp] PostgreSQL idle Issue connection failed"));
    app.addHook("onClose", () => postgresIssuePool.end());
  }
  if (postgresIssuePool && postgresApps && options.env.LOCALAPP_POSTGRES_PROVISIONING_KEY_FILE) {
    await postgresApps.enableProvisioning(postgresIssuePool,
      await readFile(options.env.LOCALAPP_POSTGRES_PROVISIONING_KEY_FILE));
  }
  const archiveSignature = postgresApps && options.env.LOCALAPP_POSTGRES_ARCHIVE_KEY_FILE
    ? postgresArchiveSignature(await readFile(options.env.LOCALAPP_POSTGRES_ARCHIVE_KEY_FILE)) : undefined;
  if (postgresPlatformPool) {
    postgresPlatformPool.on("error", () => console.error("[localapp] PostgreSQL idle platform connection failed"));
    app.addHook("onClose", () => postgresPlatformPool.end());
    await postgresPlatformPool.query("SELECT 1 FROM users LIMIT 1");
  }
  const postgresNotifications = postgresPlatformPool ? (() => {
    const delivery = new PostgresNotificationDeliveryStore(postgresPlatformPool);
    const subscriptions = new PostgresSubscriptionStore(postgresPlatformPool);
    return {
      inbox: new PostgresInboxStore(postgresPlatformPool),
      delivery,
      subscriptions,
      resolveRecipients: subscriptions.resolveRecipients.bind(subscriptions),
      async persistNotifications(records: NotificationRecord[]) {
        const committed = await delivery.commitNotificationBatch(records);
        for (const record of committed) {
          if (record.eligible) wsManager.sendToUser(record.userId, { type: "notify:notification", data: record.delivery });
        }
        return committed;
      },
    };
  })() : undefined;
  const agentSettingsPersistence = postgresPlatformPool ? postgresAgentSettings(postgresPlatformPool) : undefined;
  const postgresAuth = postgresPlatformPool ? new PostgresAuthStore(postgresPlatformPool) : undefined;
  const postgresDeviceActions = postgresPlatformPool && postgresAuth
    ? { store: createPostgresDeviceActionStore(postgresPlatformPool), auth: postgresAuth }
    : undefined;
  const isSetupRequired = async () => (postgresAuth ? await postgresAuth.countUsers() : listUsers(1, 1).total) === 0;
  app.decorate("isSetupRequired", isSetupRequired);
  const authenticateUser = (scope: FastifyInstance) => authPlugin(scope, postgresAuth);
  const authenticateAdministrator = (scope: FastifyInstance) => adminAuth(scope, postgresAuth);
  const authenticateCliRequest = async (scope: FastifyInstance) => {
    await authenticateUser(scope);
    registerVersionCheck(scope);
  };
  const postgresAnalytics = postgresPlatformPool ? new PostgresAnalyticsStore(postgresPlatformPool) : undefined;
  const postgresFavorites = postgresPlatformPool ? new PostgresFavoritesStore(postgresPlatformPool) : undefined;
  const postgresGroups = postgresPlatformPool ? new PostgresGroupsStore(postgresPlatformPool) : undefined;
  if (postgresGroups) {
    const isUserInAnyGroup = postgresGroups.isUserInAnyGroup.bind(postgresGroups);
    app.addHook("onRequest", (_request, _reply, done) => {
      withGroupMembershipResolver(isUserInAnyGroup, done);
    });
  }
  await app.register(storagePlugin, {
    schema: hasPlatform ? "platform" : "accounts",
    postgres: Boolean(postgresPlatformPool),
  });

  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: MAX_APP_PACKAGE_BYTES } });
  const { createPluginSuite } = await import("./lib/dsh-plugin-suite.mjs");
  const verifyAppMigrations = postgresIssuePool && postgresApps
    ? postgresAppMigrationVerifier(postgresIssuePool, postgresApps, options.env.LOCALAPP_POSTGRES_MIGRATION_APPROVALS_FILE) : undefined;
  const installSyncedApp = verifyAppMigrations && postgresApps
    ? (input: InstallAppPackageInput) => installAppPackage({
        ...input,
        // A peer copy without an existing PostgreSQL mapping still uses its SQLite data path.
        verifyPostgresMigrations: input.expectedName && postgresApps.hasApplication(input.ownerId, input.expectedName)
          ? verifyAppMigrations : undefined,
      })
    : undefined;
  const verifyAppActivation = postgresApps ? postgresAppActivationVerifier(postgresApps) : undefined;
  const postgresPreviewAvailable = postgresIssuePool && postgresApps && options.env.LOCALAPP_POSTGRES_PROVISIONING_KEY_FILE
    ? (await postgresIssuePool.query<{ available: boolean }>(
      "SELECT to_regprocedure('localapp_app_registry.provision_preview(text,text,text,text)') IS NOT NULL AS available",
    )).rows[0].available : false;
  const pluginContext = await createPluginSuite({
    context: options.context,
    combination: options.pluginCombination,
    agentUI: options.agentUI,
    synchronization:options.synchronization,collaboration:options.collaboration,deviceServices:options.deviceServices,
    documents: options.documents,
    multiuser: { capacity: 100, accountServices, systemEnvironment },
    platform: hasPlatform ? applicationStore(app.config.dataDir, postgresAnalytics && postgresGroups && postgresAuth
      ? { analytics: postgresAnalytics, groups: postgresGroups, auth: postgresAuth } : undefined) : undefined,
    development: options.pluginCombination === "full"
      ? { dataDir: app.config.dataDir, persistence: { database: getDb, flush: flushMetaDb },
          taskMetadata: postgresPlatformPool ? postgresTasks(postgresPlatformPool) : undefined,
          projectMetadata: postgresPlatformPool ? postgresDevelopmentProjects(postgresPlatformPool) : undefined,
          verifyPostgresMigrations: verifyAppMigrations }
      : undefined,
  });
  pluginContext.get("localappAgentUI")?.registerHttp(app);
  await pluginContext.localappMultiuser.registerBrowserSessions(app, createBrowserSessionHost(postgresAuth));
  const peerKeyOwner = postgresAuth?.validateApiKey.bind(postgresAuth) ?? validateApiKey;
  const peerUser = postgresAuth?.findUserById.bind(postgresAuth) ?? findUserById;
  const shadowSession = hasPlatform ? registerShadowSessions(app, peerKeyOwner) : undefined;
  if (hasPlatform) await pluginContext.localappApps.initializeStorage({
    config: app.config, migrationsDir: path.resolve(__dirname, "../platform-migrations"),
    sqliteApplicationMigrations: !postgresApps,
    hasAccounts: async () => !(await isSetupRequired()), logger: console,
  });
  if (hasPlatform) await app.register(verificationPlugin, { createStore: directory => pluginContext.localappApps.verification(directory,
    postgresPreviewAvailable && postgresIssuePool && postgresApps && verifyAppMigrations
      ? postgresVerificationStore(postgresApps, postgresIssuePool, verifyAppMigrations, options.env.LOCALAPP_POSTGRES_CLONE_PREVIEW_COMMAND) : undefined),
  });
  app.addHook("onClose", () => pluginContext.fiber.dispose());
  const development = options.pluginCombination === "full" ? await (async () => {
    const authorizeExecution = postgresAuth
      ? async (user: string) => (await postgresAuth.findUserById(user))?.role === "admin"
      : (user: string) => accountServices.accounts.getUserRole(user) === "admin";
    const previewBackups = postgresApps && options.env.LOCALAPP_POSTGRES_DUMP_COMMAND
      ? postgresAppBackups(options.env.LOCALAPP_POSTGRES_DUMP_COMMAND, postgresApps,
        app.config.dataDir, app.config.appDataArchiveMaxBytes)
      : undefined;
    if (options.enableDevTools) {
      const postgresToolkit = postgresAuth ? {
        auth: postgresAuth,
        usesPostgres: postgresApps?.hasApplication.bind(postgresApps),
        postgresBackups: postgresApps && options.env.LOCALAPP_POSTGRES_DUMP_COMMAND
          ? postgresAppBackups(options.env.LOCALAPP_POSTGRES_DUMP_COMMAND, postgresApps, app.config.dataDir,
            app.config.appDataArchiveMaxBytes, options.env.LOCALAPP_POSTGRES_RESTORE_COMMAND)
          : undefined,
        recentRequests: pluginContext.localappApps.requestLogger?.listRecentRequestLogs.bind(pluginContext.localappApps.requestLogger),
      } : undefined;
      await devToolkitContribution(app, pluginContext.localappDevelopment.createDevToolkit.bind(pluginContext.localappDevelopment), postgresToolkit)
        .installRequestContext(app);
    }
    const previewPostgres = postgresIssuePool && postgresApps && verifyAppMigrations &&
      postgresPreviewAvailable ? {
        verifyMigrations: async (...args: Parameters<typeof verifyAppMigrations>) => {
          await postgresApps.provisionPreview(args[0], args[1]);
          await verifyAppMigrations(...args);
        },
        dispose: (owner: string, appName: string) => postgresApps.disposePreview(owner, appName, () => deleteAppObjects(owner, appName)),
        copyData: previewBackups ? (productionOwner: string, preview: import("@localapp/dsh-app-development/previews").Preview) =>
          withAppDataMaintenance(path.join(app.config.dataDir, productionOwner, preview.app), () =>
            previewBackups.beforeReplace(path.join(preview.dataDir, preview.owner, preview.app),
              { owner: preview.owner, name: preview.app, version: 1 }, backupDirectory => copyPostgresPreviewContent(
                { owner: productionOwner, app: preview.app, directory: path.join(app.config.dataDir, productionOwner, preview.app) },
                { owner: preview.owner, app: preview.app, directory: path.join(preview.dataDir, preview.owner, preview.app) },
                backupDirectory,
                { maxFileEntries: app.config.appDataArchiveMaxFiles, maxExpandedBytes: app.config.appDataExpandedMaxBytes },
                () => copyPostgresApplicationRows(postgresIssuePool, postgresApps.schemaFor(productionOwner, preview.app), preview.owner, preview.app),
              ))) : undefined,
      } : undefined;
    if (previewPostgres && postgresIssuePool) {
      const sweep = async () => {
        try {
          const { rows } = await postgresIssuePool.query<{ owner_id: string; app_name: string }>(
            "SELECT * FROM localapp_app_registry.expired_previews()",
          );
          for (const { owner_id, app_name } of rows) {
            try {
              if (!/^preview[a-f0-9]{32}$/.test(owner_id)) throw new Error("Invalid expired preview owner");
              await deleteAppObjects(owner_id, app_name);
              await postgresIssuePool.query("SELECT localapp_app_registry.dispose_preview($1,$2)", [owner_id,app_name]);
            } catch (error) {
              app.log.warn({ err: error }, "无法清理过期的开发预览");
            }
          }
        } catch (error) {
          app.log.warn({ err: error }, "无法查询过期的开发预览");
        }
      };
      await sweep();
      const timer = setInterval(() => { void sweep(); }, 5 * 60_000);
      timer.unref();
      app.addHook("preClose", async () => { clearInterval(timer); });
    }
    return pluginContext.localappDevelopment.initializeRuntime(app, {
      builds: createBuildOperations(), preview: { ...previewHost, postgres: previewPostgres },
      workspaces: {
        authorizeExecution,
        metadata: postgresPlatformPool ? postgresWorkspaces(postgresPlatformPool) : undefined,
        workspaceDir: app.config.workspaceDir,
        archiveLimits: {
          maxCompressedBytes: app.config.appDataArchiveMaxBytes,
          maxExpandedBytes: app.config.appDataExpandedMaxBytes,
          maxFileEntries: app.config.appDataArchiveMaxFiles,
        },
      },
      tasks: {
        authorizeExecution,
        taskDir: path.join(app.config.dataDir, "tasks"),
      },
    });
  })() : undefined;
  const platform = hasPlatform ? await (async () => {
    const secretBox = pluginContext.localappMultiuser.createSecrets(app.config.masterKeyFile);
    const deviceServices = pluginContext.get("localappDeviceServices");
    const deviceNotificationSourceStore = deviceServices && (postgresPlatformPool
      ? new PostgresDeviceNotificationSources(postgresPlatformPool, secretBox)
      : deviceServices.createDeviceNotificationSources(createDeviceNotificationPersistence(), secretBox));
    const synchronization = pluginContext.get("localappAppSync") ? await pluginContext.localappAppSync.initializeSynchronization({
      dataDir: app.config.dataDir, secrets: secretBox,
      persistence: { database: getDb, flush: flushMetaDb },
      peerStore: postgresPlatformPool ? new PostgresPeerStore(postgresPlatformPool, secretBox) : undefined,
      jobStore: postgresPlatformPool ? new PostgresSyncJobStore(postgresPlatformPool) : undefined,
      sourceOptions: { usesPostgres: postgresApps?.hasApplication.bind(postgresApps) },
      install: installSyncedApp,
    }) : undefined;
    return { ...synchronization, deviceNotificationSourceStore };
  })() : undefined;
  await pluginContext.localappMultiuser.registerSetup(app, createSetupHost(app, options.setupTokens, postgresAuth));
  await systemRoutes(app, { authenticateAdministrator, documentsEnabled: options.documents !== false, documentsControlled: options.documentsControlled, pluginCombination: options.pluginCombination, pluginCombinationControlled: options.pluginCombinationControlled, configStore: options.configStore, restartController: options.restartController });
  if (platform?.peerStore && platform.syncTarget && platform.syncSource) pluginContext.localappAppSync.registerSynchronizationRoutes(app, {
    protocol: { dataDir: app.config.dataDir, desktopControlToken: app.config.deviceControlToken, shadowSession, keyOwner: peerKeyOwner, user: peerUser },
    target: platform.syncTarget, authenticateTarget: createSyncTargetAuthentication,
    source: platform.syncSource, userId: request => request.userId,
    authenticateUser, peers: platform.peerStore, authenticateAdministrator, install: installSyncedApp,
  });
  if (hasPlatform && options.remoteAppsFile) {
    const { registerRemoteApps } = await import("./routes/remote-apps.js");
    await registerRemoteApps(app, options.remoteAppsFile, postgresAuth);
  }
  if (hasPlatform) {
    await app.register((await import("./routes/home-canvas.js")).homeCanvasRoutes);
    await (await import("./routes/system-notices.js")).registerSystemNotices(app, authenticateAdministrator);
    await app.register((await import("./routes/app-icons.js")).appIconRoutes);
  }
  app.get("/health", async () => ({ status: "ok" }));
  app.get("/api/system/plugins", async () => ({
    success: true,
    data: { combination: options.pluginCombination, multiuser: true, applications: Boolean(platform), development: Boolean(development), agentRuntime: Boolean(pluginContext.get("localappAgentRuntime")), agentSettings:Boolean(pluginContext.get("localappAgentSettings")), modelSettings:Boolean(pluginContext.get("localappModelSettings")), executionEnvironment:Boolean(pluginContext.get("localappExecutionEnvironment")), documents:Boolean(pluginContext.get("localappDocuments")), agentUI:Boolean(pluginContext.get("localappAgentUI")), synchronization:Boolean(pluginContext.get("localappAppSync")),collaboration:Boolean(pluginContext.get("localappCollaboration")),deviceServices:Boolean(pluginContext.get("localappDeviceServices")) },
  }));
  if (development) app.register(async scope => pluginContext.localappDevelopment.registerStarter(scope));

  const webRoot = options.webRoot ?? path.resolve(__dirname, "../../web/out");
  await pluginContext.localappMultiuser.registerWebAssets(app, webRoot);
  if (pluginContext.get("localappDeviceServices")) {
    for (const [route, file, contentType] of [
      ["/inbox", "inbox.html", "text/html"],
      ["/inbox.txt", "inbox.txt", "text/x-component"],
    ]) {
      app.get(route, async (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        if (!request.visitorId) return reply.redirect("/");
        try {
          const content = await readFile(path.join(webRoot, file));
          return reply.type(contentType).send(content);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return reply.code(404).send();
          throw error;
        }
      });
    }
  }
  if (hasPlatform) app.get("/app-switcher", async (request, reply) => {
    if (!request.visitorId) return reply.code(401).send();
    const html = await readFile(path.join(webRoot, "app-switcher.html"), "utf8");
    return reply.header("Cache-Control", "no-store").header("X-Frame-Options", "SAMEORIGIN").type("text/html").send(html);
  });

  pluginContext.localappMultiuser.registerHttp(app, {
    authentication: createAuthenticationHost(app, postgresAuth),
    groups: createGroupRoutesHost(postgresGroups && postgresAuth ? { groups: postgresGroups, auth: postgresAuth } : undefined),
    profile: createProfileHost(app, postgresAuth),
  });
  if (platform) pluginContext.localappApps.registerApplicationDataRoutes(app,{
    ownPages:createOwnApplicationPagesHost(app, postgresAnalytics, postgresAuth),settings:createApplicationSettingsHost(app),
    dataSettings:createApplicationDataSettingsHost(app, postgresApps, options.env.LOCALAPP_POSTGRES_DUMP_COMMAND, options.env.LOCALAPP_POSTGRES_RESTORE_COMMAND, archiveSignature),data:createPlatformDataHost(postgresAuth && postgresGroups ? { auth: postgresAuth, groups: postgresGroups } : undefined),
  });
  const { registerModelSettings } = await import("./lib/model-settings.mjs");
  await registerModelSettings(app, pluginContext, authenticateUser, options.nativeClientRoot, agentSettingsPersistence, postgresAuth);
  pluginContext.localappAgentRuntime.registerModelRoutes(app, {
    authenticate: authenticateUser, llm: createLlmRoutesHost(app, pluginContext.localappAgentSettings, agentSettingsPersistence),
    agent: () => createAgentRoutesHost(app, pluginContext, postgresAuth, agentSettingsPersistence), nativeClientRoot: options.nativeClientRoot,
  });
  if (platform) pluginContext.localappApps.registerApplicationInteractionRoutes(app, {
    issues: createIssueRoutesHost(app, postgresPlatformPool && postgresAuth && postgresNotifications
      ? {
          auth: postgresAuth,
          savedReplies: new PostgresSavedRepliesStore(postgresPlatformPool),
          persistNotifications: postgresNotifications.persistNotifications,
        } : undefined, postgresIssuePool && postgresApps ? {
      ...postgresIssueContent(postgresIssuePool, postgresApps),
      ...postgresIssueSavedViews(postgresIssuePool, postgresApps),
    } : undefined),
    favorites: createApplicationFavoritesHost(postgresAnalytics, postgresFavorites),

    websocket: createWebSocketHost(postgresAuth, postgresNotifications),
  });
  if(platform && pluginContext.get("localappDeviceServices")){
    app.register(async scope=>pluginContext.localappDeviceServices.registerSubscriptions(scope,createSubscriptionRoutesHost(postgresNotifications?.subscriptions)));
    app.register(async scope=>pluginContext.localappDeviceServices.registerInbox(scope,createApplicationInboxHost(postgresNotifications, postgresAuth)));
  }
  if (platform && pluginContext.get("localappDeviceServices")) pluginContext.localappDeviceServices.registerDeviceRoutes(app, {
    desktop: desktopActionContribution(app, pluginContext.localappDeviceServices.createDesktopActionRoutes.bind(pluginContext.localappDeviceServices), postgresDeviceActions),
    device: deviceActionContribution(app, pluginContext.localappDeviceServices.createDeviceActionRoutes.bind(pluginContext.localappDeviceServices), postgresDeviceActions),
    control: createDeviceControlHost(app, postgresAuth),
  });
  if (platform?.deviceNotificationSourceStore) pluginContext.localappDeviceServices.registerNotificationRoutes(
    app, platform.deviceNotificationSourceStore, createDeviceNotificationRoutesHost(app, postgresAuth));
  pluginContext.localappMultiuser.registerPersonalResources(app, {
    pages: createPersonalPagesHost({ webRoot, postgres: postgresAuth }),
    dependenciesDirectory: path.resolve(process.cwd(), "static", "deps"),
  });
  pluginContext.localappMultiuser.registerKeyRoutes(app, {
    authenticate: authenticateCliRequest, keys: createKeyRoutesHost(postgresAuth),
  });
  const postgresExecutor = postgresApps && ((...args: Parameters<typeof postgresApps.executor>) => {
    const executor = postgresApps.executor(...args);
    const pageDir = path.join(app.config.dataDir,args[0],args[1]);
    const guarded: typeof executor = {
      transaction: (context, operation) => withAppDataObjectWrite(pageDir,() => executor.transaction(context,operation)),
    };
    return guarded;
  });
  if (platform) pluginContext.localappApps.registerApplicationServing(app, {
    entry: {...createApplicationEntryHost(app, {
      webRoot, crdtPersistence: postgresIssuePool && postgresApps
        ? (request, owner, name) => request.developmentPreview ? undefined
          : postgresCrdt(postgresIssuePool,postgresApps.schemaFor(owner,name),path.join(app.config.dataDir,owner,name))
        : undefined,
      collaborationPostgres: postgresExecutor ? (request, owner, name, commit, isUploader) => request.developmentPreview ? undefined
        : postgresExecutor(owner,name,isUploader,commit)
        : undefined,
      postgresNamedSql: postgresApps ? (owner, name, isUploader, directory) => {
        const executor = postgresApps.executor(owner, name, isUploader);
        return { transaction: (identity, operation) =>
          withAppDataObjectWrite(directory, () => executor.transaction(identity, operation)) };
      } : undefined, postgresAuth,
      protectedContent: postgresApps?.protectedContent.bind(postgresApps),
      notifications: postgresNotifications,
      pushPageView: pluginContext.localappApps.requestLogger?.pushPageView.bind(pluginContext.localappApps.requestLogger),
    }),collaborationEnabled:!!pluginContext.get("localappCollaboration"),deviceServicesEnabled:!!pluginContext.get("localappDeviceServices"),createCrdt:pluginContext.get("localappCollaboration")?.createCrdt.bind(pluginContext.get("localappCollaboration")),createCollaboration:pluginContext.get("localappCollaboration")?.createCollaboration.bind(pluginContext.get("localappCollaboration"))}, verification: createVerificationHost(app, postgresAuth),
  });
  if (development) pluginContext.localappDevelopment.registerDeveloperUtilities(app, {
    authenticate: authenticateUser,
    cli: { manifestUrl: app.config.releaseManifestUrl }, configuration: app.config,
    checkConfigurationVersion: registerVersionCheck,
  });
  if (platform) pluginContext.localappApps.registerPackageManagement(app, {
    authenticate: authenticateCliRequest,
    routes: {
      pages: createApplicationPagesHost(app), upload: createApplicationUploadHost(app, postgresAuth, verifyAppMigrations), install: createApplicationInstallHost(app, postgresAuth, verifyAppMigrations, verifyAppActivation),
      schemas: createApplicationSchemaHost(app), database: createApplicationDatabaseHost(app, postgresApps, options.env.LOCALAPP_POSTGRES_DUMP_COMMAND),
    },
  });
  if (development) pluginContext.localappDevelopment.registerWorkflowRoutes(app, {
      authenticate: authenticateCliRequest,
      development: () => createDevelopmentRoutesHost(app, {
        builds: development.builds,
        previews: development.previews,
        runtimeRegistry: pluginContext.localappAgentRuntime,
        documents: () => pluginContext.get("localappDocuments"),
        nativeClient: developmentClientResources(pluginContext, options.nativeClientRoot),
      }, pluginContext.localappAgentSettings, agentSettingsPersistence, postgresAuth),
      workspaces: createWorkspaceRoutesHost(development.workspaceStore, postgresAuth),
      tasks: createTaskRoutesHost({ taskStore: development.taskStore, taskRunner: development.taskRunner, agentRunner: development.agentRunner }, postgresAuth),
      tools: options.enableDevTools ? scope => devToolkitContribution(app).register(scope) : undefined,
  });
  pluginContext.localappMultiuser.registerAdministrationRoutes(app, {
    authenticate: authenticateAdministrator, accounts: createAdministratorAccountsHost(app.config.dataDir, postgresAuth, postgresApps, postgresGroups),
    contributions: async scope => {
      scope.register(async environmentScope => pluginContext.localappExecutionEnvironment.registerEnvironment(environmentScope,{dataDir:app.config.dataDir,checkEnvironment:()=>systemEnvironment.check(app.config.dataDir)}));
      if (platform) await pluginContext.localappApps.registerAdministratorApplications(scope, createAdministratorApplicationsHost(app.config.dataDir, postgresAnalytics, postgresAuth));
      if (development) scope.register(async environmentScope => pluginContext.localappDevelopment.registerEnvironment(environmentScope, createBuildOperations().createExecutor));
    },
  });

  const configuredRetention = options.env.LOCALAPP_LOG_RETENTION_DAYS;
  const retentionDays = configuredRetention && /^\d+$/.test(configuredRetention) ? Number(configuredRetention) : undefined;
  if (platform) pluginContext.localappApps.registerRequestLogging(app, {
    scope: app.config.dataDir,
    retentionDays: retentionDays !== undefined && retentionDays <= 36500 ? retentionDays : undefined,
    identity: request => ({ userId: request.userId || null, visitorId: request.visitorId || null }),
  });

  if (platform) pluginContext.localappApps.registerDatabaseMaintenance(app, app.config.dataDir);
  if (app.config.scheduledScriptsFile) await scheduledScriptRoutes(
    app, app.config.scheduledScriptsFile, options.env,
    postgresAuth && postgresGroups ? { auth: postgresAuth, groups: postgresGroups } : undefined,
  );
}

declare module "fastify" {
  interface FastifyInstance {
    isSetupRequired(): Promise<boolean>;
  }
}
