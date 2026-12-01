import { MAX_ISSUE_DEPENDENCIES, MAX_ISSUE_SUB_ISSUES, MAX_ISSUE_SUB_ISSUE_DEPTH } from "@localapp/app-foundation/app-db";
import type { IssueStore } from "@localapp/dsh-app-platform/issues-routes";
import type { IssueQuery } from "./postgres-issue-list.js";

type Relations = Pick<IssueStore, "addIssueSubIssue" | "removeIssueSubIssue" |
  "reprioritizeIssueSubIssue" | "listIssueAncestorIds" | "addIssueDependency" | "removeIssueDependency">;

export function postgresIssueRelations(
  query: IssueQuery,
  transaction: <T>(dbPath: string, operation: () => Promise<T>) => Promise<T>,
  store: Pick<IssueStore, "getIssueById" | "insertIssueEvent">,
): Relations {
  async function touch(dbPath: string, ids: number[]) {
    await query(dbPath, p => `UPDATE ${p}_issues SET updated_at=$2 WHERE id=ANY($1::bigint[])`,
      [ids, new Date().toISOString()]);
  }
  async function order(dbPath: string, parent: number) {
    return (await query<{ child_issue_id: number }>(dbPath, p => `SELECT child_issue_id FROM ${p}_issue_sub_issues
      WHERE parent_issue_id=$1 ORDER BY position,child_issue_id`, [parent])).rows.map(row => row.child_issue_id);
  }
  async function reorder(dbPath: string, parent: number, ids: number[]) {
    await query(dbPath, p => `UPDATE ${p}_issue_sub_issues AS r SET position=positions.ordinal-1
      FROM unnest($2::bigint[]) WITH ORDINALITY AS positions(id,ordinal)
      WHERE r.parent_issue_id=$1 AND r.child_issue_id=positions.id`, [parent, ids]);
  }
  async function ancestors(dbPath: string, id: number) {
    return (await query<{ id: number }>(dbPath, p => `WITH RECURSIVE parents(id,visited,depth) AS (
      SELECT $1::bigint,ARRAY[$1::bigint],0
      UNION ALL
      SELECT r.parent_issue_id,a.visited||r.parent_issue_id,a.depth+1
      FROM parents a JOIN ${p}_issue_sub_issues r ON r.child_issue_id=a.id
      WHERE a.depth<$2 AND NOT r.parent_issue_id=ANY(a.visited)
    ) SELECT id FROM parents WHERE depth>0 ORDER BY depth`, [id,MAX_ISSUE_SUB_ISSUE_DEPTH])).rows.map(row => row.id);
  }
  return {
    listIssueAncestorIds: ancestors,
    async addIssueSubIssue(dbPath, parentId, childId, actor) {
      return transaction(dbPath, async () => {
        if (parentId === childId) return "self_reference";
        const parent = await store.getIssueById(dbPath,parentId);
        const child = await store.getIssueById(dbPath,childId);
        if (!parent || !child) return "not_found";
        const existing = await ancestors(dbPath,childId);
        if (existing[0] === parentId) return "duplicate";
        if (existing.length) return "has_parent";
        const parents = await ancestors(dbPath,parentId);
        if (parents.includes(childId)) return "cycle";
        const { rows: [limits] } = await query<{ children: number; height: number }>(dbPath, p => `
          WITH RECURSIVE subtree(id,depth) AS (
            SELECT $2::bigint,1
            UNION ALL
            SELECT r.child_issue_id,s.depth+1 FROM subtree s JOIN ${p}_issue_sub_issues r ON r.parent_issue_id=s.id
            WHERE s.depth<=$3
          ) SELECT (SELECT count(*) FROM ${p}_issue_sub_issues WHERE parent_issue_id=$1) AS children,
            max(depth) AS height FROM subtree`, [parentId,childId,MAX_ISSUE_SUB_ISSUE_DEPTH]);
        if (limits.children >= MAX_ISSUE_SUB_ISSUES) return "limit";
        if (parents.length + 1 + limits.height > MAX_ISSUE_SUB_ISSUE_DEPTH) return "depth";
        await query(dbPath, p => `INSERT INTO ${p}_issue_sub_issues (parent_issue_id,child_issue_id,position,added_by,created_at)
          SELECT $1,$2,COALESCE(max(position),-1)+1,$3,$4 FROM ${p}_issue_sub_issues WHERE parent_issue_id=$1`,
        [parentId,childId,actor,new Date().toISOString()]);
        await touch(dbPath,[parentId,childId]);
        await store.insertIssueEvent(dbPath,parentId,actor,"sub_issue_added",{ childIssueId:childId,childIssueNumber:child.issue_number });
        await store.insertIssueEvent(dbPath,childId,actor,"parent_added",{ parentIssueId:parentId,parentIssueNumber:parent.issue_number });
        return "added";
      });
    },
    async removeIssueSubIssue(dbPath, parentId, childId, actor) {
      return transaction(dbPath, async () => {
        const parent = await store.getIssueById(dbPath,parentId);
        const child = await store.getIssueById(dbPath,childId);
        if (!parent || !child) return "not_found";
        const removed = await query(dbPath, p => `DELETE FROM ${p}_issue_sub_issues WHERE parent_issue_id=$1 AND child_issue_id=$2`, [parentId,childId]);
        if (!removed.rowCount) return "not_found";
        await reorder(dbPath,parentId,await order(dbPath,parentId));
        await touch(dbPath,[parentId,childId]);
        await store.insertIssueEvent(dbPath,parentId,actor,"sub_issue_removed",{ childIssueId:childId,childIssueNumber:child.issue_number });
        await store.insertIssueEvent(dbPath,childId,actor,"parent_removed",{ parentIssueId:parentId,parentIssueNumber:parent.issue_number });
        return "removed";
      });
    },
    async reprioritizeIssueSubIssue(dbPath, parentId, childId, afterIssueId, actor) {
      return transaction(dbPath, async () => {
        if (childId === afterIssueId) return "self_after";
        if (!await store.getIssueById(dbPath,parentId)) return "parent_not_found";
        const current = await order(dbPath,parentId);
        const index = current.indexOf(childId);
        if (index < 0) return "child_not_found";
        if (afterIssueId !== null && !current.includes(afterIssueId)) return "after_not_found";
        const previousAfterIssueId = current[index-1] ?? null;
        if (previousAfterIssueId === afterIssueId) return "unchanged";
        current.splice(index,1);
        const position = afterIssueId === null ? 0 : current.indexOf(afterIssueId)+1;
        current.splice(position,0,childId);
        await reorder(dbPath,parentId,current);
        await touch(dbPath,[parentId]);
        await store.insertIssueEvent(dbPath,parentId,actor,"sub_issue_reordered",{ childIssueId:childId,afterIssueId,previousAfterIssueId,position });
        return "reordered";
      });
    },
    async addIssueDependency(dbPath, blockedId, blockingId, actor) {
      return transaction(dbPath, async () => {
        if (blockedId === blockingId) return "self_reference";
        const blocked = await store.getIssueById(dbPath,blockedId);
        const blocking = await store.getIssueById(dbPath,blockingId);
        if (!blocked || !blocking) return "not_found";
        const { rows: [state] } = await query<{ duplicate: boolean; cycle: boolean; blocked: number; blocking: number }>(dbPath, p => `
          WITH RECURSIVE reachable(id) AS (
            SELECT $1::bigint
            UNION
            SELECT r.blocked_issue_id FROM ${p}_issue_dependencies r JOIN reachable n ON r.blocking_issue_id=n.id
          ) SELECT EXISTS(SELECT 1 FROM ${p}_issue_dependencies WHERE blocked_issue_id=$1 AND blocking_issue_id=$2) AS duplicate,
            EXISTS(SELECT 1 FROM reachable WHERE id=$2) AS cycle,
            (SELECT count(*) FROM ${p}_issue_dependencies WHERE blocked_issue_id=$1) AS blocked,
            (SELECT count(*) FROM ${p}_issue_dependencies WHERE blocking_issue_id=$2) AS blocking`, [blockedId,blockingId]);
        if (state.duplicate) return "duplicate";
        if (state.cycle) return "cycle";
        if (Math.max(state.blocked,state.blocking) >= MAX_ISSUE_DEPENDENCIES) return "limit";
        await query(dbPath, p => `INSERT INTO ${p}_issue_dependencies (blocked_issue_id,blocking_issue_id,added_by,created_at)
          VALUES ($1,$2,$3,$4)`, [blockedId,blockingId,actor,new Date().toISOString()]);
        await touch(dbPath,[blockedId,blockingId]);
        await store.insertIssueEvent(dbPath,blockedId,actor,"dependency_blocked_by_added",{ blockingIssueId:blockingId,blockingIssueNumber:blocking.issue_number });
        await store.insertIssueEvent(dbPath,blockingId,actor,"dependency_blocking_added",{ blockedIssueId:blockedId,blockedIssueNumber:blocked.issue_number });
        return "added";
      });
    },
    async removeIssueDependency(dbPath, blockedId, blockingId, actor) {
      return transaction(dbPath, async () => {
        const blocked = await store.getIssueById(dbPath,blockedId);
        const blocking = await store.getIssueById(dbPath,blockingId);
        if (!blocked || !blocking) return "not_found";
        const removed = await query(dbPath, p => `DELETE FROM ${p}_issue_dependencies WHERE blocked_issue_id=$1 AND blocking_issue_id=$2`,
          [blockedId,blockingId]);
        if (!removed.rowCount) return "not_found";
        await touch(dbPath,[blockedId,blockingId]);
        await store.insertIssueEvent(dbPath,blockedId,actor,"dependency_blocked_by_removed",{ blockingIssueId:blockingId,blockingIssueNumber:blocking.issue_number });
        await store.insertIssueEvent(dbPath,blockingId,actor,"dependency_blocking_removed",{ blockedIssueId:blockedId,blockedIssueNumber:blocked.issue_number });
        return "removed";
      });
    },
  };
}
