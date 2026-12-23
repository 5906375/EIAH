/**
 * P3.2.1 — CLI do executor isolado de homologação da descoberta semântica (fora do runtime de validação).
 *
 *   Simulação (padrão):  node --import tsx src/homologation/runFrontDoorDiscoveryHomologation.ts --out <dir novo>
 *   Real (desabilitado): exige EIAH_HOMOLOGATION_MODE=real + confirmação + arquivo privado de credencial + ledger.
 *
 * Nunca imprime nem grava valores, fragmentos, comprimentos ou hashes de credenciais. Somente dados sintéticos; nenhum banco
 * real (cliente somente leitura sintético para getAgentProfile; DATABASE_URL só o sentinela inalcançável). Ver
 * docs/ops/p321-discovery-homologation.md para o procedimento.
 */
import fs from "node:fs";
import path from "node:path";
import { installOutboundGuard, PROVIDER_DESTINATIONS } from "./outboundGuard";

// Guarda de saída: instalada no início de main(), ANTES de qualquer import dinâmico (runtime central, providers, pacote de
// dados). Importar este módulo (ex.: testes de loadPrivateCredential) não altera o processo.
let guard: ReturnType<typeof installOutboundGuard> | null = null;

const SENTINEL_DATABASE_URL = "postgresql://homologation:none@127.0.0.1:1/none";
const SYNTHETIC_TENANT = "tenant-homologacao-sintetico";
const SYNTHETIC_WORKSPACE = "workspace-homologacao-sintetico";

function fail(code: number, message: string): never {
  process.stderr.write(`${JSON.stringify({ ok: false, error: message })}\n`);
  guard?.restore();
  process.exit(code);
}

function parseArgs(argv: string[]) {
  const outIndex = argv.indexOf("--out");
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (!out || !path.isAbsolute(out)) fail(2, "--out <diretório absoluto inexistente> é obrigatório");
  if (fs.existsSync(out)) fail(2, "--out já existe (sem sobrescrita)");
  // --scenario <id> (repetível): seleção explícita; a política por modo é aplicada por resolveScenarioSelection.
  const scenarioIds: string[] = [];
  argv.forEach((arg, index) => {
    if (arg === "--scenario") {
      const id = argv[index + 1];
      if (!id || id.startsWith("--")) fail(2, "--scenario exige um identificador");
      scenarioIds.push(id);
    }
  });
  return { out, scenarioIds: scenarioIds.length > 0 ? scenarioIds : null };
}

/** Diretório não pode estar dentro de um repositório Git (credencial fora do Git). */
function insideGitRepository(start: string) {
  let current = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(current, ".git"))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/**
 * Carrega SOMENTE a variável de credencial do provider autorizado a partir de arquivo privado. Valida o arquivo sem jamais
 * expor o conteúdo. Erros citam apenas a regra violada.
 */
/** Regras comuns de arquivo privado do proprietário (credencial e autorização). Erros citam só a regra violada. */
function assertPrivateFile(file: string, label: string) {
  if (!path.isAbsolute(file)) throw new Error(`${label}: caminho deve ser absoluto`);
  const st = fs.lstatSync(file);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`${label}: deve ser arquivo regular (sem link simbólico)`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new Error(`${label}: dono deve ser o usuário do processo`);
  if ((st.mode & 0o777) !== 0o600) throw new Error(`${label}: permissão deve ser 0600`);
  const dir = fs.lstatSync(path.dirname(file));
  if (dir.isSymbolicLink() || (dir.mode & 0o777) !== 0o700) throw new Error(`${label}: diretório deve ser 0700 e não pode ser link simbólico`);
  if (insideGitRepository(path.dirname(file))) throw new Error(`${label}: arquivo não pode estar dentro de repositório Git`);
}

/** Manifesto de autorização do proprietário (JSON). A validação de conteúdo e vínculo é feita pela biblioteca. */
export function loadOwnerAuthorizationFile(file: string): unknown {
  assertPrivateFile(file, "autorização");
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error("autorização: JSON inválido");
  }
}

/**
 * Trava exclusiva do ledger (concorrência): criação O_EXCL ao lado do ledger; liberada só por quem a criou. Se já existir,
 * a execução é recusada (concorrente ou trava órfã — verificar manualmente antes de remover).
 */
export function acquireLedgerLock(ledgerPath: string) {
  const lockPath = `${ledgerPath}.lock`;
  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  let fd: number;
  try {
    fd = fs.openSync(lockPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  } catch {
    throw new Error("ledger: trava existente (execução concorrente ou trava órfã); verificar antes de nova execução");
  }
  fs.writeSync(fd, token);
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  return {
    release() {
      if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, "utf8") === token) fs.unlinkSync(lockPath);
    },
  };
}

/** Executa `work` sob a trava exclusiva do ledger; a trava é liberada mesmo se a leitura do histórico ou a execução falhar. */
export async function withLedgerLock<T>(ledgerPath: string, work: () => Promise<T>): Promise<T> {
  const lock = acquireLedgerLock(ledgerPath);
  try {
    return await work();
  } finally {
    lock.release();
  }
}

export function loadPrivateCredential(file: string, allowedKey: string, knownKeys: readonly string[]): string {
  assertPrivateFile(file, "credencial");
  let value: string | null = null;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error("credencial: formato esperado CHAVE=VALOR");
    const key = line.slice(0, eq).trim();
    if (key === allowedKey) {
      if (value !== null) throw new Error("credencial: chave duplicada");
      value = line.slice(eq + 1).trim();
    } else if (knownKeys.includes(key)) {
      throw new Error("credencial: arquivo contém credencial de provider não autorizado (privilégio mínimo)");
    } else {
      throw new Error("credencial: chave inesperada no arquivo");
    }
  }
  if (!value) throw new Error("credencial: chave do provider autorizado ausente ou vazia");
  return value;
}

async function main() {
  // 1) Nenhuma conexão até a configuração ser validada.
  guard = installOutboundGuard([]);
  const { out, scenarioIds } = parseArgs(process.argv.slice(2));

  // 2) Nenhum banco real: só o sentinela inalcançável (exigido apenas para inicializar o cliente do pacote de dados).
  const db = process.env.DATABASE_URL;
  if (db && db !== SENTINEL_DATABASE_URL) fail(2, "DATABASE_URL definido para outro destino: recusado (homologação não acessa bancos)");
  process.env.DATABASE_URL = SENTINEL_DATABASE_URL;

  const lib = await import("./frontDoorDiscoveryHomologation");
  const mode = process.env.EIAH_HOMOLOGATION_MODE === "real" ? "real" : "simulation";

  // 3) Credencial (somente modo real), do arquivo privado; nunca do ambiente herdado nem do chat.
  if (mode === "real") {
    for (const key of Object.values(lib.PROVIDER_CREDENTIAL_ENV)) {
      if (process.env[key]) fail(2, "credencial herdada do ambiente recusada: use somente o arquivo privado");
    }
    const provider = (process.env.EIAH_DISCOVERY_LLM_MODEL ?? "").split(":")[0];
    const key = lib.PROVIDER_CREDENTIAL_ENV[provider];
    const file = process.env.EIAH_HOMOLOGATION_SECRET_FILE;
    if (!key || !file) fail(2, "modo real exige provider suportado e EIAH_HOMOLOGATION_SECRET_FILE");
    try {
      process.env[key] = loadPrivateCredential(file, key, Object.values(lib.PROVIDER_CREDENTIAL_ENV));
    } catch (error) {
      fail(2, error instanceof Error ? error.message : "credencial inválida");
    }
  }

  const settings = lib.readHomologationSettings(process.env);
  if (settings.errors.length > 0) fail(2, `configuração recusada: ${settings.errors.join("; ")}`);
  let selectedScenarios: ReturnType<typeof lib.resolveScenarioSelection> = [];
  try {
    selectedScenarios = lib.resolveScenarioSelection(settings.mode, scenarioIds);
  } catch (error) {
    fail(2, `seleção recusada: ${error instanceof Error ? error.message : "inválida"}`);
  }

  // 4) Saída: simulação nenhuma; real só o host oficial do provider autorizado.
  if (settings.mode === "real") {
    const destination = settings.provider ? PROVIDER_DESTINATIONS[settings.provider] : undefined;
    if (!destination) fail(2, "provider sem destino oficial conhecido");
    guard?.restore();
    guard = installOutboundGuard([destination]);
  }

  const { executeLlmStep } = await import("../orchestrator/llmExecutor");
  const { getAgentProfile } = await import("../services/agents");
  const { llmRegistry } = await import("@eiah/core/llm/LLMRegistry");

  // 5) Simulação: provider SINTÉTICO neste processo (rótulo explícito; nunca evidência de inferência real).
  if (settings.mode === "simulation") {
    const { SIMULATED_INTERPRETATIONS } = await import("./simulatedInterpretations");
    const simulatedFault = settings.simulatedFault;
    llmRegistry.register({
      name: settings.provider ?? "openai",
      // Provider SINTÉTICO declara saída estruturada (para exercitar o caminho canônico); nunca evidência real.
      capabilities: { structuredOutputs: ["json_schema_strict", "text"] },
      chatCompletion: async (req) => {
        const user = req.messages.find((message) => message.role === "user")?.content ?? "";
        const match = Object.entries(SIMULATED_INTERPRETATIONS).find(([input]) => user.includes(JSON.stringify(input).slice(1, -1)));
        if (!match) throw new Error("simulated provider: cenário sem interpretação simulada");
        // Falha simulada aplicada SOMENTE aqui (provider sintético da simulação): chave extra => violação estrutural.
        const output = simulatedFault === "schema_violation" ? JSON.stringify({ ...match[1], simulatedExtraField: true }) : JSON.stringify(match[1]);
        return { id: "", output, raw: {}, finishReason: "stop", provider: "simulated", model: "simulated", modelUsed: "simulated" };
      },
    });
  }

  // 6) getAgentProfile com cliente SINTÉTICO somente leitura (sem conexão): registra o modelo do perfil EIAH.
  const reads: string[] = [];
  const syntheticClient = new Proxy({}, {
    get: (_target, model: string) => new Proxy({}, {
      get: (_inner, operation: string) => async () => {
        reads.push(`${model}.${operation}`);
        if (!/^(find|count)/.test(operation)) throw new Error("synthetic read-only client: write forbidden");
        return operation.startsWith("findMany") ? [] : operation === "count" ? 0 : null;
      },
    }),
  });
  const loadAgentModel = async () =>
    (await getAgentProfile(SYNTHETIC_TENANT, SYNTHETIC_WORKSPACE, "EIAH", syntheticClient as Parameters<typeof getAgentProfile>[3]))?.model ?? null;
  const profileModel = await loadAgentModel();

  fs.mkdirSync(out, { mode: 0o700 });
  const ledgerPath = settings.mode === "real" ? (settings.ledgerPath as string) : path.join(out, "ledger-simulation.jsonl");
  // Real: autorização do proprietário (arquivo privado) e trava exclusiva do ledger antes de ler o histórico.
  let ownerAuthorization: unknown;
  if (settings.mode === "real") {
    try {
      ownerAuthorization = loadOwnerAuthorizationFile(settings.authorizationFile as string);
    } catch (error) {
      fail(2, error instanceof Error ? error.message : "autorização inválida");
    }
  }
  // Real: a trava exclusiva do ledger envolve LEITURA do histórico, execução e registro; liberada em qualquer falha.
  const executeWithLedger = async () => {
    const priorLedger = lib.readLedgerFile(ledgerPath);
    const appendLedger = (entry: unknown) => {
      const fd = fs.openSync(ledgerPath, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
      try {
        fs.writeSync(fd, `${JSON.stringify(entry)}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    };

    return lib.runDiscoveryHomologation({ settings, scenarios: selectedScenarios, execute: executeLlmStep, loadAgentModel, priorLedger, appendLedger, ownerAuthorization });
  };
  const run = settings.mode === "real" ? await withLedgerLock(ledgerPath, executeWithLedger) : await executeWithLedger();
  const report = {
    information_class: "INTERNAL",
    kind: settings.mode === "real" ? "homologação com inferência real" : "SIMULAÇÃO (provider sintético; não é inferência real)",
    executedAt: new Date().toISOString(),
    // `mode` vem de `run` (igual a settings.mode).
    provider: settings.provider,
    model: settings.discovery.model,
    reasoningEffort: settings.discovery.reasoningEffort,
    selectedScenarios: selectedScenarios.map((scenario) => scenario.id),
    agentProfileModel: profileModel,
    syntheticClientReads: reads,
    limits: { maxCalls: settings.maxCalls, maxCostPerCallUsd: settings.maxCostPerCallUsd, maxTotalCostUsd: settings.maxTotalCostUsd, maxOutputTokens: settings.discovery.maxOutputTokens },
    prices: { inputPerMTokUsd: settings.discovery.priceInputPerMTokUsd, outputPerMTokUsd: settings.discovery.priceOutputPerMTokUsd },
    outbound: guard?.stats ?? null,
    ...run,
  };
  const fd = fs.openSync(path.join(out, "HOMOLOGATION_RESULTS.json"), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  fs.writeSync(fd, JSON.stringify(report, null, 2));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  process.stdout.write(`${JSON.stringify({ ok: true, mode: report.mode, calls: run.calls, spentUsd: run.spentUsd, outbound: guard?.stats ?? null,
    scenarios: run.records.map((record) => ({ id: record.scenarioId, classification: record.classification, outcome: record.result?.outcome ?? null, passed: record.evaluation?.passed ?? null })) })}\n`);
  guard?.restore();
}

if (process.argv[1] && process.argv[1].endsWith("runFrontDoorDiscoveryHomologation.ts")) {
  main().catch((error) => fail(1, error instanceof Error ? error.message.slice(0, 300) : "falha"));
}
