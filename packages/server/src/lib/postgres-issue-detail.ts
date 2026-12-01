import type {
  IssueAttachmentRecord, IssueCollaborationMetadata, IssueCommentRecord, IssueCrossReferenceRecord,
  IssueDependencyItem, IssueDetail, IssueDuplicateItem, IssueEventRecord, IssueReactionRecord,
  IssueRecord, IssueSubIssueItem, IssueSubIssueListResult, IssueTimelineItem,
} from "@localapp/app-foundation/app-db";
import type { IssueQuery } from "./postgres-issue-list.js";

export function postgresIssueDetail(query: IssueQuery) {
  async function getIssueCollaborationMetadata(dbPath: string, issueId: number): Promise<IssueCollaborationMetadata> {
    const { rows: [row] } = await query<IssueCollaborationMetadata>(dbPath, p => `
      SELECT COALESCE((SELECT json_agg(l ORDER BY l.id COLLATE "C") FROM ${p}_issue_label_links link
          JOIN ${p}_issue_labels l ON l.id=link.label_id WHERE link.issue_id=i.id), '[]'::json) AS labels,
        ARRAY(SELECT a.user_id FROM ${p}_issue_assignees a WHERE a.issue_id=i.id ORDER BY a.user_id COLLATE "C") AS assignee_ids,
        ARRAY(SELECT s.user_id FROM ${p}_issue_subscriptions s WHERE s.issue_id=i.id ORDER BY s.user_id COLLATE "C") AS subscriber_ids,
        ARRAY(SELECT participant FROM (
          SELECT i.reporter_id AS participant
          UNION SELECT c.author_id FROM ${p}_issue_comments c WHERE c.issue_id=i.id AND c.deleted_at IS NULL
          UNION SELECT e.actor_id FROM ${p}_issue_events e WHERE e.issue_id=i.id AND e.event_type NOT IN ('subscribed','unsubscribed')
          UNION SELECT a.user_id FROM ${p}_issue_assignees a WHERE a.issue_id=i.id
        ) members ORDER BY participant COLLATE "C") AS participant_ids
      FROM ${p}_issues i WHERE i.id=$1`, [issueId]);
    if (!row) throw new Error(`Issue ${issueId} not found`);
    return row;
  }

  async function listIssueSubIssues(dbPath: string, parentId: number): Promise<IssueSubIssueListResult> {
    const { rows } = await query<Omit<IssueSubIssueItem, "child_percent">>(dbPath, p => `
      SELECT i.*, r.position, r.added_by, r.created_at AS relation_created_at,
        children.child_count, children.completed_child_count,
        ARRAY(SELECT a.user_id FROM ${p}_issue_assignees a WHERE a.issue_id=i.id ORDER BY a.user_id COLLATE "C") AS assignee_ids
      FROM ${p}_issue_sub_issues r JOIN ${p}_issues i ON i.id=r.child_issue_id
      CROSS JOIN LATERAL (
        SELECT count(*) AS child_count, count(*) FILTER (WHERE child.status='closed') AS completed_child_count
        FROM ${p}_issue_sub_issues next LEFT JOIN ${p}_issues child ON child.id=next.child_issue_id
        WHERE next.parent_issue_id=i.id
      ) children
      WHERE r.parent_issue_id=$1 ORDER BY r.position, i.issue_number`, [parentId]);
    const percent = (completed: number, total: number) => total ? Math.round(completed / total * 100) : 0;
    const items = rows.map(row => ({ ...row, child_percent: percent(row.completed_child_count, row.child_count) }));
    const completed = items.filter(item => item.status === "closed").length;
    return { items, summary: { total: items.length, completed, percent: percent(completed, items.length) } };
  }

  async function getIssueDetail(dbPath: string, key: number, byNumber = false): Promise<IssueDetail | null> {
    const { rows: [issue] } = await query<IssueRecord>(dbPath, p => `SELECT i.*,
      (SELECT count(*) FROM ${p}_issue_revisions r
       WHERE r.issue_id=i.id AND r.target_type='issue' AND r.target_id=i.id) AS revision_count
      FROM ${p}_issues i WHERE i.${byNumber ? "issue_number" : "id"}=$1`, [key]);
    if (!issue) return null;
    const values = [issue.id];
    const dependencies = (from: "blocking_issue_id" | "blocked_issue_id", to: "blocking_issue_id" | "blocked_issue_id") =>
      query<IssueDependencyItem>(dbPath, p => `
        SELECT i.*, r.added_by, r.created_at AS relation_created_at,
          ARRAY(SELECT a.user_id FROM ${p}_issue_assignees a WHERE a.issue_id=i.id ORDER BY a.user_id COLLATE "C") AS assignee_ids
        FROM ${p}_issue_dependencies r JOIN ${p}_issues i ON i.id=r.${to}
        WHERE r.${from}=$1 ORDER BY CASE i.status WHEN 'open' THEN 0 ELSE 1 END,i.issue_number`, values);
    const duplicateRows = (from: "canonical_issue_id" | "duplicate_issue_id", to: "canonical_issue_id" | "duplicate_issue_id") =>
      query<IssueDuplicateItem>(dbPath, p => `
        SELECT i.*,r.marked_by,r.comment_id,r.created_at AS relation_created_at
        FROM ${p}_issue_duplicates r JOIN ${p}_issues i ON i.id=r.${to}
        WHERE r.${from}=$1 ORDER BY i.issue_number`, values);
    const comments = await query<IssueCommentRecord>(dbPath, p => `SELECT c.*,(SELECT count(*) FROM ${p}_issue_revisions r
        WHERE r.issue_id=c.issue_id AND r.target_type='comment' AND r.target_id=c.id) AS revision_count
        FROM ${p}_issue_comments c WHERE c.issue_id=$1 ORDER BY c.created_at,c.id`, values);
    const events = await query<IssueEventRecord>(dbPath, p => `SELECT * FROM ${p}_issue_events WHERE issue_id=$1 ORDER BY created_at,id`, values);
    const references = await query<Omit<IssueCrossReferenceRecord, "excerpt"> & { source_markdown: string }>(dbPath, p => `
        SELECT r.id,r.target_issue_id,r.source_issue_id,i.issue_number AS source_issue_number,i.title AS source_issue_title,
          i.status AS source_issue_status,r.source_type,r.source_id,
          CASE WHEN r.source_type='comment' THEN r.source_id END AS source_comment_id,r.actor_id,
          CASE WHEN r.source_type='comment' THEN c.body ELSE i.description END AS source_markdown,r.created_at,r.updated_at
        FROM ${p}_issue_cross_references r JOIN ${p}_issues i ON i.id=r.source_issue_id
        LEFT JOIN ${p}_issue_comments c ON r.source_type='comment' AND c.id=r.source_id AND c.deleted_at IS NULL
        WHERE r.target_issue_id=$1 AND (r.source_type='issue' OR c.id IS NOT NULL) ORDER BY r.created_at,r.id`, values);
    const attachments = await query<IssueAttachmentRecord>(dbPath, p => `SELECT * FROM ${p}_issue_attachments WHERE issue_id=$1 AND deleted_at IS NULL ORDER BY created_at,id`, values);
    const reactions = await query<IssueReactionRecord>(dbPath, p => `SELECT r.* FROM ${p}_issue_reactions r LEFT JOIN ${p}_issue_comments c ON c.id=r.comment_id
        WHERE r.issue_id=$1 AND (r.comment_id=0 OR (c.issue_id=$1 AND c.deleted_at IS NULL))
        ORDER BY r.comment_id,r.content COLLATE "C",r.user_id COLLATE "C"`, values);
    const parent = await query<IssueRecord>(dbPath, p => `SELECT i.* FROM ${p}_issue_sub_issues r JOIN ${p}_issues i ON i.id=r.parent_issue_id WHERE r.child_issue_id=$1`, values);
    const sub = await listIssueSubIssues(dbPath, issue.id);
    const blockedBy = await dependencies("blocked_issue_id", "blocking_issue_id");
    const blocking = await dependencies("blocking_issue_id", "blocked_issue_id");
    const duplicateOf = await duplicateRows("duplicate_issue_id", "canonical_issue_id");
    const duplicates = await duplicateRows("canonical_issue_id", "duplicate_issue_id");
    const collaboration = await getIssueCollaborationMetadata(dbPath, issue.id);
    const timeline: IssueTimelineItem[] = [
      ...comments.rows.map(comment => ({ kind: "comment" as const, comment })),
      ...events.rows.map(event => ({ kind: "event" as const, event })),
      ...references.rows.map(({ source_markdown, ...reference }) => ({
        kind: "cross_reference" as const,
        crossReference: { ...reference, excerpt: Array.from((source_markdown ?? "").replace(/\s+/g, " ").trim()).slice(0, 180).join("") },
      })),
    ];
    const rank = { comment: 0, event: 1, cross_reference: 2 };
    const record = (item: IssueTimelineItem) =>
      item.kind === "comment" ? item.comment : item.kind === "event" ? item.event : item.crossReference;
    timeline.sort((a, b) => record(a).created_at.localeCompare(record(b).created_at) ||
      rank[a.kind] - rank[b.kind] || record(a).id - record(b).id);
    const unresolvedBlockers = blockedBy.rows.filter(row => row.status === "open").length;
    return {
      issue, timeline, attachments: attachments.rows, collaboration, reactions: reactions.rows,
      parent: parent.rows[0] ?? null, subIssues: sub.items, subIssueSummary: sub.summary,
      blockedBy: blockedBy.rows, blocking: blocking.rows,
      dependencySummary: { blockedBy: blockedBy.rows.length, blocking: blocking.rows.length, unresolvedBlockers, isBlocked: unresolvedBlockers > 0 },
      duplicateOf: duplicateOf.rows[0] ?? null, duplicates: duplicates.rows,
    };
  }

  return { getIssueDetail, getIssueCollaborationMetadata, listIssueSubIssues };
}
