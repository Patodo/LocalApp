import type { Pool } from "pg";
import type { AnalyticsReader, PageViewEntry, RequestLogEntry } from "@localapp/dsh-app-platform/analytics";

const threshold = "to_char((statement_timestamp() AT TIME ZONE 'UTC') - $1::int * interval '1 day', 'YYYY-MM-DD HH24:MI:SS')";

export class PostgresAnalyticsStore implements AnalyticsReader {
  constructor(private readonly pool: Pool) {}

  async writeBatch(requests: RequestLogEntry[], views: PageViewEntry[]): Promise<void> {
    if (!requests.length && !views.length) return;
    // Both inserts share a statement and its transaction. The batch travels
    // as JSON parameters instead of one database round trip per event.
    await this.pool.query(`
      WITH requests AS (
        INSERT INTO request_logs (path, method, status, duration_ms, user_id, visitor_id)
        SELECT path, method, status, "durationMs", "userId", "visitorId"
        FROM jsonb_to_recordset($1::jsonb)
          AS r(path text, method text, status bigint, "durationMs" bigint, "userId" text, "visitorId" text)
      )
      INSERT INTO page_views (page_path, visitor_id, user_id)
      SELECT "pagePath", "visitorId", "userId"
      FROM jsonb_to_recordset($2::jsonb) AS v("pagePath" text, "visitorId" text, "userId" text)
    `, [JSON.stringify(requests), JSON.stringify(views)]);
  }

  async cleanOldLogs(days = 30): Promise<void> {
    await this.pool.query(`
      WITH requests AS (DELETE FROM request_logs WHERE created_at < ${threshold})
      DELETE FROM page_views WHERE created_at < ${threshold}
    `, [days]);
  }

  async overview(days: number) {
    const { rows: [row] } = await this.pool.query(`
      SELECT count(*) AS requests,
        count(DISTINCT coalesce(visitor_id, user_id)) AS visitors,
        (SELECT count(*) FROM page_views WHERE created_at >= ${threshold}) AS views,
        avg(duration_ms) AS duration,
        count(*) FILTER (WHERE status >= 400) AS errors
      FROM request_logs WHERE created_at >= ${threshold}
    `, [days]);
    const totalRequests = Number(row.requests);
    return {
      totalRequests,
      uniqueVisitors: Number(row.visitors),
      pageViews: Number(row.views),
      avgResponseMs: Math.round(Number(row.duration)),
      errorRate: totalRequests ? Number((Number(row.errors) * 100 / totalRequests).toFixed(1)) : 0,
    };
  }

  async trends(days: number) {
    const { rows } = await this.pool.query(`
      WITH counts AS (
        SELECT left(created_at, 10) AS day, count(*) AS requests, 0 AS views, 0 AS users
          FROM request_logs WHERE created_at >= ${threshold} GROUP BY 1
        UNION ALL
        SELECT left(created_at, 10), 0, count(*), 0
          FROM page_views WHERE created_at >= ${threshold} GROUP BY 1
        UNION ALL
        SELECT left(created_at, 10), 0, 0, count(*)
          FROM users WHERE created_at >= ${threshold} AND provider = 'local' GROUP BY 1
      )
      SELECT day, sum(requests) AS requests, sum(views) AS views, sum(users) AS users
      FROM counts GROUP BY day ORDER BY day
    `, [days]);
    return rows.map(row => ({
      date: row.day as string,
      requests: Number(row.requests),
      pageViews: Number(row.views),
      newUsers: Number(row.users),
    }));
  }

  async pages(days: number, limit: number) {
    const { rows } = await this.pool.query(`
      SELECT page_path, count(*) AS views, count(DISTINCT visitor_id) AS visitors
      FROM page_views WHERE created_at >= ${threshold}
      GROUP BY page_path ORDER BY views DESC, page_path LIMIT $2
    `, [days, limit]);
    return rows.map(row => ({
      pagePath: row.page_path as string, views: Number(row.views), uniqueVisitors: Number(row.visitors),
    }));
  }

  async marketVisits(paths: string[], days: number): Promise<ReadonlyMap<string, number>> {
    const { rows } = await this.pool.query<{ page_path: string; visits: string }>(`
      SELECT page_path, COUNT(*) AS visits FROM page_views
      WHERE created_at >= ${threshold} AND page_path = ANY($2::text[])
      GROUP BY page_path
    `, [days, paths]);
    return new Map(rows.map(row => [row.page_path, Number(row.visits)]));
  }

  async listRecentVisits(userId: string, limit: number) {
    const { rows } = await this.pool.query<{ page_path: string; last_visited_at: string }>(`
      SELECT page_path, max(created_at) AS last_visited_at
      FROM page_views WHERE user_id = $1 GROUP BY page_path
      ORDER BY last_visited_at DESC, page_path LIMIT $2
    `, [userId, limit]);
    return rows.map(row => ({ pagePath: row.page_path, lastVisitedAt: row.last_visited_at }));
  }
}
