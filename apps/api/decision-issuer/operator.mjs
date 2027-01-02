// Operator-only tool, run interactively after independent identity verification.
import pg from "pg";
import { createHash, randomBytes } from "node:crypto";
const [action,tenant,workspace,user,ref] = process.argv.slice(2);
if (!process.stdout.isTTY || !process.stdin.isTTY || !process.env.DECISION_OPERATOR_URL ||
    !["invite","lost"].includes(action) || ![tenant,workspace,user].every(x=>x?.trim()) ||
    (action==="lost" && !/^[0-9a-f]{32}$/.test(ref ?? ""))) {
  throw Error("Use a private terminal: operator.mjs invite|lost tenant workspace user [keyRef]");
}
const db = new pg.Client({connectionString:process.env.DECISION_OPERATOR_URL});
await db.connect();
try {
  if (action==="invite") {
    const code = randomBytes(32).toString("base64url");
    const result = await db.query(`
      INSERT INTO decision_keys.invites(tenant_id,workspace_id,user_id,digest,expires_at)
      SELECT $1,$2,$3,$4,clock_timestamp()+interval '10 minutes'
      WHERE NOT EXISTS (SELECT 1 FROM decision_keys.credentials
        WHERE tenant_id=$1 AND workspace_id=$2 AND user_id=$3 AND revoked_at IS NULL)`,
      [tenant,workspace,user,createHash("sha256").update(code).digest("hex")]);
    if(result.rowCount!==1) throw Error("Active credential");
    console.log("Código individual válido por dez minutos. Entregue somente ao titular verificado.\n"+code);
  } else {
    const result = await db.query(`
      UPDATE decision_keys.credentials SET revoked_at=clock_timestamp()
      WHERE tenant_id=$1 AND workspace_id=$2 AND user_id=$3 AND ref=$4 AND revoked_at IS NULL`,
      [tenant,workspace,user,ref]);
    if(result.rowCount!==1) throw Error("No matching active credential");
    console.log("Vínculo revogado");
  }
} finally { await db.end(); }
