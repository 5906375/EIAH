// Synthetic, offline acquisition evidence. The authenticated backend grants access
// to a pinned question. A digest identifies its inputs, it does not authorize them.
import { createHash } from "node:crypto";
import type { CollectiveBackend } from "./collectiveFrontDoor.js";

export type ImobEvidence = Readonly<{
  questionRef: string;
  document: Readonly<{ ref: string; assetId: string | null }>;
  proposal: Readonly<{ ref: string; assetId: string | null; priceCents: number | null }>;
  budget: Readonly<{ ref: string; limitCents: number | null }>;
}>;

type Prepared = Readonly<Pick<CollectiveBackend, "domain" | "opinions" | "guardianDecision"> &
  { questionRef: string; questionDigest: string }>;
type Role = keyof Prepared["opinions"];
type Domain = NonNullable<Awaited<ReturnType<Prepared["domain"]>>>;
type Source = Domain["sources"][number];
type Check = "match" | "mismatch" | "within" | "over" | "unknown";

function requireEvidence(ok: unknown): asserts ok {
  if (!ok) throw new Error("IMOB_EVIDENCE_INVALID");
}

function exact(v: unknown, keys: string[]) {
  requireEvidence(v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype &&
    Reflect.ownKeys(v).length === keys.length && keys.every(k => {
      const d = Object.getOwnPropertyDescriptor(v, k);
      return d?.enumerable && "value" in d;
    }));
}

function id(v: unknown) {
  requireEvidence(typeof v === "string" && /^[A-Za-z0-9._:-]{1,96}$/.test(v));
}

// Only fixed-position tuples of validated primitives enter these hashes.
function digest(parts: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
function source(kind: string, ref: string, ...values: (string | number | null)[]): Source {
  return Object.freeze({ ref, digest: digest(["imob.source.v1", kind, ref, ...values]) });
}

function sameSources(actual: readonly Source[], expected: readonly Source[]) {
  return actual.length === expected.length && expected.every((s, i) =>
    s.ref === actual[i]?.ref && s.digest === actual[i]?.digest);
}

// Each reader receives only its comparison and source pins. No raw identifiers
// of assets, prices, limits or peer opinions are emitted to the receipt.
function reader(role: Role, questionRef: string, questionDigest: string,
                key: string, accepted: Check, value: Check, rationale: string, sources: Source[]) {
  const criteria = Object.freeze([Object.freeze({ key, acceptedValues: Object.freeze([accepted]) })]);
  const domain: Domain = Object.freeze({ criteria, sources: Object.freeze(
    sources.sort((a, b) => a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)) });
  const missing = value === "unknown";
  const position = missing ? "unknown" : value === accepted ? "support" : "oppose";
  const cited = missing ? [] : domain.sources;
  const opinion: Prepared["opinions"][Role] = async (brief, signal) => {
    requireEvidence(!signal.aborted && brief.role === role &&
      brief.request.questionRef === questionRef && brief.request.questionDigest === questionDigest &&
      sameSources(brief.domain.sources, domain.sources) && brief.domain.criteria.length === 1 &&
      brief.domain.criteria[0]?.key === key && brief.domain.criteria[0].acceptedValues.length === 1 &&
      brief.domain.criteria[0].acceptedValues[0] === accepted);
    return {
      schemaVersion: "collective.contribution.v1", consultationId: brief.consultationId,
      assessmentId: brief.assessmentId, role, recommendation: position,
      claims: [{ criterion: key, value, position,
        rationale: missing ? "Required data missing. Comparison unavailable." : rationale,
        sourceRefs: cited.map(s => s.ref) }],
      limitations: missing ? ["insufficient_evidence"] : []
    };
  };
  return { domain, opinion, key, value, position, cited };
}

export function prepareImobEvidence(data: ImobEvidence): Prepared {
  exact(data, ["questionRef", "document", "proposal", "budget"]);
  const { questionRef, document, proposal, budget } = data;
  exact(document, ["ref", "assetId"]);
  exact(proposal, ["ref", "assetId", "priceCents"]);
  exact(budget, ["ref", "limitCents"]);
  const refs = [questionRef, document.ref, proposal.ref, budget.ref];
  refs.forEach(id);
  requireEvidence(new Set(refs).size === refs.length);
  for (const v of [document.assetId, proposal.assetId]) if (v !== null) id(v);
  const { priceCents } = proposal;
  const { limitCents } = budget;
  requireEvidence(priceCents === null || (Number.isSafeInteger(priceCents) && priceCents > 0));
  requireEvidence(limitCents === null || (Number.isSafeInteger(limitCents) &&
    limitCents >= 0 && !Object.is(limitCents, -0)));

  const doc = source("document", document.ref, document.assetId);
  const offer = source("proposal", proposal.ref, proposal.assetId, priceCents);
  const cap = source("budget", budget.ref, limitCents);
  const questionDigest = digest(["imob.acquisition.v1", questionRef, doc.digest, offer.digest, cap.digest]);
  const asset = document.assetId === null || proposal.assetId === null ? "unknown" :
    document.assetId === proposal.assetId ? "match" : "mismatch";
  const cost = priceCents === null || limitCents === null ? "unknown" :
    priceCents <= limitCents ? "within" : "over";
  const checks = {
    j360: reader("j360", questionRef, questionDigest, "asset_identity", "match", asset,
      "Document and proposal asset identifiers compared for equality.", [doc, offer]),
    "fin-nexus": reader("fin-nexus", questionRef, questionDigest, "budget_ceiling", "within", cost,
      "Proposal price compared with the authorized limit in cents.", [offer, cap])
  };

  const domain: Prepared["domain"] = async (_tx, g) => {
    if ((g.slot !== "j360" && g.slot !== "fin-nexus") || g.agentKey !== g.slot ||
        g.purpose !== "participate" || g.sourceAllowed !== true || g.revokedAtMs !== null ||
        g.requestDigest !== digest(["collective.request.v1", g.parentRunId, questionRef, questionDigest])) {
      return null;
    }
    return checks[g.slot].domain;
  };
  const guardianDecision: Prepared["guardianDecision"] = async (result, signal) => {
    requireEvidence(!signal.aborted && result.request.questionRef === questionRef &&
      result.request.questionDigest === questionDigest && result.contributions.length === 2);
    for (const role of ["j360", "fin-nexus"] as const) {
      const c = result.contributions.find(x => x.brief.role === role);
      const expected = checks[role];
      requireEvidence(c && c.brief.consultationId === result.consultationId &&
        sameSources(c.brief.domain.sources, expected.domain.sources) &&
        c.recommendation === expected.position && c.claims.length === 1 &&
        c.claims[0]?.criterion === expected.key && c.claims[0].position === expected.position &&
        c.claims[0].value === expected.value && sameSources(c.claims[0].sources, expected.cited));
    }
    const criticalVeto = asset === "mismatch" || cost === "over";
    const status = asset === "unknown" || cost === "unknown" ? "missing" : "verified";
    return { resultDigest: result.digest, policyVersion: result.policyVersion, criticalVeto,
      consultation: { status, digest: digest(["imob.guardian.v1", result.policyVersion,
        questionDigest, result.digest, asset, cost, status, criticalVeto]) } };
  };
  return Object.freeze({ questionRef, questionDigest, domain, guardianDecision,
    opinions: Object.freeze({ j360: checks.j360.opinion, "fin-nexus": checks["fin-nexus"].opinion }) });
}
