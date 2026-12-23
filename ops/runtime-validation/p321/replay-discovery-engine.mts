// P3.2.1 — runner da fase B (fora do runtime de validação). Lê HOMOLOGATION_RESULTS.json da fase A, passa cada cenário
// pelo engine real da EIAH e grava <saída> (0600, criação exclusiva) com composição, soluções estruturadas e validação
// estrita. Rede: guarda nega TODA conexão durante o replay (exige 0 tentativas). Disponibilidade: contexto SINTÉTICO.
// Uso (raiz do repositório):
//   TSX_TSCONFIG_PATH=apps/web/tsconfig.json node --import tsx ops/runtime-validation/p321/replay-discovery-engine.mts \
//     <HOMOLOGATION_RESULTS.json absoluto> <arquivo de saída absoluto inexistente>
import fs from "node:fs";
import path from "node:path";
import { installOutboundGuard } from "../../../apps/api/src/homologation/outboundGuard";

const guard = installOutboundGuard([]);
const [source, out] = process.argv.slice(2);
if (!source || !path.isAbsolute(source) || !out || !path.isAbsolute(out)) throw new Error("uso: <HOMOLOGATION_RESULTS.json> <saída> (caminhos absolutos)");
if (fs.existsSync(out)) throw new Error("saída já existe (sem sobrescrita)");

const { replayDiscoveryHomologation, validateReplayRow, REPLAY_ACCESS_CONTEXT_KIND } = await import(
  "../../../apps/web/src/components/agents/frontDoorDiscoveryHomologationReplay"
);
type PhaseARecord = { scenarioId: string; input: string; classification: string; result: { outcome: string; meta: { interpretationSource: string } } | null };
const phaseA = JSON.parse(fs.readFileSync(source, "utf8")) as { mode: string; kind: string; records: PhaseARecord[] };
const rows = await replayDiscoveryHomologation(phaseA.records.map((record) => ({ scenarioId: record.scenarioId, input: record.input, result: record.result as never })));
const byId = new Map(phaseA.records.map((record) => [record.scenarioId, record]));
const validations = rows.map((row) => {
  const record = byId.get(row.scenarioId)!;
  return { scenarioId: row.scenarioId, phaseAClassification: record.classification,
    ...validateReplayRow(row, { outcome: record.result?.outcome ?? null, interpretationSource: record.result?.meta.interpretationSource ?? null }) };
});
const ids = rows.map((row) => row.scenarioId);
const report = {
  information_class: "INTERNAL",
  phaseA: { file: path.basename(source), mode: phaseA.mode, kind: phaseA.kind },
  interpretationOrigin: phaseA.mode === "real" ? "inferência real (fase A)" : "SIMULADA (provider sintético; não é inferência real)",
  availabilityBasis: `${REPLAY_ACCESS_CONTEXT_KIND}: contexto de acesso sintético; não representa disponibilidade operacional real de workspace`,
  outbound: guard.stats,
  suite: {
    scenarioCount: rows.length,
    distinctScenarios: new Set(ids).size,
    allComplete: rows.every((row) => row.kindFinal !== null && typeof row.content === "string" && row.content.length > 0),
    allShouldCreateRunFalse: rows.every((row) => row.shouldCreateRun === false),
    noEconomy: rows.every((row) => !row.mentionsEconomy),
    noOutbound: guard.stats.allowed === 0 && guard.stats.denied === 0,
    allScenariosPassed: validations.every((validation) => validation.passed),
  },
  validations,
  rows,
};
guard.restore();
const fd = fs.openSync(out, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
fs.writeSync(fd, JSON.stringify(report, null, 2));
fs.fsyncSync(fd);
fs.closeSync(fd);
process.stdout.write(`${JSON.stringify({ out, suite: report.suite, outbound: report.outbound })}\n`);
