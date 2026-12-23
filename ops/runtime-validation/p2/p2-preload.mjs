// P2 validation process only: fixed outbound TCP destinations and no operational mutations.
import net from "node:net";
import http from "node:http";
globalThis.__eiahValidationTcpGuard = { active: true, allowed: 0, blocked: 0 };
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const a = Array.isArray(args[0]) ? args[0] : args;
  const o = typeof a[0] === "object" ? a[0] : { port: a[0], host: typeof a[1] === "string" ? a[1] : "localhost" };
  if (o.path || o.host !== "127.0.0.1" || ![15433, 16379].includes(Number(o.port))) {
    globalThis.__eiahValidationTcpGuard.blocked++;
    throw Object.assign(new Error("VALIDATION_OUTBOUND_TCP_DENIED"), { code: "VALIDATION_OUTBOUND_TCP_DENIED" });
  }
  globalThis.__eiahValidationTcpGuard.allowed++;
  return connect.apply(this, args);
};
const permittedWrites = new Set([
  "POST /api/auth/onboarding", "POST /api/auth/login", "POST /api/auth/password/set",
  "POST /api/auth/workspace-invitations/preview", "POST /api/auth/workspace-invitations/accept",
  "POST /api/auth/wallet/challenge", "POST /api/auth/wallet/login",
  "POST /api/session", "POST /api/session/workspace", "POST /api/session/experience/audit",
  "DELETE /api/session", "PUT /api/profile/me",
]);
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, ...args) {
  if (event === "request") {
    const [req, res] = args;
    const path = new URL(req.url, "http://127.0.0.1").pathname.replace(/\/+$/, "") || "/";
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !permittedWrites.has(req.method + " " + path)) {
      res.writeHead(403, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ ok: false, error: { code: "P2_OPERATION_DISABLED", message: "Operação fora do escopo de autenticação desta validação." } }));
      return true;
    }
  }
  return emit.call(this, event, ...args);
};
