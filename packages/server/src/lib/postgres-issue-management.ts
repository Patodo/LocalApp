import { isIssueCommentMinimizedReason, type IssueAttachmentRecord, type IssueLabelRecord, type IssueMilestoneRecord } from "@localapp/app-foundation/app-db";
import type { IssueStore } from "@localapp/dsh-app-platform/issues-routes";
import type { IssueQuery } from "./postgres-issue-list.js";

type Management = Pick<IssueStore, "deleteIssue" | "setIssueLock" | "setIssuePin" |
  "setIssueCommentPin" | "setIssueCommentMinimized" | "listIssueLabels" | "createIssueLabel" |
  "updateIssueLabel" | "deleteIssueLabel" | "listIssueMilestones" | "createIssueMilestone" |
  "updateIssueMilestone" | "deleteIssueMilestone">;

export function postgresIssueManagement(query: IssueQuery,
  transaction: <T>(dbPath: string, operation: () => Promise<T>) => Promise<T>,
  store: Pick<IssueStore, "getIssueById" | "getIssueComment" | "insertIssueEvent">,
): Management {
  const label = async (db: string, id: string) => (await query<IssueLabelRecord>(db, p =>
    `SELECT * FROM ${p}_issue_labels WHERE id=$1`, [id])).rows[0] ?? null;
  const milestones = async (db: string, id: number | null = null) => (await query<IssueMilestoneRecord>(db, p => `
    SELECT m.*, count(i.id) FILTER (WHERE i.status='open') AS open_issues,
      count(i.id) FILTER (WHERE i.status='closed') AS closed_issues
    FROM ${p}_issue_milestones m LEFT JOIN ${p}_issues i ON i.milestone_id=m.id
    WHERE $1::bigint IS NULL OR m.id=$1 GROUP BY m.id
    ORDER BY CASE WHEN m.state='open' THEN 0 ELSE 1 END,m.due_on NULLS LAST,m.id`, [id])).rows;

  async function commentEvent(db: string, id: number, actor: string, event: string, payload: Record<string, unknown>) {
    await store.insertIssueEvent(db,id,actor,event,payload);
    await query(db, p => `UPDATE ${p}_issues SET updated_at=$2 WHERE id=$1`, [id,new Date().toISOString()]);
  }
  return {
    async deleteIssue(db, id) {
      return transaction(db, async () => {
        if (!(await query(db,p => `DELETE FROM ${p}_issues WHERE id=$1`,[id])).rowCount) return null;
        const deleted = await query<IssueAttachmentRecord>(db,p => `DELETE FROM ${p}_issue_attachments WHERE issue_id=$1 RETURNING *`,[id]);
        for (const table of ["_issue_comments","_issue_events","_issue_label_links","_issue_assignees",
          "_issue_subscriptions","_issue_mentions","_issue_reactions","_issue_revisions"]) {
          await query(db,p => `DELETE FROM ${p}${table} WHERE issue_id=$1`,[id]);
        }
        for (const [table, from, to] of [
          ["_issue_sub_issues","parent_issue_id","child_issue_id"],
          ["_issue_dependencies","blocked_issue_id","blocking_issue_id"],
          ["_issue_duplicates","duplicate_issue_id","canonical_issue_id"],
          ["_issue_cross_references","source_issue_id","target_issue_id"],
        ]) await query(db,p => `DELETE FROM ${p}${table} WHERE ${from}=$1 OR ${to}=$1`,[id]);
        return deleted.rows.filter(row => row.deleted_at === null)
          .sort((a,b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      });
    },
    async setIssueLock(db, id, actor, reason = null) {
      const now = new Date().toISOString();
      return (await query(db,p => `UPDATE ${p}_issues SET locked_at=$2,locked_by=$3,lock_reason=$4,updated_at=$5 WHERE id=$1`,
        [id,actor === null ? null : now,actor,actor === null ? null : reason,now])).rowCount === 1;
    },
    async setIssuePin(db, id, actor, pinned) {
      return transaction(db,async () => {
        const issue = await store.getIssueById(db,id);
        if (!issue) return "not_found";
        if ((issue.pinned_at !== null) === pinned) return "unchanged";
        if (pinned) {
          const { rows: [row] } = await query<{ count: number }>(db,p => `SELECT count(*) FROM ${p}_issues WHERE pinned_at IS NOT NULL`,[]);
          if (row.count >= 3) return "limit";
        }
        const now = new Date().toISOString();
        await query(db,p => `UPDATE ${p}_issues SET pinned_at=$2,pinned_by=$3,updated_at=$4 WHERE id=$1`,
          [id,pinned ? now : null,pinned ? actor : null,now]);
        await store.insertIssueEvent(db,id,actor,pinned ? "pinned" : "unpinned",{});
        return "updated";
      });
    },
    async setIssueCommentPin(db, id, commentId, actor, pinned) {
      return transaction(db, async () => {
        const comment = await store.getIssueComment(db,commentId);
        if (comment?.issue_id !== id || comment.deleted_at) return "not_found";
        if (Boolean(comment.pinned_at) === pinned) return "unchanged";
        if (pinned && (await query(db,p => `SELECT 1 FROM ${p}_issue_comments
          WHERE issue_id=$1 AND pinned_at IS NOT NULL AND deleted_at IS NULL LIMIT 1`,[id])).rowCount) return "conflict";
        await query(db,p => `UPDATE ${p}_issue_comments SET pinned_at=$2,pinned_by=$3 WHERE id=$1`,
          [commentId,pinned ? new Date().toISOString() : null,pinned ? actor : null]);
        await commentEvent(db,id,actor,pinned ? "comment_pinned" : "comment_unpinned",{commentId});
        return pinned ? "pinned" : "unpinned";
      });
    },
    async setIssueCommentMinimized(db, id, commentId, actor, reason) {
      if (reason !== null && !isIssueCommentMinimizedReason(reason)) return "invalid_reason";
      return transaction(db, async () => {
        const comment = await store.getIssueComment(db,commentId);
        if (comment?.issue_id !== id || comment.deleted_at) return "not_found";
        if (reason !== null && comment.pinned_at) return "pinned_conflict";
        if (reason === null ? !comment.minimized_at : comment.minimized_at && comment.minimized_reason === reason) return "unchanged";
        await query(db,p => `UPDATE ${p}_issue_comments SET minimized_at=$2,minimized_by=$3,minimized_reason=$4 WHERE id=$1`,
          [commentId,reason === null ? null : new Date().toISOString(),reason === null ? null : actor,reason]);
        await commentEvent(db,id,actor,reason === null ? "comment_unminimized" : "comment_minimized",
          reason === null ? {commentId} : {commentId,reason});
        return reason === null ? "unminimized" : "minimized";
      });
    },
    async listIssueLabels(db) {
      return (await query<IssueLabelRecord>(db,p => `SELECT * FROM ${p}_issue_labels ORDER BY built_in DESC,id COLLATE "C"`,[])).rows;
    },
    async createIssueLabel(db, input) {
      return (await query<IssueLabelRecord>(db,p => `INSERT INTO ${p}_issue_labels
        (id,name,color,description,built_in,created_at,updated_at) VALUES ($1,$2,$3,$4,0,$5,$5) RETURNING *`,
      [input.id,input.name,input.color,input.description ?? "",new Date().toISOString()])).rows[0];
    },
    async updateIssueLabel(db, id, changes) {
      return transaction(db,async () => {
        const existing = await label(db,id);
        if (!existing) return null;
        if (existing.built_in) throw new Error("Built-in Issue labels cannot be edited");
        if (changes.name === undefined && changes.color === undefined && changes.description === undefined) return existing;
        return (await query<IssueLabelRecord>(db,p => `UPDATE ${p}_issue_labels
          SET name=$2,color=$3,description=$4,updated_at=$5 WHERE id=$1 RETURNING *`,
        [id,changes.name ?? existing.name,changes.color ?? existing.color,changes.description ?? existing.description,new Date().toISOString()])).rows[0];
      });
    },
    async deleteIssueLabel(db, id) {
      return transaction(db,async () => {
        const existing = await label(db,id);
        if (!existing) return false;
        if (existing.built_in) throw new Error("Built-in Issue labels cannot be deleted");
        await query(db,p => `DELETE FROM ${p}_issue_label_links WHERE label_id=$1`,[id]);
        await query(db,p => `DELETE FROM ${p}_issue_labels WHERE id=$1`,[id]);
        return true;
      });
    },
    listIssueMilestones: db => milestones(db),
    async createIssueMilestone(db, input) {
      return transaction(db,async () => {
        const result = await query<{ id: number }>(db,p => `INSERT INTO ${p}_issue_milestones
          (title,description,due_on,state,created_by,created_at,updated_at) VALUES ($1,$2,$3,'open',$4,$5,$5) RETURNING id`,
        [input.title,input.description ?? "",input.dueOn ?? null,input.createdBy,new Date().toISOString()]);
        return (await milestones(db,result.rows[0].id))[0];
      });
    },
    async updateIssueMilestone(db, id, changes) {
      return transaction(db,async () => {
        const existing = (await milestones(db,id))[0];
        if (!existing) return null;
        if (changes.title === undefined && changes.description === undefined && changes.dueOn === undefined && changes.state === undefined) return existing;
        await query(db,p => `UPDATE ${p}_issue_milestones SET title=$2,description=$3,due_on=$4,state=$5,updated_at=$6 WHERE id=$1`,
          [id,changes.title ?? existing.title,changes.description ?? existing.description,
           changes.dueOn === undefined ? existing.due_on : changes.dueOn,changes.state ?? existing.state,new Date().toISOString()]);
        return (await milestones(db,id))[0];
      });
    },
    async deleteIssueMilestone(db, id) {
      return transaction(db,async () => {
        await query(db,p => `UPDATE ${p}_issues SET milestone_id=NULL WHERE milestone_id=$1`,[id]);
        return (await query(db,p => `DELETE FROM ${p}_issue_milestones WHERE id=$1`,[id])).rowCount === 1;
      });
    },
  };
}
