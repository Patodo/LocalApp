import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { peerFromRow } from "@localapp/dsh-app-sync/peer-records";
import {
  publicPeer, type CreatePeerInput, type UpdatePeerInput, type PeerSecrets,
  type PeerCheckTarget, type PeerVerification, type RecordVerificationResult,
} from "@localapp/dsh-app-sync/peer-store";

type Row = Record<string, unknown>;

export class PostgresPeerStore {
  constructor(private readonly pool: Pool, private readonly secrets: PeerSecrets) {}

  async create(input: CreatePeerInput) {
    const id = randomUUID();
    const { rows: [row] } = await this.pool.query<Row>(
      `INSERT INTO peers (id,name,base_url,credential,accept_insecure_http,connection_version,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,1,$6,$6) RETURNING *`,
      [id,input.name,input.baseUrl,this.secrets.seal(input.apiKey,id),Number(input.acceptInsecureHttp),new Date().toISOString()],
    );
    return publicPeer(peerFromRow(row));
  }

  async listPublic() {
    const { rows } = await this.pool.query<Row>("SELECT * FROM peers ORDER BY created_at,id");
    return rows.map(row => publicPeer(peerFromRow(row)));
  }

  async getPublic(id: string) {
    const peer = await this.get(id);
    return peer ? publicPeer(peer) : null;
  }

  async findIdByName(name: string) {
    const { rows: [row] } = await this.pool.query<{ id: string }>(
      "SELECT id FROM peers WHERE name=$1 ORDER BY created_at,id LIMIT 1", [name],
    );
    return row?.id ?? null;
  }

  async update(id: string, input: UpdatePeerInput) {
    const changed = input.baseUrl !== undefined || input.apiKey !== undefined || input.acceptInsecureHttp !== undefined;
    const { rows: [row] } = await this.pool.query<Row>(
      `UPDATE peers SET name=COALESCE($2,name), base_url=COALESCE($3,base_url), credential=COALESCE($4,credential),
       accept_insecure_http=COALESCE($5,accept_insecure_http), connection_version=connection_version+CASE WHEN $6 THEN 1 ELSE 0 END,
       verified_user_id=CASE WHEN $6 THEN NULL ELSE verified_user_id END,
       verified_user_name=CASE WHEN $6 THEN NULL ELSE verified_user_name END,
       verified_user_display_name=CASE WHEN $6 THEN NULL ELSE verified_user_display_name END,
       protocol_version=CASE WHEN $6 THEN NULL ELSE protocol_version END,
       transfer_limits=CASE WHEN $6 THEN NULL ELSE transfer_limits END,
       verified_at=CASE WHEN $6 THEN NULL ELSE verified_at END, updated_at=$7
       WHERE id=$1 RETURNING *`,
      [id,input.name ?? null,input.baseUrl ?? null,input.apiKey === undefined ? null : this.secrets.seal(input.apiKey,id),
        input.acceptInsecureHttp === undefined ? null : Number(input.acceptInsecureHttp),changed,new Date().toISOString()],
    );
    return row ? publicPeer(peerFromRow(row)) : null;
  }

  async remove(id: string) {
    return (await this.pool.query("DELETE FROM peers WHERE id=$1",[id])).rowCount === 1;
  }

  async loadForCheck(id: string): Promise<PeerCheckTarget | null> {
    const peer = await this.get(id);
    return peer ? {
      id,baseUrl:peer.baseUrl,apiKey:this.secrets.open(peer.credential,id),
      connectionVersion:peer.connectionVersion,verifiedUserId:peer.verifiedUserId,protocolVersion:peer.protocolVersion,
    } : null;
  }

  async recordVerification(target: PeerCheckTarget, verification: PeerVerification): Promise<RecordVerificationResult> {
    const { rows: [row] } = await this.pool.query<Row>(
      `UPDATE peers SET verified_user_id=$3, verified_user_name=$4, verified_user_display_name=$5,
       protocol_version=$6, transfer_limits=$7, verified_at=$8, updated_at=$8
       WHERE id=$1 AND connection_version=$2 RETURNING *`,
      [target.id,target.connectionVersion,verification.user.id,verification.user.name,
        verification.user.displayName,verification.protocolVersion,JSON.stringify(verification.transferLimits),new Date().toISOString()],
    );
    if (row) return { kind: "updated", peer: publicPeer(peerFromRow(row)) };
    return { kind: await this.get(target.id) ? "changed" : "missing" };
  }

  private async get(id: string) {
    const { rows: [row] } = await this.pool.query<Row>("SELECT * FROM peers WHERE id=$1", [id]);
    return row ? peerFromRow(row) : null;
  }
}
