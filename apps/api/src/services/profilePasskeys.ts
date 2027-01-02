import { createPublicKey, randomBytes } from "node:crypto";
import { verifyRegistrationResponse, verifyAuthenticationResponse } from "@simplewebauthn/server";
import { convertCOSEtoPKCS, decodeCredentialPublicKey, cose } from "@simplewebauthn/server/helpers";

export function settings() {
  if (process.env.EIAH_PASSKEY_MODE !== "profile") throw Error("Disabled");
  const origin = process.env.DECISION_ORIGIN;
  if (!origin || new URL(origin).origin !== origin || !origin.startsWith("https://")) throw Error("Invalid RP");
  return { origin, rp: new URL(origin).hostname };
}
export const fresh = () => randomBytes(32).toString("base64url");

type Context = {
  origin: string; rp: string; registrationChallenge: string; challenge: string; handle: string;
  credentialId: string | null; coseKey: string | null;
};
type Registration = Parameters<typeof verifyRegistrationResponse>[0]["response"];
type Assertion = Parameters<typeof verifyAuthenticationResponse>[0]["response"];

function checkClient(response: Registration | Assertion) {
  const client = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString());
  if ((client.crossOrigin !== undefined && client.crossOrigin !== false) || client.topOrigin !== undefined ||
      response.rawId !== response.id) throw Error("Invalid client");
}

// Registration with attestation 'none' also needs an assertion from the new key.
export async function verifyCeremony(ctx: Context, assertion: Assertion, registration?: Registration) {
  const expected = { expectedOrigin: ctx.origin, expectedRPID: ctx.rp, requireUserVerification: true };
  let id = ctx.credentialId;
  let encoded = ctx.coseKey;
  if (!id) {
    if (!registration || encoded) throw Error("Missing registration");
    checkClient(registration);
    const result = await verifyRegistrationResponse({
      ...expected, response: registration, expectedChallenge: ctx.registrationChallenge, supportedAlgorithmIDs: [-7],
    });
    if (!result.verified || !result.registrationInfo?.userVerified) throw Error("Registration refused");
    const credential = result.registrationInfo.credential;
    id = credential.id;
    if (id !== registration.id) throw Error("Credential mismatch");
    encoded = Buffer.from(credential.publicKey).toString("base64url");
  } else if (registration) throw Error("Unexpected registration");
  if (!encoded || !id || assertion.id !== id ||
      (assertion.response.userHandle != null && assertion.response.userHandle !== ctx.handle))
    throw Error("Binding mismatch");
  checkClient(assertion);
  const publicKey = new Uint8Array(Buffer.from(encoded, "base64url"));
  const decoded = decodeCredentialPublicKey(publicKey);
  if (!cose.isCOSEPublicKeyEC2(decoded) || decoded.get(cose.COSEKEYS.crv) !== 1 ||
      decoded.get(cose.COSEKEYS.alg) !== -7) throw Error("ES256 required");
  const result = await verifyAuthenticationResponse({
    ...expected, response: assertion, expectedChallenge: ctx.challenge,
    credential: { id, publicKey, counter: 0 },
  });
  if (!result.verified || !result.authenticationInfo.userVerified) throw Error("Assertion refused");
  const raw = Buffer.from(convertCOSEtoPKCS(publicKey));
  if (raw.length !== 65) throw Error("Invalid key");
  const pem = createPublicKey({ format: "jwk", key: { kty:"EC", crv:"P-256",
    x:raw.subarray(1,33).toString("base64url"), y:raw.subarray(33).toString("base64url") } })
    .export({ format:"pem", type:"spki" }).toString();
  return { id, encoded, pem };
}
