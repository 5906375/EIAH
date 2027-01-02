import { createHash, createPublicKey, randomBytes, sign, verify } from "node:crypto";

const digest = data => createHash("sha256").update(data).digest();
const requireValid = ok => { if (!ok) throw new Error("Decision refused"); };
function decode(value) {
  requireValid(typeof value === "string" && /^[\w-]+$/.test(value));
  const bytes = Buffer.from(value, "base64url");
  requireValid(bytes.toString("base64url") === value);
  return bytes;
}

// File credentials and the live profile registry are mutually exclusive.
export function createIssuer({ origin, audience, key, credentials = [], lookup, authorized, now = Date.now }) {
  const rp = new URL(origin);
  requireValid(rp.protocol === "https:" && rp.origin === origin && audience?.trim() &&
    key.type === "private" && key.asymmetricKeyType === "ed25519" && (lookup ? credentials.length === 0 : credentials.length > 0));
  const registry = new Map(), publicKeys = new Set(), ids = new Set();
  const subject = b => JSON.stringify([b.tenantId, b.workspaceId, b.userId]);
  for (const item of credentials) {
    const pk = createPublicKey(item.publicKey);
    const fingerprint = pk.export({ format: "jwk" });
    requireValid(fingerprint.kty === "EC" && fingerprint.crv === "P-256" &&
      !publicKeys.has(fingerprint.x) && !ids.has(item.id) && !registry.has(subject(item)));
    decode(item.id);
    requireValid(decode(item.handle).length <= 64);
    publicKeys.add(fingerprint.x);
    ids.add(item.id);
    registry.set(subject(item), { id: item.id, handle: item.handle, pk });
  }
  const pending = new Map();
  return {
    async begin({ binding, operation, body }) {
      const b = structuredClone(binding);
      requireValid(["approve","adopt","reject","replay"].includes(operation) &&
        b.scope === "runs.approve" && b.audience === audience &&
        [b.tenantId,b.workspaceId,b.userId,b.tokenId,b.runId,b.revision].every(x =>
          typeof x === "string" && x.length > 0 && x.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(x)) &&
        typeof body === "string" && body.startsWith("{") && JSON.stringify(JSON.parse(body)) === body);
      const credential = lookup ? await lookup(b) : registry.get(subject(b));
      requireValid(credential && await authorized(b));
      const issued = now();
      for (const [id, p] of pending) if (p.deadline <= issued) pending.delete(id);
      requireValid(pending.size < 256);
      const challenge = randomBytes(32).toString("base64url");
      pending.set(challenge, { b, credential, operation, bodyHash: digest(body).toString("hex"), deadline: issued + 90000 });
      return { challenge, credentialId: credential.id };
    },
    async confirm({ challenge, id, handle, clientData, authenticator, signature }) {
      const p = pending.get(challenge);
      pending.delete(challenge);
      requireValid(p && now() < p.deadline && id === p.credential.id &&
        (handle === null || handle === p.credential.handle));
      const raw = decode(clientData), data = JSON.parse(raw.toString("utf8"));
      requireValid(data.type === "webauthn.get" && data.challenge === challenge &&
        data.origin === origin && (data.crossOrigin === false || data.crossOrigin === undefined) &&
        data.topOrigin === undefined);
      const auth = decode(authenticator);
      // No extensions or attested data. Require both user presence and verification.
      requireValid(auth.length === 37 && auth.subarray(0,32).equals(digest(rp.hostname)) &&
        (auth[32] & 0xc5) === 5 && (!(auth[32] & 16) || (auth[32] & 8)));
      requireValid(verify("sha256", Buffer.concat([auth, digest(raw)]), p.credential.pk, decode(signature)));
      const { b, operation, bodyHash } = p;
      requireValid(await authorized(b));
      if (lookup) {
        const live = await lookup(b);
        requireValid(live && live.ref === p.credential.ref && live.id === id && /^[a-f0-9]{32}$/.test(live.ref));
      }
      const issued = now(), expires = issued + 30000;
      requireValid(issued < p.deadline);
      const nonce = randomBytes(16).toString("hex");
      const version = lookup ? "v2" : "v1";
      const material = JSON.stringify(["EIAH/run-human-decision/" + version, ...(lookup ? [p.credential.ref] : []), audience, b.tenantId, b.workspaceId,
        b.userId, b.tokenId, b.scope, operation, b.runId, b.revision, bodyHash, nonce, issued, expires]);
      return { proof: [version, ...(lookup ? [p.credential.ref] : []), nonce, issued, expires, sign(null, Buffer.from(material), key).toString("base64url")].join(".") };
    },
  };
}
