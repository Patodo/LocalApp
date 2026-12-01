import { withAppDataObjectWrite } from "@localapp/app-foundation/app-data-maintenance";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { types, type Pool, type PoolClient, type QueryResultRow } from "pg";
import { convertIssueTaskInStore, rankPotentialDuplicateIssues, type PotentialDuplicateCandidate, isIssueReactionContent, isIssueType, IssueAttachmentDraftLimitError, MAX_ISSUE_DRAFT_ATTACHMENTS, type IssueRecord, type IssueCommentRecord, type IssueAttachmentRecord, type IssueEventRecord, type IssueRevisionRecord } from "@localapp/app-foundation/app-db";
import { postgresIssueManagement } from "./postgres-issue-management.js";
import { postgresIssueReferences } from "./postgres-issue-references.js";
import { postgresIssueRelations } from "./postgres-issue-relations.js";
import { postgresIssueDetail } from "./postgres-issue-detail.js";
import { listPostgresIssues } from "./postgres-issue-list.js";
import type { IssueStore } from "@localapp/dsh-app-platform/issues-routes";
import type { PostgresApplications } from "./postgres-apps.js";

type ContentOperations = Pick<IssueStore, "runDbTransaction" | "getIssueById" |
  "insertIssue" | "updateIssue" | "getIssueComment" | "insertIssueComment" |
  "updateIssueComment" | "deleteIssueComment" | "insertIssueEvent" | "insertIssueRevision" |
  "getIssueDetail" | "getIssueDetailByNumber" | "listIssueSubIssues" |
  "getIssueCollaborationMetadata" | "listIssues" | "listIssueRevisions" | "insertIssueAttachment" | "getIssueAttachment" |
  "listExpiredUnboundIssueAttachments" | "deleteIssueAttachmentMetadata" |
  "releaseUnboundIssueAttachment" | "restoreReleasedIssueAttachment" |
  "deleteBoundIssueAttachments" | "bindIssueAttachments" | "replaceIssueLabels" |
  "replaceIssueAssignees" | "replaceIssueMentions" | "setIssueSubscription" |
  "setIssueReaction" | "setIssueMilestone">;

const issueColumnTypes = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    if (oid === types.builtins.INT8 && format !== "binary") return (value: string) => {
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new RangeError("Issue number exceeds the supported integer range");
      return number;
    };
    return types.getTypeParser(oid, format);
  },
};

export function postgresIssueContent(pool: Pool, apps: PostgresApplications) {
  const active = new AsyncLocalStorage<{ schema: string; client: PoolClient; released: boolean }>();
  function schemaFor(dbPath: string) {
    const directory = path.dirname(dbPath);
    return apps.schemaFor(path.basename(path.dirname(directory)), path.basename(directory));
  }
  function executor(schema: string) {
    const context = active.getStore();
    if (!context) return pool;
    if (context.released || context.schema !== schema) throw new Error("Issue transaction scope has changed");
    return context.client;
  }
  async function query<Row extends QueryResultRow = QueryResultRow>(
    dbPath: string, sql: (prefix: string) => string, values: unknown[],
  ) {
    const schema = schemaFor(dbPath);
    const execute = () => executor(schema).query<Row>({ text: sql(`"${schema}".`), values, types: issueColumnTypes });
    return active.getStore() ? execute() : withAppDataObjectWrite(path.dirname(dbPath),execute);
  }
  const runDbTransaction: ContentOperations["runDbTransaction"] = (dbPath, operation, options) => withAppDataObjectWrite(path.dirname(dbPath),async () => {
    const schema = schemaFor(dbPath);
    if (active.getStore()) throw new Error("Nested Issue transaction");
    const start = Date.now();
    const client = await pool.connect();
    let discard = false;
    const context = { schema, client, released: false };
    try {
      await client.query("BEGIN");
      const timeout = options?.timeoutMs ?? 5_000;
      await client.query("SELECT set_config('lock_timeout', $1, true)", [`${timeout}ms`]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`localapp-issue:${schema}`]);
      options?.onWait?.({ dbPath, waitMs: Date.now() - start });
      const result = await active.run(context, operation);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { discard = true; }
      throw error;
    } finally {
      context.released = true;
      client.release(discard);
    }
  });
  function inTransaction<T>(dbPath: string, operation: () => Promise<T>): Promise<T> {
    return active.getStore() ? operation() : runDbTransaction(dbPath, operation);
  }
  async function assertIssue(dbPath: string, issueId: number) {
    if (!await store.getIssueById(dbPath, issueId)) throw new Error(`Issue ${issueId} not found`);
  }
  const detail = postgresIssueDetail(query);
  const store: ContentOperations = {
    runDbTransaction,
    getIssueCollaborationMetadata: detail.getIssueCollaborationMetadata,
    listIssueSubIssues: detail.listIssueSubIssues,
    getIssueDetail: (dbPath, id) => inTransaction(dbPath, () => detail.getIssueDetail(dbPath, id)),
    getIssueDetailByNumber: (dbPath, number) => inTransaction(dbPath, () => detail.getIssueDetail(dbPath, number, true)),
    listIssues: (dbPath, options) => inTransaction(dbPath, () => listPostgresIssues(query, dbPath, options)),
    async getIssueById(dbPath, id) {
      return (await query<IssueRecord>(dbPath, prefix => `SELECT * FROM ${prefix}_issues WHERE id=$1`, [id])).rows[0] ?? null;
    },
    async insertIssue(dbPath, title, description, type, reporter) {
      if (!isIssueType(type)) throw new Error("Invalid Issue type");
      const insert = async () => {
        const result = await query<{ id: number; issue_number: number }>(dbPath, prefix => `
          INSERT INTO ${prefix}_issues (issue_number,title,description,status,label,issue_type,reporter_id,created_at,updated_at)
          SELECT COALESCE(max(issue_number),0)+1,$1,$2,'open',$3,$3,$4,$5,$5 FROM ${prefix}_issues
          RETURNING id,issue_number`, [title, description, type, reporter, new Date().toISOString()]);
        const row = result.rows[0];
        return { id: row.id, issueNumber: row.issue_number };
      };
      return inTransaction(dbPath, insert);
    },
    async updateIssue(dbPath, id, changes) {
      if (changes.issueType !== undefined && !isIssueType(changes.issueType)) throw new Error("Invalid Issue type");
      const fields = {
        status: changes.status || undefined, state_reason: changes.stateReason,
        label: changes.issueType ?? (changes.label || undefined), issue_type: changes.issueType,
        title: changes.title, description: changes.description,
      };
      const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
      if (!entries.length) return (await query(dbPath, prefix => `SELECT 1 FROM ${prefix}_issues WHERE id=$1`, [id])).rowCount === 1;
      entries.push(["updated_at", new Date().toISOString()]);
      const sets = entries.map(([column], index) => `${column}=$${index + 2}`).join(",");
      return (await query(dbPath, prefix => `UPDATE ${prefix}_issues SET ${sets} WHERE id=$1`, [id, ...entries.map(([, value]) => value)])).rowCount === 1;
    },
    async getIssueComment(dbPath, id) {
      return (await query<IssueCommentRecord>(dbPath, prefix => `SELECT * FROM ${prefix}_issue_comments WHERE id=$1`, [id])).rows[0] ?? null;
    },
    async insertIssueComment(dbPath, issueId, body, authorId) {
      return (await query<IssueCommentRecord>(dbPath, prefix => `
        INSERT INTO ${prefix}_issue_comments (issue_id,body,author_id,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$4) RETURNING *`, [issueId, body, authorId, new Date().toISOString()])).rows[0];
    },
    async updateIssueComment(dbPath, id, body, authorId) {
      return (await query<IssueCommentRecord>(dbPath, prefix => `
        UPDATE ${prefix}_issue_comments SET body=$3,updated_at=$4
        WHERE id=$1 AND author_id=$2 AND deleted_at IS NULL RETURNING *`,
      [id, authorId, body, new Date().toISOString()])).rows[0] ?? null;
    },
    async deleteIssueComment(dbPath, id, authorId) {
      const remove = async () => {
        const result = await query(dbPath, prefix => `UPDATE ${prefix}_issue_comments
          SET body='',deleted_at=$3,updated_at=$3,pinned_at=NULL,pinned_by=NULL,minimized_at=NULL,minimized_by=NULL,minimized_reason=NULL
          WHERE id=$1 AND author_id=$2 AND deleted_at IS NULL`, [id, authorId, new Date().toISOString()]);
        if (!result.rowCount) return false;
        await query(dbPath, prefix => `DELETE FROM ${prefix}_issue_mentions WHERE target_type='comment' AND target_id=$1`, [id]);
        return true;
      };
      return inTransaction(dbPath, remove);
    },
    async replaceIssueLabels(dbPath, issueId, labelIds) {
      await inTransaction(dbPath, async () => {
        await assertIssue(dbPath, issueId);
        const ids = [...new Set(labelIds)];
        const labels = await query(dbPath, p => `SELECT id FROM ${p}_issue_labels WHERE id=ANY($1::text[])`, [ids]);
        if (labels.rowCount !== ids.length) throw new Error("Unknown Issue label");
        await query(dbPath, p => `DELETE FROM ${p}_issue_label_links WHERE issue_id=$1`, [issueId]);
        await query(dbPath, p => `INSERT INTO ${p}_issue_label_links (issue_id,label_id,created_at)
          SELECT $1,id,$3 FROM unnest($2::text[]) AS ids(id)`, [issueId,ids,new Date().toISOString()]);
      });
    },
    async replaceIssueAssignees(dbPath, issueId, userIds, assignedBy) {
      await inTransaction(dbPath, async () => {
        await assertIssue(dbPath, issueId);
        const ids = [...new Set(userIds.filter(Boolean))];
        await query(dbPath, p => `DELETE FROM ${p}_issue_assignees WHERE issue_id=$1`, [issueId]);
        await query(dbPath, p => `INSERT INTO ${p}_issue_assignees (issue_id,user_id,assigned_by,created_at)
          SELECT $1,id,$3,$4 FROM unnest($2::text[]) AS ids(id)`, [issueId,ids,assignedBy,new Date().toISOString()]);
      });
    },
    async setIssueSubscription(dbPath, issueId, userId, subscribed) {
      await inTransaction(dbPath, async () => {
        await assertIssue(dbPath, issueId);
        if (subscribed) {
          await query(dbPath, p => `INSERT INTO ${p}_issue_subscriptions (issue_id,user_id,created_at)
            VALUES ($1,$2,$3) ON CONFLICT (issue_id,user_id) DO NOTHING`, [issueId,userId,new Date().toISOString()]);
        } else {
          await query(dbPath, p => `DELETE FROM ${p}_issue_subscriptions WHERE issue_id=$1 AND user_id=$2`, [issueId,userId]);
        }
      });
    },
    async replaceIssueMentions(dbPath, input) {
      await inTransaction(dbPath, async () => {
        const issue = await store.getIssueById(dbPath,input.issueId);
        const comment = input.targetType === "comment" ? await store.getIssueComment(dbPath,input.targetId) : null;
        const validTarget = input.targetType === "issue"
          ? input.targetId === input.issueId
          : comment?.issue_id === input.issueId && comment.deleted_at === null;
        if (!issue || !validTarget) throw new Error("Issue mention target not found");
        const ids = [...new Set(input.userIds.map(id => id.trim()).filter(Boolean))];
        await query(dbPath, p => `DELETE FROM ${p}_issue_mentions WHERE target_type=$1 AND target_id=$2`,
          [input.targetType,input.targetId]);
        await query(dbPath, p => `INSERT INTO ${p}_issue_mentions (issue_id,target_type,target_id,user_id,created_at)
          SELECT $1,$2,$3,id,$5 FROM unnest($4::text[]) AS ids(id)`,
          [input.issueId,input.targetType,input.targetId,ids,new Date().toISOString()]);
      });
    },
    async setIssueReaction(dbPath, input) {
      if (!isIssueReactionContent(input.content)) throw new RangeError("Invalid Issue reaction content");
      return inTransaction(dbPath, async () => {
        if (!await store.getIssueById(dbPath,input.issueId)) return "target_not_found";
        const commentId = input.commentId ?? 0;
        if (commentId) {
          const comment = await store.getIssueComment(dbPath,commentId);
          if (comment?.issue_id !== input.issueId || comment.deleted_at !== null) return "target_not_found";
        }
        const key = [input.issueId,commentId,input.userId,input.content];
        const result = input.reacted
          ? await query(dbPath, p => `INSERT INTO ${p}_issue_reactions (issue_id,comment_id,user_id,content,created_at)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT (issue_id,comment_id,user_id,content) DO NOTHING`, [...key,new Date().toISOString()])
          : await query(dbPath, p => `DELETE FROM ${p}_issue_reactions WHERE issue_id=$1 AND comment_id=$2 AND user_id=$3 AND content=$4`, key);
        return result.rowCount ? "changed" : "unchanged";
      });
    },
    async setIssueMilestone(dbPath, issueId, milestoneId) {
      await inTransaction(dbPath, async () => {
        await assertIssue(dbPath, issueId);
        if (milestoneId !== null) {
          const exists = await query(dbPath, p => `SELECT 1 FROM ${p}_issue_milestones WHERE id=$1`, [milestoneId]);
          if (!exists.rowCount) throw new Error("Unknown Issue milestone");
        }
        await query(dbPath, p => `UPDATE ${p}_issues SET milestone_id=$2,updated_at=$3 WHERE id=$1`,
          [issueId,milestoneId,new Date().toISOString()]);
      });
    },
    async insertIssueEvent(dbPath, issueId, actorId, eventType, payload = {}) {
      return (await query<IssueEventRecord>(dbPath, prefix => `INSERT INTO ${prefix}_issue_events
        (issue_id,actor_id,event_type,payload_json,created_at) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [issueId, actorId, eventType, JSON.stringify(payload), new Date().toISOString()])).rows[0];
    },
    async insertIssueRevision(dbPath, input) {
      return inTransaction(dbPath, async () => {
        const issue = await store.getIssueById(dbPath, input.issueId);
        if (!issue || (input.targetType === "issue" && input.targetId !== input.issueId)) {
          throw new Error("Issue revision target not found");
        }
        if (input.targetType === "comment" &&
            (await store.getIssueComment(dbPath, input.targetId))?.issue_id !== input.issueId) {
          throw new Error("Issue revision target not found");
        }
        const fields = [...new Set(input.fields)].filter(Boolean);
        if (!fields.length) throw new Error("Issue revision fields are required");
        return (await query<IssueRevisionRecord>(dbPath, prefix => `INSERT INTO ${prefix}_issue_revisions
          (issue_id,target_type,target_id,editor_id,title,body,fields_json,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [input.issueId,input.targetType,input.targetId,input.editorId,input.title ?? null,input.body,
          JSON.stringify(fields),new Date().toISOString()])).rows[0];
      });
    },
    async listIssueRevisions(dbPath, issueId, targetType, targetId) {
      return (await query<IssueRevisionRecord>(dbPath, prefix => `SELECT * FROM ${prefix}_issue_revisions
        WHERE issue_id=$1 AND target_type=$2 AND target_id=$3 ORDER BY created_at DESC,id DESC`,
      [issueId,targetType,targetId])).rows;
    },
    async insertIssueAttachment(dbPath, input) {
      return inTransaction(dbPath, async () => {
        const { rows: [row] } = await query<{ count: number }>(dbPath, prefix => `
          SELECT count(*) AS count FROM ${prefix}_issue_attachments
          WHERE page_path=$1 AND draft_id=$2 AND uploader_id=$3
            AND issue_id IS NULL AND comment_id IS NULL AND bound_at IS NULL AND deleted_at IS NULL`,
        [input.pagePath,input.draftId,input.uploaderId]);
        if (row.count >= MAX_ISSUE_DRAFT_ATTACHMENTS) throw new IssueAttachmentDraftLimitError();
        return (await query<IssueAttachmentRecord>(dbPath, prefix => `INSERT INTO ${prefix}_issue_attachments
          (id,page_path,draft_id,uploader_id,storage_key,file_name,mime_type,size_bytes,created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [input.id,input.pagePath,input.draftId,input.uploaderId,input.storageKey,input.fileName,
          input.mimeType,input.sizeBytes,new Date().toISOString()])).rows[0];
      });
    },
    async getIssueAttachment(dbPath, id) {
      return (await query<IssueAttachmentRecord>(dbPath, prefix => `SELECT * FROM ${prefix}_issue_attachments
        WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0] ?? null;
    },
    async listExpiredUnboundIssueAttachments(dbPath, before) {
      return (await query<IssueAttachmentRecord>(dbPath, prefix => `SELECT * FROM ${prefix}_issue_attachments
        WHERE issue_id IS NULL AND bound_at IS NULL AND deleted_at IS NULL AND created_at<$1
        ORDER BY created_at,id`, [before])).rows;
    },
    async deleteIssueAttachmentMetadata(dbPath, id) {
      return (await query(dbPath, prefix => `UPDATE ${prefix}_issue_attachments SET deleted_at=$2
        WHERE id=$1 AND issue_id IS NULL AND deleted_at IS NULL`, [id,new Date().toISOString()])).rowCount === 1;
    },
    async releaseUnboundIssueAttachment(dbPath, input) {
      return (await query<IssueAttachmentRecord>(dbPath, prefix => `UPDATE ${prefix}_issue_attachments SET deleted_at=$5
        WHERE id=$1 AND page_path=$2 AND draft_id=$3 AND uploader_id=$4
          AND issue_id IS NULL AND comment_id IS NULL AND bound_at IS NULL AND deleted_at IS NULL RETURNING *`,
      [input.attachmentId,input.pagePath,input.draftId,input.uploaderId,new Date().toISOString()])).rows[0] ?? null;
    },
    async restoreReleasedIssueAttachment(dbPath, input) {
      return (await query(dbPath, prefix => `UPDATE ${prefix}_issue_attachments SET deleted_at=NULL
        WHERE id=$1 AND page_path=$2 AND draft_id=$3 AND uploader_id=$4 AND deleted_at=$5
          AND issue_id IS NULL AND comment_id IS NULL AND bound_at IS NULL`,
      [input.attachmentId,input.pagePath,input.draftId,input.uploaderId,input.releaseDeletedAt])).rowCount === 1;
    },
    async deleteBoundIssueAttachments(dbPath, input) {
      const ids = [...new Set(input.attachmentIds)];
      if (!ids.length) return true;
      const { rowCount } = await query(dbPath, prefix => `UPDATE ${prefix}_issue_attachments SET deleted_at=$4
        WHERE id=ANY($1::text[]) AND issue_id=$2 AND comment_id IS NOT DISTINCT FROM $3::bigint AND deleted_at IS NULL`,
      [ids,input.issueId,input.commentId,new Date().toISOString()]);
      return rowCount === ids.length;
    },
    async bindIssueAttachments(dbPath, input) {
      const ids = [...new Set(input.attachmentIds)];
      if (!ids.length || ids.length !== input.attachmentIds.length) return [];
      return inTransaction(dbPath, async () => {
        const values = [ids,input.draftId,input.uploaderId,input.pagePath ?? null];
        const eligibility = "id=ANY($1::text[]) AND draft_id=$2 AND uploader_id=$3 AND ($4::text IS NULL OR page_path=$4) AND issue_id IS NULL AND deleted_at IS NULL";
        const { rowCount } = await query(dbPath, prefix => `SELECT id FROM ${prefix}_issue_attachments
          WHERE ${eligibility} ORDER BY id FOR UPDATE`, values);
        if (rowCount !== ids.length) return [];
        const { rows } = await query<IssueAttachmentRecord>(dbPath, prefix => `UPDATE ${prefix}_issue_attachments
          SET issue_id=$5,comment_id=$6,bound_at=$7 WHERE ${eligibility} RETURNING *`,
        [...values,input.issueId,input.commentId ?? null,new Date().toISOString()]);
        const byId = new Map(rows.map(row => [row.id,row]));
        return ids.map(id => byId.get(id)!);
      });
    },
  };
  const workflow = {
    ...store,
    ...postgresIssueRelations(query, inTransaction, store),
    ...postgresIssueReferences(query, inTransaction, store),
    ...postgresIssueManagement(query, inTransaction, store),
  };
  return {
    ...workflow,
    convertIssueTaskToSubIssue: (dbPath: string, input: Parameters<IssueStore["convertIssueTaskToSubIssue"]>[1]) =>
      convertIssueTaskInStore(dbPath, input, workflow),
    async listPotentialDuplicateIssues(dbPath: string, title: string, body: string, limit?: number) {
      if (!title.trim() || Array.from(body).length < 100) return [];
      const { rows } = await query<PotentialDuplicateCandidate>(dbPath, p => `
        WITH candidates AS (SELECT id,issue_number,title,description,status,updated_at
          FROM ${p}_issues ORDER BY updated_at DESC,issue_number DESC LIMIT 1000)
        SELECT i.*,GREATEST(i.updated_at,
          (SELECT max(c.created_at) FROM ${p}_issue_comments c WHERE c.issue_id=i.id AND c.deleted_at IS NULL),
          (SELECT max(e.created_at) FROM ${p}_issue_events e WHERE e.issue_id=i.id AND e.event_type NOT IN ('subscribed','unsubscribed'))
        ) AS last_activity_at FROM candidates i`, []);
      return rankPotentialDuplicateIssues(title, body, rows, limit);
    },
  };
}
