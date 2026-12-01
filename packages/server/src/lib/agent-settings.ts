import { AgentSettingsStore as PluginSettingsStore, createSqliteSettingsPersistence } from "@localapp/dsh-agent-settings/settings";
import { PUBLIC_AGENT_SKILLS } from "./public-agent-skills.js";
import { getDb, flushMetaDb } from "./meta-sqlite.js";
export * from "@localapp/dsh-agent-settings/settings";
import type { AsyncSettingsPersistence } from "@localapp/dsh-agent-settings/settings";
import type { Pool } from "pg";

export function postgresAgentSettings(pool: Pool): AsyncSettingsPersistence {
  return {
    async users() {
      return (await pool.query<{ user_id: string }>("SELECT user_id FROM agent_user_settings")).rows.map(row => row.user_id);
    },
    async read(userId) {
      return (await pool.query<{ value: string }>("SELECT value FROM agent_user_settings WHERE user_id = $1", [userId])).rows[0]?.value;
    },
    async write(userId, value) {
      await pool.query(`INSERT INTO agent_user_settings(user_id, value) VALUES ($1, $2)
        ON CONFLICT(user_id) DO UPDATE SET value = excluded.value`, [userId, value]);
    },
  };
}

export function createAgentSettingsOptions(dataDir: string, postgres?: AsyncSettingsPersistence) {
  return [dataDir, postgres ? undefined : createSqliteSettingsPersistence({ database: getDb, flush: flushMetaDb }),
    PUBLIC_AGENT_SKILLS.map(skill => skill.id), postgres] as const;
}

/** Existing Server connection; schema, encryption and persistence belong to the plugin. */
export class AgentSettingsStore extends PluginSettingsStore {
  constructor(dataDir: string, postgres?: AsyncSettingsPersistence) {
    super(...createAgentSettingsOptions(dataDir, postgres));
  }
}
