import { ISSUE_SEARCH_SCOPES, type IssueListItem, type IssueListOptions, type IssueListResult } from "@localapp/app-foundation/app-db";
import type { QueryResult, QueryResultRow } from "pg";

export type IssueQuery = <Row extends QueryResultRow>(
  path: string, sql: (prefix: string) => string, values: unknown[],
) => Promise<QueryResult<Row>>;

type Filter = { sql: string; values: unknown[] };
function issueFilters(prefix: string, options: IssueListOptions) {
  const filters: Filter[] = [];
  const add = (sql: string, ...values: unknown[]) => filters.push({ sql, values });
  if (options.q) {
    const pattern = `%${options.q.replace(/[A-Z]/g, letter => letter.toLowerCase()).replace(/[\\%_]/g, "\\$&")}%`;
    const scopes = options.searchIn?.length ? options.searchIn : ISSUE_SEARCH_SCOPES;
    const terms: string[] = [];
    // SQLite LIKE folds ASCII only. PostgreSQL ILIKE also folds non-ASCII
    // characters in some locales, so make the matching rule explicit.
    const matches = (column: string) =>
      `translate(${column},'ABCDEFGHIJKLMNOPQRSTUVWXYZ','abcdefghijklmnopqrstuvwxyz') COLLATE "C" LIKE ?`;
    if (scopes.includes("title")) terms.push(matches("i.title"));
    if (scopes.includes("body")) terms.push(matches("i.description"));
    if (scopes.includes("comments")) terms.push(`EXISTS (SELECT 1 FROM ${prefix}_issue_comments c
      WHERE c.issue_id=i.id AND c.deleted_at IS NULL AND ${matches("c.body")})`);
    if (terms.length) add(`(${terms.join(" OR ")})`, ...terms.map(() => pattern));
  }
  if (options.label === "none") add(`NOT EXISTS (SELECT 1 FROM ${prefix}_issue_label_links l WHERE l.issue_id=i.id)`);
  else if (options.label) add(`EXISTS (SELECT 1 FROM ${prefix}_issue_label_links l WHERE l.issue_id=i.id AND l.label_id=?)`, options.label);
  if (options.issueType) add("i.issue_type=?", options.issueType);
  if (options.author) add("i.reporter_id=?", options.author);
  if (options.participant) add(`(i.reporter_id=?
    OR EXISTS (SELECT 1 FROM ${prefix}_issue_comments c WHERE c.issue_id=i.id AND c.deleted_at IS NULL AND c.author_id=?)
    OR EXISTS (SELECT 1 FROM ${prefix}_issue_events e WHERE e.issue_id=i.id AND e.actor_id=? AND e.event_type NOT IN ('subscribed','unsubscribed'))
    OR EXISTS (SELECT 1 FROM ${prefix}_issue_assignees a WHERE a.issue_id=i.id AND a.user_id=?))`,
  ...Array(4).fill(options.participant));
  if (options.assignee === "none") add(`NOT EXISTS (SELECT 1 FROM ${prefix}_issue_assignees a WHERE a.issue_id=i.id)`);
  else if (options.assignee) add(`EXISTS (SELECT 1 FROM ${prefix}_issue_assignees a WHERE a.issue_id=i.id AND a.user_id=?)`, options.assignee);
  if (options.milestone === "none") add("i.milestone_id IS NULL");
  else if (options.milestone !== undefined) add("i.milestone_id=?", options.milestone);
  if (options.reason === "completed") add("(i.state_reason='completed' OR i.state_reason IS NULL)");
  if (options.reason === "not_planned") add("i.state_reason='not_planned'");
  if (options.subscriberId) add(`EXISTS (SELECT 1 FROM ${prefix}_issue_subscriptions s WHERE s.issue_id=i.id AND s.user_id=?)`, options.subscriberId);
  if (options.mentionedUserId) add(`EXISTS (SELECT 1 FROM ${prefix}_issue_mentions m WHERE m.issue_id=i.id AND m.user_id=?)`, options.mentionedUserId);
  if (options.locked !== undefined) add(options.locked ? "i.locked_at IS NOT NULL" : "i.locked_at IS NULL");
  return filters;
}

function where(filters: Filter[], values: unknown[]) {
  const terms = filters.map(filter => {
    let index = 0;
    return filter.sql.replace(/\?/g, () => `$${values.push(filter.values[index++])}`);
  });
  return terms.length ? `WHERE ${terms.join(" AND ")}` : "";
}

export async function listPostgresIssues(
  query: IssueQuery, dbPath: string, options: IssueListOptions = {},
): Promise<IssueListResult> {
  const limit = Number.isInteger(options.limit) ? Math.min(Math.max(options.limit!, 1), 100) : 25;
  const offset = Number.isInteger(options.offset) && options.offset! >= 0 ? options.offset! : 0;
  const sortColumns = { activity: "last_activity_at", created: "i.created_at", updated: "i.updated_at", comments: "comment_count" };
  const sort = options.sort && Object.hasOwn(sortColumns, options.sort) ? sortColumns[options.sort] : sortColumns.activity;
  const direction = options.direction === "asc" ? "ASC" : "DESC";
  const status = options.status ? [{ sql: "i.status=?", values: [options.status] }] : [];
  const select = async (pinned: boolean) => {
    const values: unknown[] = [];
    return (await query<IssueListItem>(dbPath, prefix => {
      const filters = pinned ? "WHERE i.pinned_at IS NOT NULL" : where([...issueFilters(prefix, options), ...status], values);
      const order = pinned ? "i.pinned_at DESC" : `${sort} ${direction}`;
      const page = pinned ? "LIMIT 3" : `LIMIT $${values.push(limit)} OFFSET $${values.push(offset)}`;
      return `WITH ranked AS (
        SELECT i.*, (SELECT count(*) FROM ${prefix}_issue_comments c
          WHERE c.issue_id=i.id AND c.deleted_at IS NULL) AS comment_count,
          GREATEST(COALESCE(i.updated_at,i.created_at),
            (SELECT max(c.created_at) FROM ${prefix}_issue_comments c WHERE c.issue_id=i.id AND c.deleted_at IS NULL),
            (SELECT max(e.created_at) FROM ${prefix}_issue_events e WHERE e.issue_id=i.id
              AND e.event_type NOT IN ('subscribed','unsubscribed'))) AS last_activity_at
        FROM ${prefix}_issues i ${filters}
        ORDER BY ${order},i.issue_number DESC ${page}
      )
      SELECT i.*,
        EXISTS (SELECT 1 FROM ${prefix}_issue_dependencies d JOIN ${prefix}_issues blocker ON blocker.id=d.blocking_issue_id
          WHERE d.blocked_issue_id=i.id AND blocker.status='open')::int AS is_blocked,
        EXISTS (SELECT 1 FROM ${prefix}_issue_duplicates d WHERE d.duplicate_issue_id=i.id)::int AS is_duplicate,
        ARRAY(SELECT participant FROM (
          SELECT i.reporter_id AS participant
          UNION SELECT c.author_id FROM ${prefix}_issue_comments c WHERE c.issue_id=i.id AND c.deleted_at IS NULL
          UNION SELECT e.actor_id FROM ${prefix}_issue_events e WHERE e.issue_id=i.id AND e.event_type NOT IN ('subscribed','unsubscribed')
          UNION SELECT a.user_id FROM ${prefix}_issue_assignees a WHERE a.issue_id=i.id
        ) members ORDER BY participant COLLATE "C") AS participant_ids,
        ARRAY(SELECT a.user_id FROM ${prefix}_issue_assignees a WHERE a.issue_id=i.id ORDER BY a.user_id COLLATE "C") AS assignee_ids,
        COALESCE((SELECT json_agg(l ORDER BY l.id COLLATE "C") FROM ${prefix}_issue_label_links link
          JOIN ${prefix}_issue_labels l ON l.id=link.label_id WHERE link.issue_id=i.id),'[]'::json) AS labels
      FROM ranked i ORDER BY ${order},i.issue_number DESC`;
    }, values)).rows;
  };
  const data = await select(false);
  const pinned = await select(true);
  const values: unknown[] = [];
  const count = await query<{ total:number; open:number; closed:number }>(dbPath, prefix => {
    const selectedStatus = options.status ? `WHERE i.status=$${values.push(options.status)}` : "";
    const scoped = where(issueFilters(prefix, options), values);
    return `SELECT count(*) FILTER (${selectedStatus || "WHERE true"}) AS total,
      count(*) FILTER (WHERE i.status='open') AS open,
      count(*) FILTER (WHERE i.status='closed') AS closed FROM ${prefix}_issues i ${scoped}`;
  }, values);
  return { data, pinned, meta: { ...count.rows[0], limit, offset } };
}
