import { deleteObject, getObject, putObject } from "../lib/s3-client.js";
import type { FastifyInstance } from "fastify";
import { registerIssues, type IssueRoutesHost, type IssueStore } from "@localapp/dsh-app-platform/issues-routes";
import { createSavedReply, deleteSavedReply, listSavedReplies, updateSavedReply, findUserById } from "../lib/meta-sqlite.js";
import { persistNotifications } from "../lib/notifications-db.js";
import type { PostgresSavedRepliesStore } from "../lib/postgres-saved-replies.js";
import type { PostgresAuthStore } from "../lib/postgres-auth.js";
export function createIssueRoutesHost(app: FastifyInstance, postgres?: {
  savedReplies: PostgresSavedRepliesStore;
  auth: PostgresAuthStore;
  persistNotifications: IssueRoutesHost["persistNotifications"];
}, issues?: IssueStore): IssueRoutesHost {
  return { issues, storage: { deleteObject, getObject, putObject }, dataDir: app.config.dataDir, visitor: request => request.visitorId, existingUserIds: postgres ? postgres.auth.existingUserIds.bind(postgres.auth) : ids => ids.filter(id => Boolean(findUserById(id))),
    persistNotifications: postgres?.persistNotifications ?? persistNotifications,
    createSavedReply: postgres ? postgres.savedReplies.createSavedReply.bind(postgres.savedReplies) : createSavedReply,
    deleteSavedReply: postgres ? postgres.savedReplies.deleteSavedReply.bind(postgres.savedReplies) : deleteSavedReply,
    listSavedReplies: postgres ? postgres.savedReplies.listSavedReplies.bind(postgres.savedReplies) : listSavedReplies,
    updateSavedReply: postgres ? postgres.savedReplies.updateSavedReply.bind(postgres.savedReplies) : updateSavedReply };
}
export async function issuesRoutes(app: FastifyInstance) { return registerIssues(app, createIssueRoutesHost(app)); }
