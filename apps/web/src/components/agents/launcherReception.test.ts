import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveLauncherReception, resolveLauncherReceptionOptions, resolveLauncherTurnDecision, detectLauncherRouteIntent } from "./chatLauncherEngine.ts";
import { eiahReceptionContractV1, resolveEiahTutorContractResponse, resolveEiahInformationalOption } from "./eiahTutorContracts.ts";
import { resolveSnapshotQuickReplies } from "./chatPresentationSnapshot.ts";
import { launcherThreadKey, launcherHistoryOwner, readLauncherThreadHistory, mergeLauncherReception } from "./launcherThreadHistory.ts";
import { presentationIdentityFromContext, presentationIdentityFromProfile } from "../../state/presentationIdentity.ts";
import { selectScopedLauncherState, reduceScopedLauncherState } from "./useScopedLauncherState.ts";

const owner = { userId: "synthetic-user-A", tenantId: "synthetic-tenant-A", workspaceId: "synthetic-workspace-A" };
const identity = { version: "eiah.user-presentation.v1" as const, ...owner, fullName: "Ana Exemplo", organizationName: "Organização Sintética" };
const input = { historyHydrated: true, messages: [], authenticated: true, scope: owner, identity, activeAgentId: "EIAH", localHour: 9 };

test("new identity sees no previous messages even before the hydration effect runs", () => {
  const state = { key: "A", value: ["Previous identity's private synthetic message"] };
  assert.deepEqual(selectScopedLauncherState(state, "B", []), []);
  assert.equal(selectScopedLauncherState(state, "A", []), state.value);
});
test("old callback cannot write into a new identity or even execute its updater", () => {
  const state = { key: "B", value: ["Current synthetic conversation"] }; let called = false;
  assert.equal(reduceScopedLauncherState(state, "A", "B", () => { called = true; return ["Old result"]; }, []), state);
  assert.equal(called, false);
});
test("hydrating a new scope starts from its own empty state instead of old messages", () => {
  const state = { key: "A", value: ["Old"] };
  assert.deepEqual(reduceScopedLauncherState(state, "B", "B", previous => [...previous, "Current"], []), { key: "B", value: ["Current"] });
});
test("idempotent same-scope updates keep state identity and do not append another greeting", () => {
  const state = { key: "A", value: ["Greeting"] };
  assert.equal(reduceScopedLauncherState(state, "A", "A", previous => previous, []), state);
});

test("automatic reception is an EIAH informational snapshot, independent of specialist catalogue", () => {
  const result = resolveLauncherReception(input)!;
  assert.match(result.content, /Bom dia, Ana! Boas-vindas à EIAH/);
  assert.match(result.content, /Sou o EIAH/); assert.match(result.content, /Organização Sintética/);
  assert.equal(result.role, "assistant"); assert.equal(result.presentationSnapshot.snapshotVersion, "v1");
  assert.equal(result.presentationSnapshot.quickReplySource, "agent_contract");
  assert.equal(result.presentationSnapshot.showConfidence, false);
  assert.equal(resolveSnapshotQuickReplies(result.presentationSnapshot).length, 3);
  assert.equal("runId" in result, false);
});

for (const [hour, expected] of [[0, "Boa noite"], [4, "Boa noite"], [5, "Bom dia"], [11, "Bom dia"], [12, "Boa tarde"], [17, "Boa tarde"], [18, "Boa noite"], [23, "Boa noite"], [-1, "Olá"], [NaN, "Olá"]] as const) {
  test(`local clock greeting at ${hour}`, () => assert.ok(resolveLauncherReception({ ...input, localHour: hour })!.content.startsWith(expected)));
}

for (const [name, override] of [
  ["hydration incomplete", { historyHydrated: false }], ["restored conversation", { messages: [{ id: "previous" }] }],
  ["logged out", { authenticated: false }], ["unknown user", { scope: { ...owner, userId: undefined } }],
  ["different user", { identity: { ...identity, userId: "other-user" } }],
  ["different tenant", { identity: { ...identity, tenantId: "other-tenant" } }],
  ["different workspace", { identity: { ...identity, workspaceId: "other-workspace" } }],
  ["context not confirmed", { identity: undefined }], ["specialist selected", { activeAgentId: "Guardian" }],
  ["IMOB journey", { activeDomain: "imob" }], ["Logistica journey", { activeDomain: "logistica" }],
  ["proposal journey", { topic: "proposal" }], ["navigation handoff", { domainHint: "imob" }],
] as const) test(`reception preserves ${name}`, () => assert.equal(resolveLauncherReception({ ...input, ...override }), null));

for (const fullName of [undefined, "", "name@example.invalid", owner.userId, "7e6871b6-48d0-426a-8adc-87542aad277c"]) {
  test(`missing or technical name remains neutral (${fullName ?? "absent"})`, () => {
    const result = resolveLauncherReception({ ...input, identity: { ...identity, fullName } })!;
    assert.ok(result.content.startsWith("Bom dia!")); assert.doesNotMatch(result.content, /example.invalid|synthetic-user|7e6871b6/);
  });
}

test("no first-access, role or profession is invented from local absence or organization", () => {
  const result = resolveLauncherReception({ ...input, identity: { ...identity, organizationName: "Escritório Sintético" } })!;
  assert.doesNotMatch(result.content, /primeiro acesso|advogad|founder|administrador|UUID/i);
});
test("organization cannot expose technical identifiers or inject markdown", () => {
  assert.doesNotMatch(resolveLauncherReception({ ...input, identity: { ...identity, organizationName: owner.tenantId } })!.content, /synthetic-tenant/);
  assert.match(resolveLauncherReception({ ...input, identity: { ...identity, organizationName: "[Empresa](https://invalid.example)" } })!.content, /\\\[Empresa\\\]/);
});
test("repeat effects, restored greeting and StrictMode replay cannot duplicate or replace messages", () => {
  const reception = resolveLauncherReception(input)!;
  let messages = mergeLauncherReception([], reception);
  assert.equal(mergeLauncherReception(messages, reception), messages);
  assert.equal(resolveLauncherReception({ ...input, messages }), null);
  const existing = [{ ...reception, id: "existing", content: "Preservar histórico" }];
  assert.equal(mergeLauncherReception(existing, reception), existing);
  messages = mergeLauncherReception([], reception); assert.equal(messages.length, 1);
});

for (const entry of eiahReceptionContractV1.continuations) {
  test(`authorized continuation resolves in existing tutor and real turn engine: ${entry.label}`, async () => {
    assert.notEqual(resolveEiahTutorContractResponse({ input: entry.label, accessContext: owner })?.intentId, "platform_overview_fallback");
    const fetch = globalThis.fetch; let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("Unexpected request"); };
    try {
      const decision = await resolveLauncherTurnDecision({ input: entry.label, trimmedInput: entry.label,
        routeIntent: detectLauncherRouteIntent(entry.label, false), proposalMode: false, isUnifiedEiah: true,
        eiahMode: "help", agentProfile: null, catalogAgents: [], intentUnknown: false, confidence: 1, accessContext: owner });
      assert.ok(decision?.content); assert.equal(decision?.shouldCreateRun, false); assert.equal(calls, 0);
    } finally { globalThis.fetch = fetch; }
  });
}

test("history namespaces separate every identity and tenant/workspace", () => {
  const keys = [owner, { ...owner, userId: "user-B" }, { ...owner, tenantId: "tenant-B" }, { ...owner, workspaceId: "workspace-B" }].map(v => launcherThreadKey("legacy", v));
  assert.equal(new Set(keys).size, 4); assert.equal(launcherThreadKey("legacy", owner), keys[0]);
});
test("a stored user id never restores private history before the current server context confirms its owner", () => {
  assert.equal(launcherHistoryOwner({ ...owner, authenticated: true }).userId, "");
  assert.equal(launcherHistoryOwner({ ...owner, authenticated: true, identity: { ...identity, userId: "other" } }).userId, "");
  assert.deepEqual(launcherHistoryOwner({ ...owner, authenticated: true, identity }), owner);
  let read = false;
  assert.equal(readLauncherThreadHistory({ getItem: () => { read = true; return null; } }, "new", "old", { ...owner, userId: "" }).writable, false);
  assert.equal(read, false);
});
test("unowned legacy remains byte-identical, unreadopted and not deleted", () => {
  const original = JSON.stringify({ messages: [{ id: "old", role: "user", content: "Unattributed synthetic conversation" }] });
  const store = new Map([["legacy", original]]); const key = launcherThreadKey("legacy", owner);
  const result = readLauncherThreadHistory({ getItem: k => store.get(k) ?? null }, key, "legacy", owner);
  assert.equal(result.snapshot, null); assert.equal(result.legacyPreserved, true); assert.equal(store.get("legacy"), original);
  assert.equal(result.writable, true); assert.equal(store.size, 1);
});
test("owned history roundtrip preserves messages and tracking; refresh/return adds no reception", () => {
  const snapshot = { owner, messages: [{ id: "old", role: "assistant", content: "Historical synthetic response" }], runId: null, tracking: null };
  const key = launcherThreadKey("legacy", owner); const raw = JSON.stringify(snapshot);
  const result = readLauncherThreadHistory({ getItem: k => k === key ? raw : null }, key, "legacy", owner);
  assert.deepEqual(result.snapshot, snapshot); assert.equal(result.writable, true);
  assert.equal(resolveLauncherReception({ ...input, messages: result.snapshot!.messages }), null);
});
test("other-owner and corrupted scoped records are preserved and not writable", () => {
  for (const raw of ["{broken", JSON.stringify({ owner: { ...owner, userId: "other" }, messages: [] })]) {
    const key = launcherThreadKey("legacy", owner);
    const result = readLauncherThreadHistory({ getItem: k => k === key ? raw : null }, key, "legacy", owner);
    assert.equal(result.writable, false); assert.equal(result.source, "unverified_scoped"); assert.equal(result.snapshot, null);
  }
});
test("an owner label in a shared legacy record is not authorship proof and never causes automatic adoption", () => {
  const raw = JSON.stringify({ owner, messages: [{ id: "old", role: "user", content: "Owned legacy" }] });
  const storage = { getItem: (key: string) => key === "legacy" ? raw : null }; const key = launcherThreadKey("legacy", owner);
  assert.equal(readLauncherThreadHistory(storage, key, "legacy", owner).source, "empty");
  assert.equal(readLauncherThreadHistory(storage, key, "legacy", owner).snapshot, null);
  assert.equal(storage.getItem("legacy"), raw);
});
test("storage denial keeps a memory-only conversation and cannot authorize a write", () => {
  const result = readLauncherThreadHistory({ getItem: () => { throw Error("Denied"); } }, "new", "old", owner);
  assert.equal(result.source, "storage_unavailable"); assert.equal(result.writable, false);
});
test("existing authenticated profile projection is memory-only, scoped and rejects late responses", () => {
  const initial = { ...owner, token: "synthetic-session", presentationIdentity: identity };
  const profile = { fullName: "Ana Exemplo", tenant: { id: owner.tenantId, name: "Organização Sintética" }, workspace: { id: owner.workspaceId, name: "Workspace Sintético" } };
  const projectedIdentity = presentationIdentityFromProfile(initial, profile, initial)!; assert.equal(projectedIdentity.fullName, "Ana Exemplo");
  for (const current of [{ ...initial, token: "another-session" }, { ...initial, userId: "other" }, { ...initial, workspaceId: "other" }]) {
    assert.equal(presentationIdentityFromProfile(initial, profile, current), undefined);
  }
  assert.equal(presentationIdentityFromContext({ ...owner, branding: { brandName: "Organização Sintética" } }, projectedIdentity)?.fullName, "Ana Exemplo");
  assert.equal(presentationIdentityFromContext({ ...owner, userId: "other" }, projectedIdentity)?.fullName, undefined);
  assert.equal(presentationIdentityFromProfile(initial, profile, { ...initial, presentationIdentity: undefined }), undefined);
});
test("the launcher's reception path carries no local greeting rule or profile request", () => {
  const source = readFileSync(new URL("./ChatAgentLauncher.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /identityShown|eiah:greeted|apiGetProfile/);
  assert.doesNotMatch(source, /Boas-vindas à EIAH|Identifiquei seu cadastro/);
  assert.match(source, /readLauncherThreadHistory/); assert.match(source, /resolveLauncherReception/);
});


test("reception presentation belongs to EIAH; snapshot v1 remains unchanged", () => {
  const message = resolveLauncherReception(input)!;
  const presentation = resolveLauncherReceptionOptions({ messageId: message.id, snapshot: message.presentationSnapshot, authenticated: true });
  assert.equal(presentation?.heading, "Por onde gostaria de começar?");
  assert.equal(presentation?.layout, "stacked"); assert.equal(presentation?.maxWidth, 420);
  assert.equal(presentation?.interaction, "informational_turn");
  assert.deepEqual(presentation?.options.map(x => x.label), message.presentationSnapshot.quickReplies);
  assert.equal("reception" in message.presentationSnapshot, false);
});

for (const [label, change] of [
  ["generic help", { messageId: "assistant-help-1" }],
  ["specialist", { activeAgentId: "Guardian" }], ["IMOB", { activeDomain: "imob" }],
  ["Logistica", { activeDomain: "logistica" }], ["proposal", { proposalMode: true }],
  ["unconfirmed identity", { authenticated: false }],
] as const) test(`one-click exception never extends to ${label}`, () => {
  const reception = resolveLauncherReception(input)!;
  assert.equal(resolveLauncherReceptionOptions({ messageId: reception.id, snapshot: reception.presentationSnapshot, authenticated: true, ...change }), null);
});

for (const change of [
  { quickReplySource: "backend_payload" }, { routeIntent: "help" }, { compatibilityMode: "legacy_conservative" },
  { quickReplies: ["Aprovar pagamento"] }, { quickReplies: [] }, { verticalContext: "IMOB" },
  { frontDoorAccessCard: true }, { verticalActivation: { status: "proposed" } },
]) test(`sensitive or unrelated snapshot cannot acquire reception interaction: ${JSON.stringify(change)}`, () => {
  const reception = resolveLauncherReception(input)!;
  assert.equal(resolveLauncherReceptionOptions({ messageId: reception.id,
    snapshot: { ...reception.presentationSnapshot, ...change } as typeof reception.presentationSnapshot, authenticated: true }), null);
});

for (const entry of eiahReceptionContractV1.continuations.slice(0, 3)) {
  test(`one-click ${entry.label} reuses canonical intent without external/operational dispatch`, async () => {
    const message = resolveLauncherReception(input)!;
    const fetch = globalThis.fetch; let calls = 0, consumed = 0;
    globalThis.fetch = async () => { calls++; throw new Error("Unexpected external/provider request"); };
    try {
      const decision = await resolveLauncherTurnDecision({ input: entry.label, trimmedInput: entry.label,
        receptionSelection: { messageId: message.id, snapshot: message.presentationSnapshot, label: entry.label },
        routeIntent: "help", proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null,
        catalogAgents: [], intentUnknown: false, confidence: 1, accessContext: { ...owner, activeDomain: "core" },
        imobOperationalContinuation: { available: true, consume: async () => { consumed++; } } });
      assert.equal(decision?.shouldCreateRun, false); assert.equal(decision?.persistIntent?.intent, entry.intentId);
      assert.ok(decision?.content); assert.ok(decision?.resolvedQuickReplies?.length);
      assert.equal(calls, 0); assert.equal(consumed, 0);
      if (entry.intentId === "top_menu_overview") assert.match(decision!.content!, /menu principal/);
      assert.doesNotMatch(decision!.content!, /você é (?:advogad|corretor|administrador)/i);
    } finally { globalThis.fetch = fetch; }
  });
}

for (const label of ["Aprovar", "Ativar IMOB", "Pagar agora", "Criar run", "Alterar dados", "Começar uma conversa"]) {
  test(`non-allowlisted auto-selection is blocked before other handlers: ${label}`, async () => {
    const reception = resolveLauncherReception(input)!; let calls = 0;
    const decision = await resolveLauncherTurnDecision({ input: label, trimmedInput: label,
      receptionSelection: { messageId: reception.id, snapshot: reception.presentationSnapshot, label },
      routeIntent: "orchestrator", proposalMode: false, isUnifiedEiah: true, eiahMode: "help",
      agentProfile: null, catalogAgents: [], intentUnknown: false, confidence: 1, accessContext: owner,
      imobOperationalContinuation: { available: true, consume: async () => { calls++; } } });
    assert.equal(decision?.shouldCreateRun, false); assert.match(decision!.content!, /não está disponível/);
    assert.equal(calls, 0);
  });
}


test("frozen P3.1 greeting keeps its original question without repeating the presentation heading", () => {
  const message = resolveLauncherReception(input)!;
  const content = `${message.content}\n\n${eiahReceptionContractV1.question}`;
  const original = JSON.stringify({ ...message, content });
  const presentation = resolveLauncherReceptionOptions({ messageId: message.id, content,
    snapshot: message.presentationSnapshot, authenticated: true });
  assert.equal(presentation?.heading, null); assert.equal(presentation?.options.length, 3);
  assert.equal(JSON.stringify({ ...message, content }), original);
});


test("reception choices have distinct useful content and an explicit discovery question without specialists", async () => {
  const reception = resolveLauncherReception(input)!; const replies: string[] = [];
  for (const option of eiahReceptionContractV1.continuations.slice(0, 3)) {
    const decision = await resolveLauncherTurnDecision({ input: option.label, trimmedInput: option.label,
      receptionSelection: { messageId: reception.id, snapshot: reception.presentationSnapshot, label: option.label },
      routeIntent: "help", proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null,
      catalogAgents: [], intentUnknown: false, confidence: 1, accessContext: { ...owner, activeDomain: "core", entitlements: {} } });
    assert.equal(decision?.shouldCreateRun, false); replies.push(decision!.content!);
  }
  assert.equal(new Set(replies).size, 3);
  assert.match(replies[0], /Sou o EIAH/); assert.match(replies[0], /contexto/);
  assert.match(replies[1], /menu principal/); assert.match(replies[1], /Runs/); assert.match(replies[1], /Chat/);
  assert.match(replies[2], /Qual é sua atividade e o que você gostaria de resolver ou melhorar\?/);
  assert.doesNotMatch(replies[2], /você é (?:advogad|corretor|administrador)/i);
});

test("the reception discovery question does not overwrite the generic next-steps knowledge contract", () => {
  const reply = resolveEiahTutorContractResponse({ input: "próximos passos", accessContext: owner });
  assert.equal(reply?.intentId, "next_steps_generic"); assert.match(reply!.content, /objetivo principal/);
  assert.doesNotMatch(reply!.content, /Qual é sua atividade/);
});


const guidanceSnapshot = (quickReplies = ["Explique as páginas", "Me mostre o caminho mais rápido"]) => ({
  ...resolveLauncherReception(input)!.presentationSnapshot, routeIntent: "help" as const,
  renderVariant: "simple_help" as const, eiahMode: "help" as const, quickReplySource: "backend_payload" as const, quickReplies,
});

for (const label of ["Explique as páginas", "Me mostre o caminho mais rápido", "Entender Runs", "Entender Chat", "Entender Billing", "Entender Marketplace", "Verificar acesso", "Selecionar workspace"]) {
  test(`declared guidance option resolves semantically and locally: ${label}`, async () => {
    const option = resolveEiahInformationalOption(label, owner); assert.ok(option);
    let calls = 0, consumed = 0; const original = globalThis.fetch;
    globalThis.fetch = async () => { calls++; throw Error("External access forbidden"); };
    try {
      const snapshot = guidanceSnapshot([label]);
      const presented = resolveLauncherReceptionOptions({ messageId: "assistant-help_reply-existing", snapshot, authenticated: true, accessContext: owner });
      assert.equal(presented?.heading, "Quer aprofundar algo?");
      assert.equal(presented?.options[0].interaction, "informational_turn");
      const decision = await resolveLauncherTurnDecision({ input: label, trimmedInput: label,
        receptionSelection: { messageId: "assistant-help_reply-existing", snapshot, label },
        routeIntent: "help", proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null,
        catalogAgents: [], intentUnknown: false, confidence: 1, accessContext: { ...owner, activeDomain: "core" },
        imobOperationalContinuation: { available: true, consume: async () => { consumed++; } } });
      assert.equal(decision?.kind, "help_reply"); assert.equal(decision?.shouldCreateRun, false);
      assert.equal(decision?.content, resolveEiahTutorContractResponse({ input: label, accessContext: owner })?.content);
      assert.equal(decision?.persistIntent?.intent, option.intentId); assert.equal(calls, 0); assert.equal(consumed, 0);
    } finally { globalThis.fetch = original; }
  });
}

for (const label of ["Aprovar pagamento", "Ativar IMOB", "Ativar módulo no Marketplace", "Contratar serviço", "Pagar agora", "Criar run", "Quero criar um run", "Excluir documento", "Alterar dados", "Enviar dados a terceiros", "Transação blockchain", "opção inédita", "Entender Billing e pagar agora"]) {
  test(`unclassified or operational option remains manual and cannot auto-dispatch: ${label}`, async () => {
    assert.equal(resolveEiahInformationalOption(label, owner), null);
    const snapshot = guidanceSnapshot(["Explique as páginas", label]);
    const presentation = resolveLauncherReceptionOptions({ messageId: "assistant-help_reply-existing", snapshot, authenticated: true, accessContext: owner });
    assert.equal(presentation?.options[1].interaction, "fill_composer");
    const decision = await resolveLauncherTurnDecision({ input: label, trimmedInput: label,
      receptionSelection: { messageId: "assistant-help_reply-existing", snapshot, label },
      routeIntent: "orchestrator", proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null,
      catalogAgents: [], intentUnknown: false, confidence: 1, accessContext: owner });
    assert.equal(decision?.shouldCreateRun, false); assert.match(decision!.content!, /não está disponível/);
  });
}

for (const change of [
  { verticalContext: "IMOB" }, { verticalContext: "LEGAL" }, { governedRuntime: {} }, { proposalDomain: "saas" },
  { conversationStage: "qualification" }, { verticalHandoff: {} }, { verticalActivation: {} },
  { verticalApprovalChat: {} }, { verticalAccessNotice: {} }, { frontDoorBilling: {} }, { frontDoorAccessCard: true },
  { logisticaJourney: true }, { logisticaPendingDecisions: true }, { logisticaCase: {} }, { preDuimpCard: true },
  { imobManagementCard: true }, { imobHistoryCard: true }, { agentSwitchRequest: {} },
  { compatibilityMode: "legacy_conservative" }, { routeIntent: "orchestrator" }, { routeIntent: "proposal" },
  { renderVariant: "guided_flow" }, { eiahMode: "orchestrator" }, { showConfidence: true }, { quickReplySource: "none" },
]) test(`guidance never promotes unrelated or sensitive presentation: ${JSON.stringify(change)}`, () => {
  assert.equal(resolveLauncherReceptionOptions({ messageId: "assistant-help_reply-existing", authenticated: true,
    snapshot: { ...guidanceSnapshot(), ...change } as ReturnType<typeof guidanceSnapshot>, accessContext: owner }), null);
});

test("guidance reuses snapshot v1 without rewriting history or translating unknown labels", () => {
  const snapshot = guidanceSnapshot(["Explique as páginas", "Aprovar pagamento"]); const before = JSON.stringify(snapshot);
  const p = resolveLauncherReceptionOptions({ messageId: "historical-v1", snapshot, authenticated: true, accessContext: owner });
  assert.equal(JSON.stringify(snapshot), before); assert.equal(snapshot.snapshotVersion, "v1");
  assert.equal(p?.options[0].intentId, "top_menu_overview"); assert.equal(p?.options[1].label, "Aprovar pagamento");
  for (const change of [{ authenticated: false }, { activeAgentId: "Guardian" }, { activeDomain: "imob" }, { proposalMode: true }]) {
    assert.equal(resolveLauncherReceptionOptions({ messageId: "historical-v1", snapshot, authenticated: true, accessContext: owner, ...change }), null);
  }
});
