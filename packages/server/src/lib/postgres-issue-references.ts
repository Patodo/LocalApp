import { extractIssueReferenceNumbers, type IssueRecord } from "@localapp/app-foundation/app-db";
import type { IssueStore } from "@localapp/dsh-app-platform/issues-routes";
import type { IssueQuery } from "./postgres-issue-list.js";

type References = Pick<IssueStore, "markIssueDuplicateWithComment" | "unmarkIssueDuplicate" | "reconcileIssueCrossReferences">;

export function postgresIssueReferences(
  query: IssueQuery,
  transaction: <T>(dbPath: string, operation: () => Promise<T>) => Promise<T>,
  store: Pick<IssueStore, "getIssueById" | "getIssueComment" | "insertIssueEvent">,
): References {
  async function duplicateEvent(
    dbPath: string, duplicate: IssueRecord, canonical: IssueRecord, actor: string, commentId?: number,
  ) {
    await query(dbPath, p => `UPDATE ${p}_issues SET updated_at=$3 WHERE id IN ($1,$2)`,
      [duplicate.id, canonical.id, new Date().toISOString()]);
    const payload = {
      duplicateIssueId: duplicate.id, duplicateIssueNumber: duplicate.issue_number,
      canonicalIssueId: canonical.id, canonicalIssueNumber: canonical.issue_number,
      ...(commentId === undefined ? {} : { commentId }),
    };
    const event = commentId === undefined ? "unmarked_as_duplicate" : "marked_as_duplicate";
    await store.insertIssueEvent(dbPath, duplicate.id, actor, event, payload);
    await store.insertIssueEvent(dbPath, canonical.id, actor, event, payload);
  }
  return {
    async markIssueDuplicateWithComment(dbPath, input) {
      return transaction(dbPath, async () => {
        const duplicate = await store.getIssueById(dbPath,input.duplicateIssueId);
        const { rows: [canonical] } = await query<IssueRecord>(dbPath, p => `
          SELECT * FROM ${p}_issues WHERE issue_number=$1`, [input.canonicalIssueNumber]);
        if (!duplicate || !canonical) return "not_found";
        if (duplicate.id === canonical.id) return "self_reference";
        const { rows: [state] } = await query<{ marked: boolean; target_marked: boolean; has_duplicates: boolean }>(dbPath, p => `
          SELECT EXISTS(SELECT 1 FROM ${p}_issue_duplicates WHERE duplicate_issue_id=$1) AS marked,
            EXISTS(SELECT 1 FROM ${p}_issue_duplicates WHERE duplicate_issue_id=$2) AS target_marked,
            EXISTS(SELECT 1 FROM ${p}_issue_duplicates WHERE canonical_issue_id=$1) AS has_duplicates`, [duplicate.id,canonical.id]);
        if (state.marked) return "already_marked";
        if (state.target_marked) return "canonical_is_duplicate";
        if (state.has_duplicates) return "has_duplicates";
        await query(dbPath, p => `INSERT INTO ${p}_issue_duplicates
          (duplicate_issue_id,canonical_issue_id,marked_by,comment_id,created_at) VALUES ($1,$2,$3,$4,$5)`,
        [duplicate.id,canonical.id,input.actorId,input.commentId,new Date().toISOString()]);
        await duplicateEvent(dbPath,duplicate,canonical,input.actorId,input.commentId);
        return "created";
      });
    },
    async unmarkIssueDuplicate(dbPath, duplicateId, canonicalId, actor) {
      return transaction(dbPath, async () => {
        const duplicate = await store.getIssueById(dbPath,duplicateId);
        const canonical = await store.getIssueById(dbPath,canonicalId);
        if (!duplicate || !canonical) return "not_found";
        const result = await query(dbPath, p => `DELETE FROM ${p}_issue_duplicates
          WHERE duplicate_issue_id=$1 AND canonical_issue_id=$2`, [duplicateId,canonicalId]);
        if (!result.rowCount) return "not_found";
        await duplicateEvent(dbPath,duplicate,canonical,actor);
        return "removed";
      });
    },
    async reconcileIssueCrossReferences(dbPath, input) {
      return transaction(dbPath, async () => {
        const source = await store.getIssueById(dbPath,input.sourceIssueId);
        const comment = input.sourceType === "comment" ? await store.getIssueComment(dbPath,input.sourceId) : null;
        const validSource = input.sourceType === "issue"
          ? input.sourceId === input.sourceIssueId
          : comment?.issue_id === input.sourceIssueId && comment.deleted_at === null;
        if (!source || !validSource) throw new Error("Issue cross-reference source not found");
        const desired = (await query<{ id: number }>(dbPath, p => `SELECT id FROM ${p}_issues
          WHERE issue_number=ANY($1::bigint[]) AND id<>$2 ORDER BY id`,
        [extractIssueReferenceNumbers(input.markdown),input.sourceIssueId])).rows.map(row => row.id);
        const values = [input.sourceType,input.sourceId];
        const existing = (await query<{ target_issue_id: number }>(dbPath, p => `SELECT target_issue_id FROM ${p}_issue_cross_references
          WHERE source_type=$1 AND source_id=$2 ORDER BY target_issue_id`,values)).rows.map(row => row.target_issue_id);
        const currentTargets = new Set(existing);
        const desiredTargets = new Set(desired);
        const addedTargetIssueIds = desired.filter(id => !currentTargets.has(id));
        const removedTargetIssueIds = existing.filter(id => !desiredTargets.has(id));
        if (removedTargetIssueIds.length) {
          await query(dbPath, p => `DELETE FROM ${p}_issue_cross_references
            WHERE source_type=$1 AND source_id=$2 AND target_issue_id=ANY($3::bigint[])`, [...values,removedTargetIssueIds]);
        }
        if (addedTargetIssueIds.length) {
          await query(dbPath, p => `INSERT INTO ${p}_issue_cross_references
            (target_issue_id,source_issue_id,source_type,source_id,actor_id,created_at,updated_at)
            SELECT id,$4,$1,$2,$5,$6,$6 FROM unnest($3::bigint[]) AS targets(id)
            ON CONFLICT (source_type,source_id,target_issue_id) DO NOTHING`,
          [...values,addedTargetIssueIds,input.sourceIssueId,input.actorId,new Date().toISOString()]);
        }
        return { addedTargetIssueIds, removedTargetIssueIds };
      });
    },
  };
}
