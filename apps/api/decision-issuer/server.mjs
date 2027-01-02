// Separate process only. Never imported by the Runs API or by the Web build.
import { createPrivateKey, createPublicKey } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import pg from "pg";
import { createIssuer } from "./issuer.mjs";

const env = process.env;
const origin = env.DECISION_ORIGIN, web = env.DECISION_WEB_ORIGIN;
for (const url of [origin, web]) {
  if (!url || new URL(url).origin !== url || new URL(url).protocol !== "https:")
    throw new Error("Expected HTTPS origin");
}
if (origin === web || !env.DECISION_READONLY_URL) throw new Error("Invalid isolation");
const pool = new pg.Pool({ connectionString: env.DECISION_READONLY_URL,
  max: 3, connectionTimeoutMillis: 3000, statement_timeout: 3000, options: "-c default_transaction_read_only=on" });
const managed = env.EIAH_PASSKEY_MODE === "profile";
if ((env.EIAH_PASSKEY_MODE && !managed) || (managed && env.DECISION_CREDENTIALS_FILE))
  throw new Error("Ambiguous credential source");
const issuer = createIssuer({
  origin, audience: env.EIAH_RUN_DECISION_AUDIENCE?.trim(),
  key: createPrivateKey(readFileSync(env.DECISION_PRIVATE_KEY_FILE)),
  credentials: managed ? [] : JSON.parse(readFileSync(env.DECISION_CREDENTIALS_FILE, "utf8")),
  lookup: !managed ? undefined : async b => {
    const { rows } = await pool.query(`
      SELECT ref,credential_id,handle,public_key FROM decision_keys.credentials
      WHERE tenant_id=$1 AND workspace_id=$2 AND user_id=$3 AND rp=$4 AND revoked_at IS NULL`,
      [b.tenantId,b.workspaceId,b.userId,new URL(origin).hostname]);
    if (rows.length !== 1) return null;
    const row = rows[0];
    const pk = createPublicKey(row.public_key);
    if (pk.asymmetricKeyType !== "ec" || pk.export({format:"jwk"}).crv !== "P-256") return null;
    return { id:row.credential_id, ref:row.ref, handle:row.handle, pk };
  },
  async authorized(b) {
    const result = await pool.query(`
      SELECT 1 FROM public.api_tokens t
      JOIN public.eiah_workspace_memberships m ON m.user_id=t.user_id AND m.tenant_id=t.tenant_id
        AND m.workspace_id=t.workspace_id AND m.status='active'
      JOIN public.tenant_memberships tm ON tm.tenant_id=t.tenant_id AND tm.user_id=t.user_id
      JOIN public.tenant_role_customs r ON r.id=tm.custom_role_id AND r.tenant_id=t.tenant_id
      JOIN public.role_permissions p ON p.role_id=r.id AND p.permission='runs.approve'
      JOIN public.runs a ON a.tenant_id=t.tenant_id AND a.workspace_id=t.workspace_id
      WHERE t.id=$1 AND t.tenant_id=$2 AND t.workspace_id=$3 AND t.user_id=$4
        AND NOT t.revoked AND (t.expires_at IS NULL OR t.expires_at > clock_timestamp())
        AND a.id=$5 AND a."updatedAt" = ($6::timestamptz AT TIME ZONE 'UTC')
      LIMIT 1`, [b.tokenId,b.tenantId,b.workspaceId,b.userId,b.runId,b.revision]);
    return result.rowCount === 1;
  },
});
const script = readFileSync(new URL("confirm.js", import.meta.url));
const manage = managed && readFileSync(new URL("manage.js", import.meta.url));
const html = `<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EIAH · Decisão individual</title>
<style>body{font:16px system-ui;margin:2rem;max-width:50rem;color:#13323b}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eff6f6;padding:1rem}button{font:inherit;padding:.7rem;margin:4px}#yes:enabled{background:#075653;color:white}</style>
<h1>Confirmar decisão</h1><p id="status" role="status">Conferindo acesso…</p>
<pre id="details" dir="ltr"></pre>
<button id="no">Cancelar</button><button id="yes" disabled>Confirmar com chave de acesso</button>
<script src="/confirm.js" data-web="${web}"></script></html>`;

createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  function send(type, value) {
    res.setHeader("Content-Type", type + "; charset=utf-8");
    res.end(value);
  }
  try {
    if (req.headers.host !== new URL(origin).host) throw Error();
    if (req.method === "GET" && managed && req.url === "/manage")
      return send("text/html", html.replace("/confirm.js", "/manage.js").replaceAll("Confirmar decisão", "Segurança do Perfil"));
    if (req.method === "GET" && managed && req.url === "/manage.js") return send("text/javascript", manage);
    if (req.method === "GET" && req.url === "/") return send("text/html", html);
    if (req.method === "GET" && req.url === "/confirm.js") return send("text/javascript", script);
    if (req.method !== "POST" || !["/begin","/confirm"].includes(req.url) ||
        req.headers.origin !== origin || req.headers["content-type"] !== "application/json") throw Error();
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 131072) throw Error();
      chunks.push(chunk);
    }
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const output = req.url === "/begin" ? await issuer.begin(input) : await issuer.confirm(input);
    send("application/json", JSON.stringify(output));
  } catch {
    res.writeHead(403).end();
  }
}).listen(8791, "127.0.0.1");
