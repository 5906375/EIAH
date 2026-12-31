import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { createIssuer } from "./issuer.mjs";

const origin = "https://confirm.example.org";
const binding = { tenantId:"t", workspaceId:"w", userId:"u", tokenId:"session",
  runId:"run", revision:"2026-12-01T00:00:00.000Z", scope:"runs.approve", audience:"runs" };
const body = '{"reason":"revisão"}';
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest();
function fixture() {
  const signer = generateKeyPairSync("ed25519");
  const device = generateKeyPairSync("ec", { namedCurve:"prime256v1" });
  const state = { allowed:true, now:1800000000000 };
  const issuer = createIssuer({ origin, audience:"runs", key:signer.privateKey,
    credentials:[{ ...binding, id:"YQ", handle:"Yg", publicKey:device.publicKey.export({type:"spki",format:"pem"}) }],
    authorized:async (b: typeof binding) => state.allowed && b.revision === binding.revision, now:() => state.now });
  function assertion(challenge: string, flags = 5, override = {}) {
    const client = Buffer.from(JSON.stringify({ type:"webauthn.get", origin, challenge, ...override }));
    const auth = Buffer.concat([hash("confirm.example.org"), Buffer.from([flags,0,0,0,1])]);
    return { challenge, id:"YQ", handle:"Yg", clientData:client.toString("base64url"),
      authenticator:auth.toString("base64url"),
      signature:sign("sha256", Buffer.concat([auth,hash(client)]),device.privateKey).toString("base64url") };
  }
  return { issuer, state, assertion, verifier:signer.publicKey };
}
for (const operation of ["approve","adopt","reject","replay"]) {
  test("Individual decision bound to " + operation, async () => {
    const { issuer, assertion, verifier } = fixture();
    const { challenge } = await issuer.begin({ binding, operation, body });
    const input = assertion(challenge);
    const { proof } = await issuer.confirm(input);
    const [version,nonce,start,end,sig] = proof.split(".");
    assert.equal(version,"v1");
    assert.equal(+end - +start,30000);
    const material = JSON.stringify(["EIAH/run-human-decision/v1","runs","t","w","u","session",
      "runs.approve",operation,"run",binding.revision,hash(body).toString("hex"),nonce,+start,+end]);
    assert.ok(verify(null, Buffer.from(material), verifier, Buffer.from(sig,"base64url")));
    await assert.rejects(issuer.confirm(input));
  });
}
test("Reject wrong identity, workspace, scope, revision or operation", async () => {
  const { issuer } = fixture();
  for (const field of Object.keys(binding).filter(k => !["runId","tokenId"].includes(k)))
    await assert.rejects(issuer.begin({ binding:{ ...binding,[field]:"other" }, operation:"approve", body }));
  await assert.rejects(issuer.begin({ binding, operation:"execute", body }));
});
for (const condition of ["revoked","expired","noUV","noUP","origin","crossOrigin","wrongKey","handle","tampered","challenge"]) {
  test("Refuse confirmation " + condition, async () => {
    const { issuer, state, assertion } = fixture();
    const { challenge } = await issuer.begin({ binding, operation:"approve", body });
    const a = assertion(challenge, condition === "noUV" ? 1 : condition === "noUP" ? 4 : 5,
      condition === "origin" ? { origin:"https://elsewhere.example.org" } :
      condition === "crossOrigin" ? { crossOrigin:true } : condition === "challenge" ? {challenge:"other"} : {});
    if (condition === "revoked") state.allowed = false;
    if (condition === "expired") state.now += 90000;
    if (condition === "wrongKey") a.signature = fixture().assertion(challenge).signature;
    if (condition === "handle") a.handle = "Yw";
    if (condition === "tampered") a.signature = "YQ";
    await assert.rejects(issuer.confirm(a));
    await assert.rejects(issuer.confirm(assertion(challenge)));
  });
}

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

test("Popup waits for an explicit click and sends a proof only to the original Web window", async () => {
  const { issuer, assertion } = fixture();
  const web = "https://web.example.org", elements: Record<string, any> = { yes:{disabled:true}, no:{}, status:{}, details:{} };
  let receive!: (event: unknown) => Promise<void>, calls = 0;
  const sent: any[] = [], opener = { postMessage(data: unknown, target: string) { assert.equal(target, web); sent.push(data); } };
  const window: any = { opener, isSecureContext:true, addEventListener(_: string, handler: typeof receive) { receive = handler; } };
  window.top = window;
  runInNewContext(readFileSync(new URL("confirm.js", import.meta.url),"utf8"), {
    window, location:new URL(origin), atob, btoa,
    document:{ currentScript:{ dataset:{ web } }, getElementById:(key: string) => elements[key] },
    fetch:async (path: string, options: {body: string}) => {
      const value = await issuer[path === "/begin" ? "begin" : "confirm"](JSON.parse(options.body));
      return { ok:true, json:async () => value };
    },
    navigator:{ credentials:{ get:async ({publicKey}: {publicKey: {challenge: Uint8Array, userVerification:string}}) => {
      calls++;
      assert.equal(publicKey.userVerification,"required");
      const a = assertion(Buffer.from(publicKey.challenge).toString("base64url"));
      return { rawId:Buffer.from(a.id,"base64url"), response:{
        userHandle:null, authenticatorData:Buffer.from(a.authenticator,"base64url"),
        clientDataJSON:Buffer.from(a.clientData,"base64url"), signature:Buffer.from(a.signature,"base64url"),
      } };
    } } },
  });
  const data = { type:"eiah.decision.request.v1", id:"click", binding, operation:"reject", body };
  await receive({ data, source:opener, origin:"https://other.example.org" });
  await receive({ data, source:{}, origin:web });
  assert.equal(elements.yes.disabled,true);
  await receive({ data, source:opener, origin:web });
  assert.match(elements.details.textContent,/revisão/);
  await elements.yes.onclick({isTrusted:false});
  assert.equal(calls,0);
  await elements.yes.onclick({isTrusted:true});
  await elements.yes.onclick({isTrusted:true});
  assert.equal(calls,1);
  assert.equal(sent.length,2);
  assert.equal(sent[1].id,"click");
  assert.match(sent[1].proof,/^v1\./);
});
