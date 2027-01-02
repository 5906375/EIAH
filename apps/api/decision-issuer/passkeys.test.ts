import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { verifyCeremony, fresh } from "../src/services/profilePasskeys";
import { createIssuer } from "./issuer.mjs";

const origin = "https://confirm.example.org";
const rp = new URL(origin).hostname;
const hash = (s:string | Buffer) => createHash("sha256").update(s).digest();
function sample() {
  const key = generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const jwk = key.publicKey.export({format:"jwk"});
  const raw = randomBytes(32), id = raw.toString("base64url");
  const ctx = {origin,rp,registrationChallenge:fresh(),challenge:fresh(),handle:fresh(),credentialId:null,coseKey:null};
  const base = { id,rawId:id,type:"public-key" as const,clientExtensionResults:{} };
  const client = (type:string,challenge:string) => Buffer.from(JSON.stringify({type,origin,challenge,crossOrigin:false}));
  const cose = isoCBOR.encode(new Map<number,number|Uint8Array>([
    [1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x!,"base64url")],[-3,Buffer.from(jwk.y!,"base64url")],
  ]));
  const auth = Buffer.concat([hash(rp),Buffer.from([69,0,0,0,0]),Buffer.alloc(16),Buffer.from([0,32]),raw,cose]);
  const attestationObject = Buffer.from(isoCBOR.encode(new Map<string,any>([
    ["fmt","none"],["attStmt",new Map()],["authData",auth],
  ]))).toString("base64url");
  const registration = { ...base,response:{attestationObject,
    clientDataJSON:client("webauthn.create",ctx.registrationChallenge).toString("base64url")} };
  function assertion(challenge=ctx.challenge, flags=5) {
    const json = client("webauthn.get",challenge);
    const data = Buffer.concat([hash(rp),Buffer.from([flags,0,0,0,1])]);
    const signature = sign("sha256",Buffer.concat([data,hash(json)]),key.privateKey);
    return { ...base,response:{ clientDataJSON:json.toString("base64url"), authenticatorData:data.toString("base64url"),
      signature:signature.toString("base64url"),userHandle:ctx.handle } };
  }
  return {ctx,registration,assertion,key};
}

test("Registration requires a fresh possession assertion and revocation requires that same key",async()=>{
  const {ctx,registration,assertion,key}=sample();
  const result = await verifyCeremony(ctx,assertion(),registration);
  assert.equal(result.pem,key.publicKey.export({format:"pem",type:"spki"}));
  const revoke = {...ctx,credentialId:result.id,coseKey:result.encoded,challenge:fresh()};
  await assert.rejects(verifyCeremony(revoke,assertion()));
  await assert.rejects(verifyCeremony(revoke,sample().assertion(revoke.challenge)));
  assert.equal((await verifyCeremony(revoke,assertion(revoke.challenge))).id,result.id);
});
for(const field of ["origin","rp","challenge","registrationChallenge","handle"]) {
  test("Registration refuses mismatched "+field,async()=>{
    const {ctx,registration,assertion}=sample();
    await assert.rejects(verifyCeremony({...ctx,[field]:"other"},assertion(),registration));
  });
}
test("Presence alone or a different signing key cannot link a credential",async()=>{
  const {ctx,registration,assertion}=sample();
  await assert.rejects(verifyCeremony(ctx,assertion(ctx.challenge,1),registration));
  const bad = assertion();
  bad.response.signature = sample().assertion().response.signature;
  await assert.rejects(verifyCeremony(ctx,bad,registration));
});
test("Managed issuer signs the key reference and refuses revocation during confirmation",async()=>{
  const {ctx,registration,assertion,key}=sample();
  const signing = generateKeyPairSync("ed25519");
  const ref = "a".repeat(32);
  let active = true;
  const issuer = createIssuer({origin,audience:"runs",key:signing.privateKey,authorized:async()=>true,
    lookup:async()=>active ? {id:registration.id,pk:key.publicKey,handle:ctx.handle,ref} : null});
  const binding = {tenantId:"t",workspaceId:"w",userId:"u",tokenId:"s",runId:"r",revision:"v",scope:"runs.approve",audience:"runs"};
  async function begin(){
    const {challenge}=await issuer.begin({binding,operation:"approve",body:"{}"});
    const a=assertion(challenge);
    return {challenge,id:a.id,handle:ctx.handle,clientData:a.response.clientDataJSON,
      authenticator:a.response.authenticatorData,signature:a.response.signature};
  }
  const {proof} = await issuer.confirm(await begin());
  const [version,k,nonce,start,end,sig] = proof.split(".");
  assert.equal(version,"v2");
  assert.equal(k,ref);
  const material=JSON.stringify(["EIAH/run-human-decision/v2",ref,"runs","t","w","u","s",
    "runs.approve","approve","r","v",hash("{}").toString("hex"),nonce,+start,+end]);
  assert.ok(verify(null,Buffer.from(material),signing.publicKey,Buffer.from(sig,"base64url")));
  const input=await begin();
  active=false;
  await assert.rejects(issuer.confirm(input));
  await assert.rejects(begin());
});
