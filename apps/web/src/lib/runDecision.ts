export type Operation = "approve" | "adopt" | "reject" | "replay";
export type DecisionRequest = Readonly<{
  operation: Operation; runId: string; body: string; tenantId: string; workspaceId: string;
}>;
export type DecisionContext = {
  tenantId: string; workspaceId: string; userId: string; tokenId: string;
  scope: string; revision: string; runId: string; audience: string;
};

export function runDecisionMessage(error: unknown) {
  const e = error as { message?: string; status?: number; body?: { committed?: boolean; error?: { code?: string } } };
  if (e?.body?.committed) return "A decisão já foi registrada. Confira o histórico antes de continuar.";
  switch (e?.body?.error?.code ?? e?.message) {
    case "RUN_DECISION_CANCELLED": return "Autorização cancelada.";
    case "RUN_DECISION_TIMEOUT": return "A confirmação expirou. Inicie uma nova decisão.";
    case "RUN_DECISION_POPUP": return "Permita a janela de confirmação e tente novamente.";
    case "RUN_DECISION_CONTEXT_CHANGED":
    case "RUN_DECISION_STALE": return "A sessão ou a Run mudou. Atualize os dados e revise a decisão.";
    case "RUN_DECISION_BUSY": return "Já existe uma decisão em andamento para esta Run.";
    case "RUN_REPLAY_INELIGIBLE": return "Esta Run não permite reexecução.";
    case "RUN_DECISION_UNAVAILABLE":
    case "RUN_DECISION_VERIFIER_UNAVAILABLE": return "A autorização humana está indisponível. Consulte o administrador.";
    case "RUN_DECISION_PROOF_INVALID": return "A prova de autorização é inválida ou expirou.";
  }
  if (e?.status === 403) return "Decisão recusada. Confira suas permissões e a confirmação individual.";
  if (e?.status === 401) return "Entre novamente para confirmar sua decisão.";
  return "Não foi possível confirmar a operação. Confira o histórico antes de tentar novamente.";
}

export function validateProof(value: unknown, now = Date.now()): string {
  const fields = typeof value === "string" && /^(?:v1|v2\.[a-f0-9]{32})\.[a-f0-9]{32}\.(\d{13})\.(\d{13})\.[A-Za-z0-9_-]{86}$/.exec(value);
  if (!fields || Number(fields[1]) > now || Number(fields[2]) <= now ||
      Number(fields[2]) - Number(fields[1]) > 120000) throw new Error("RUN_DECISION_PROOF_INVALID");
  return value as string;
}

// This is a transport, never a signer. The issuer runs on a dedicated, trusted origin.
// Open synchronously during the click. Send no bearer or credentials, even in the URL.
export function interactiveProof(
  url: string | undefined, request: DecisionRequest,
  context: () => Promise<DecisionContext>, current: () => boolean,
  browser: Window = window,
): Promise<string> {
  let target: URL;
  try { target = new URL(url || ""); } catch { throw new Error("RUN_DECISION_UNAVAILABLE"); }
  if (target.protocol !== "https:" || target.origin === browser.location.origin ||
      target.username || target.password || target.hash || target.search || !browser.isSecureContext)
    throw new Error("RUN_DECISION_UNAVAILABLE");
  const id = browser.crypto.randomUUID();
  const popup = browser.open(target.href, "_blank", "popup,width=540,height=720");
  if (!popup) throw new Error("RUN_DECISION_POPUP");
  return new Promise<string>((resolve, reject) => {
    let started = false, sent = false, done = false;
    const finish = (error?: unknown, proof?: string) => {
      if (done) return;
      done = true;
      browser.removeEventListener("message", receive);
      browser.removeEventListener("pagehide", cancel);
      browser.clearInterval(tick);
      browser.clearTimeout(timeout);
      try { popup.close(); } catch { /* window already detached */ }
      if (proof) resolve(proof);
      else reject(error || new Error("RUN_DECISION_CANCELLED"));
    };
    const cancel = () => finish();
    const receive = async (event: MessageEvent) => {
      if (done || event.origin !== target.origin || event.source !== popup) return;
      const data = event.data;
      try {
        if (!current()) throw new Error("RUN_DECISION_CONTEXT_CHANGED");
        if (!started && data?.type === "eiah.decision.ready.v1") {
          started = true;
          const binding = await context();
          if (done) return;
          if (!current() || binding.runId !== request.runId || binding.tenantId !== request.tenantId ||
              binding.workspaceId !== request.workspaceId || binding.scope !== "runs.approve" ||
              !binding.userId || !binding.tokenId || !binding.audience || !binding.revision)
            throw new Error("RUN_DECISION_CONTEXT_CHANGED");
          sent = true;
          popup.postMessage({ type: "eiah.decision.request.v1", id, binding,
            operation: request.operation, body: request.body }, target.origin);
          return;
        }
        if (!sent || data?.id !== id) return;
        if (data.type === "eiah.decision.cancel.v1") return cancel();
        if (data.type === "eiah.decision.proof.v1") finish(undefined, validateProof(data.proof));
      } catch (error) { finish(error); }
    };
    const tick = browser.setInterval(() => {
      if (!current()) finish(new Error("RUN_DECISION_CONTEXT_CHANGED"));
      else if (popup.closed) cancel();
    }, 300);
    const timeout = browser.setTimeout(() => finish(new Error("RUN_DECISION_TIMEOUT")), 120000);
    browser.addEventListener("message", receive);
    browser.addEventListener("pagehide", cancel);
  });
}
