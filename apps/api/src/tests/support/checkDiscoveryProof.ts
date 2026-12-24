import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

type Proof = {
  scenarioId: string;
  input: string;
  result: unknown;
  provenance: {
    homologationResultsSha256: string;
    engineReplaySha256: string;
  };
  observedEngineOutput: {
    content: string;
    contentSha256: string;
  };
};

// A referência é fornecida pelo chamador a partir de uma fonte confiável.
export function checkDiscoveryProof(
  f: Proof,
  results: Buffer,
  replay: Buffer
) {
  const hash = (v: string | Buffer) =>
    createHash("sha256").update(v).digest("hex");

  if (hash(results) !== f.provenance.homologationResultsSha256)
    return "RESULTS_HASH";

  if (hash(replay) !== f.provenance.engineReplaySha256)
    return "REPLAY_HASH";

  const run = JSON.parse(results.toString("utf8"));
  const r = Array.isArray(run?.records) ? run.records[0] : null;

  if (!r || typeof f.scenarioId !== "string" ||
      !f.scenarioId || r.scenarioId !== f.scenarioId)
    return "SCENARIO";

  if (typeof f.input !== "string" || r.input !== f.input)
    return "INPUT";

  if (!f.result || typeof f.result !== "object" ||
      Array.isArray(f.result) ||
      !isDeepStrictEqual(r.result, f.result))
    return "RESULT";

  const out = f.observedEngineOutput;

  if (typeof out?.content !== "string" ||
      hash(out.content) !== out.contentSha256)
    return "CONTENT_HASH";

  return "OK";
}
