import type { Pool, PoolClient } from "pg";
import {
  preparePostgresNamedSqlPlan,
  type BackendContract,
  type NamedSqlPostgresTransaction,
} from "@localapp/app-foundation/backend-contract";

type StatementKind = "query" | "mutation";
type PolicyCommand = "a" | "w" | "d";

export interface PostgresNamedSqlActivationIssue {
  kind: StatementKind;
  name: string;
  code?: string;
  message: string;
}

interface PlanNode {
  "Node Type"?: string;
  "Relation Name"?: string;
  Schema?: string;
  Operation?: "Insert" | "Update" | "Delete";
  "Conflict Resolution"?: "NOTHING" | "UPDATE";
  Plans?: PlanNode[];
  Output?: string[];
}

const mutationPolicy: Record<NonNullable<PlanNode["Operation"]>, PolicyCommand> = {
  Insert: "a",
  Update: "w",
  Delete: "d",
};

export async function checkPostgresNamedSqlActivation(
  pool: Pool,
  expectedRole: string,
  contract: BackendContract,
  sqlFor: NonNullable<NamedSqlPostgresTransaction["sqlFor"]>,
): Promise<PostgresNamedSqlActivationIssue[]> {
  const statements: { kind: StatementKind; name: string }[] = [
    ...Object.keys(contract.queries).map(name => ({ kind: "query" as const, name })),
    ...Object.keys(contract.mutations).map(name => ({ kind: "mutation" as const, name })),
  ];
  if (!statements.length) return [];

  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '3s'");
    await client.query("SET LOCAL lock_timeout = '1s'");
    const { rows: [session] } = await client.query<{ role: string; version: number }>(
      "SELECT session_user::text AS role, current_setting('server_version_num')::integer AS version",
    );
    if (session.role !== expectedRole) throw new Error("PostgreSQL preflight connected as the wrong application role");

    // A generic plan keeps bindings symbolic. PostgreSQL 15 and earlier still check
    // privileges with an ordinary plan, using null binds to avoid sample-specific types.
    const generic = session.version >= 160000 ? "GENERIC_PLAN TRUE, " : "";
    const issues: PostgresNamedSqlActivationIssue[] = [];
    for (const statement of statements) {
      await client.query("SAVEPOINT localapp_named_sql_check");
      try {
        const { sql, parameterCount } = preparePostgresNamedSqlPlan(contract, statement.kind, statement.name, sqlFor);
        const command = statement.kind === "query" ? `DECLARE localapp_named_sql NO SCROLL CURSOR FOR ${sql}` : sql;
        const query = {
          text: `EXPLAIN (${generic}VERBOSE TRUE, FORMAT JSON, COSTS OFF) ${command}`,
          values: Array<null>(parameterCount).fill(null),
          // Reject multiple statements even when there are no parameters.
          queryMode: "extended" as const,
        };
        const { rows: [row] } = await client.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(query);
        const plan = row["QUERY PLAN"][0].Plan;
        const privilegeIssues = await checkPlanPrivileges(client, plan);
        issues.push(...privilegeIssues.map(message => ({ ...statement, code: "42501", message })));
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        issues.push({
          ...statement,
          code: typeof code === "string" ? code : undefined,
          message: error instanceof Error ? error.message : "PostgreSQL could not plan this statement",
        });
      } finally {
        // Release planner locks before checking another statement.
        await client.query("ROLLBACK TO SAVEPOINT localapp_named_sql_check");
        await client.query("RELEASE SAVEPOINT localapp_named_sql_check");
      }
    }
    return issues;
  } finally {
    try {
      await client.query("ROLLBACK");
      client.release();
    } catch (error) {
      client.release(error instanceof Error ? error : true);
      throw error;
    }
  }
}

async function checkPlanPrivileges(client: PoolClient, plan: PlanNode): Promise<string[]> {
  const issues: string[] = [];
  if (plan["Node Type"] === "ModifyTable" && plan.Schema && plan["Relation Name"] && plan.Operation) {
    const commands = [mutationPolicy[plan.Operation]];
    if (plan["Conflict Resolution"] === "UPDATE") commands.push("w");
    const { rows } = await client.query<{ command: PolicyCommand }>(`
      SELECT requested.command
      FROM pg_class relation
      JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
      CROSS JOIN unnest($3::text[]) AS requested(command)
      WHERE namespace.nspname = $1 AND relation.relname = $2
        AND row_security_active(relation.oid)
        AND NOT EXISTS (
          SELECT FROM pg_policy policy
          WHERE policy.polrelid = relation.oid AND policy.polpermissive
            AND policy.polcmd::text IN (requested.command, '*')
            AND EXISTS (
              SELECT FROM unnest(policy.polroles) AS permitted(role_id)
              WHERE CASE WHEN role_id = 0 THEN true ELSE pg_has_role(role_id, 'USAGE') END
            )
        )
    `, [plan.Schema, plan["Relation Name"], commands]);
    for (const { command } of rows) {
      const operation = Object.entries(mutationPolicy).find(([, value]) => value === command)?.[0].toUpperCase();
      issues.push(`Missing row-level ${operation} policy for ${plan.Schema}.${plan["Relation Name"]}`);
    }
  }
  const sequences = new Set<string>();
  collectSequenceExpressions(plan, sequences);
  if (sequences.size) {
    const { rows } = await client.query<{ name: string }>(`
      SELECT sequence.name FROM unnest($1::text[]) AS sequence(name)
      WHERE NOT (
        has_sequence_privilege(sequence.name, 'USAGE')
        OR has_sequence_privilege(sequence.name, 'UPDATE')
      )
    `, [[...sequences]]);
    for (const { name } of rows) issues.push(`permission denied for sequence ${name}`);
  }
  return issues;
}

function collectSequenceExpressions(plan: PlanNode, sequences: Set<string>): void {
  for (const expression of plan.Output ?? []) {
    // Ordinary serial defaults appear as a nextval expression. PostgreSQL
    // identity columns, which do not require a separate sequence grant, do not.
    const match = /^(?:pg_catalog\.)?nextval\('((?:[^']|'')+)'::regclass\)$/.exec(expression);
    if (match) sequences.add(match[1].replaceAll("''", "'"));
  }
  for (const child of plan.Plans ?? []) collectSequenceExpressions(child, sequences);
}
