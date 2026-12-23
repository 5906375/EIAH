import { guidedPropertyFixture } from "../../../../../api/src/tests/fixtures/imob/guided-property-capture.fixture";
import { PropertyCaptureActiveError, openPropertyCapture, propertyCaptureActiveBody } from "../../../../../api/src/services/imob/imobChatConversationManagement";
import test, { type TestContext } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { LLMProviderError } from "@eiah/core/llm/LLMProviderError";
import assert from "node:assert/strict";
import { IMOB_ACTION_MENUS, type ImobActionMenuItem } from "@/features/imob/imobActionMenus";
import { createImobStructuredForms } from "./createImobStructuredForms";
import type { ImobFormState } from "./useImobFormState";
import type { ImobStructuredFormsHost, StructuredMessage } from "./types";
import { createImobFrontDoorForms, useImobFrontDoorForms, FRONT_DOOR_IMOB_THREAD, toLauncherMessage } from "./useImobFrontDoorForms";
import { IMOB_PROPERTY_CAPTURE_POLICY as propertyPolicy } from "@eiah/contracts";
import { interpretImobPropertyCapture } from "../../../../../api/src/services/imob/intake/imobPropertyCaptureIntake";
import { buildPropertyCreateForm } from "../../../../../api/src/services/imob/imobTurnResolver";
import { resolveSnapshotInputPlaceholder, resolveSnapshotQuickReplies } from "@/components/agents/chatPresentationSnapshot";
import { createPendingWorkTracker } from "@/lib/frontDoorPendingWork";
import { resolveImobTurn } from "../../../../../api/src/services/imob/imobTurnResolver";
import { proposalDraftRef } from "../../../../../api/src/services/imob/crm/imobProposalReviewContinuity";
import { resolveImobCrmTurnEngine } from "../../../../../api/src/services/imob/crm/imobCrmTurnEngine";
import { resolveImobPropertyUnitIntakeTurn } from "../../../../../api/src/services/imob/crm/imobCrmTurnEngine";
import { resolveImobSemanticIntent } from "../../../../../api/src/services/imob/imobSemanticIntentResolver";
import { withInlineDocumentFields } from "@/pages/app/imob/documentAttachForm";
import { buildPropertyBulkArchiveForm } from "@/pages/app/imob/propertyBulkArchive";
import type { apiResolveImobTurn, ImobResolveTurnResponse } from "@/lib/api";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ImobFrontDoorPart } from "./ImobFrontDoorPart";
import { getSession, updateSession } from "@/state/sessionStore";
import { detectLauncherRouteIntent, resolveLauncherTurnDecision } from "@/components/agents/chatLauncherEngine";
import { enrichLauncherDecisionWithFrontDoorDiscovery } from "@/components/agents/frontDoorDiscoveryEngine";

/** Estado de formulário em memória (sem React), como um chat qualquer manteria. */
function fakeState() {
  let values: Record<string, Record<string, string>> = {};
  let errors: Record<string, Record<string, string>> = {};
  const bulkArchiveRef = { current: {} as Record<string, any> };
  const state = {
    bulkArchiveRef,
    get bulkArchiveByMessageId() { return bulkArchiveRef.current; },
    setBulkArchiveByMessageId: (update: unknown) => {
      bulkArchiveRef.current = typeof update === "function" ? (update as (prev: Record<string, any>) => Record<string, any>)(bulkArchiveRef.current) : (update as Record<string, any>);
    },
    bulkArchiveScopeRef: { current: {} as Record<string, unknown> },
    bulkArchiveStopRef: { current: new Set<string>() },
    formValuesByMessageId: values,
    setFormValuesByMessageId: (update: unknown) => {
      values = typeof update === "function" ? (update as (prev: typeof values) => typeof values)(values) : (update as typeof values);
    },
    formErrorsByMessageId: errors,
    setFormErrorsByMessageId: (update: unknown) => {
      errors = typeof update === "function" ? (update as (prev: typeof errors) => typeof errors)(errors) : (update as typeof errors);
    },
    getFormRevision: () => 0,
    formLookupLoadingByMessageId: {},
    imobPropertyOptions: [],
    imobOwnerOptions: [],
    formSubmittingRef: { current: new Set<string>() },
    ownerNameConfirmedRef: { current: {} },
    ownerRecordsRef: { current: [] },
    ownerArchiveConfirmedRef: { current: {} },
    formFilesRef: { current: {} },
    pendingFormPrefillRef: { current: null as { submitTarget: string; values: Record<string, string> } | null },
    contractAfterLeaseRef: { current: null },
    propertyRecordsRef: { current: [] },
    resolveFormFieldOptions: () => [],
    resolveFormValuesForMessage: (message: StructuredMessage) => values[message.id] ?? {},
    updateFormFieldValue: () => undefined,
    applyCepLookupToForm: async () => null,
    prepareIncomingMessage: <M,>(message: M) => message,
  };
  return { state: state as unknown as ImobFormState, getValues: () => values, getErrors: () => errors, raw: state };
}

function fakeHost() {
  const appended: StructuredMessage[] = [];
  const updated: Array<[string, Partial<StructuredMessage>]> = [];
  const sent: Array<[string, string]> = [];
  const host: ImobStructuredFormsHost = {
    activeThreadId: "thread-1",
    appendMessage: (message) => appended.push(message),
    updateMessage: (id, patch) => updated.push([id, patch]),
    patchMessage: () => undefined,
    persistMessage: () => undefined,
    sendText: (text, options) => sent.push([text, options.displayText]),
  };
  return { host, appended, updated, sent };
}

const localItems = IMOB_ACTION_MENUS.flatMap((menu) => menu.items).filter(
  (item): item is Extract<ImobActionMenuItem, { kind: "local" }> => item.kind === "local",
);

// "Registrar locação encerrada" usa o formulário de locação do servidor: envia o pedido e pré-configura o formulário.
const FORMS_VIA_SERVER = new Set(["rental_historical"]);

test("todo item local dos menus abre um formulário estruturado na thread ativa do chat hospedeiro", () => {
  for (const item of localItems.filter((candidate) => !FORMS_VIA_SERVER.has(candidate.form))) {
    const { state } = fakeState();
    const { host, appended } = fakeHost();
    createImobStructuredForms(state, host).handleActionMenuSelect(item);
    assert.equal(appended.length, 1, item.id);
    assert.ok(appended[0].form?.submitTarget, `${item.id} sem submitTarget`);
    assert.equal(appended[0].thread?.id, "thread-1", item.id);
  }
});

test("menu 'Registrar locação encerrada' pede o formulário de locação já configurado como encerrada", () => {
  const { state, raw } = fakeState();
  const { host, sent, appended } = fakeHost();
  const item = localItems.find((candidate) => candidate.form === "rental_historical");
  assert.ok(item, "item de menu existe");
  createImobStructuredForms(state, host).handleActionMenuSelect(item);
  assert.equal(appended.length, 0);
  assert.deepEqual(raw.pendingFormPrefillRef.current, { submitTarget: "imob.rentals.create", values: { leaseState: "encerrada" } });
  assert.deepEqual(sent, [["cadastrar locatário", "Registrar locação encerrada"]]);
});

test("menus Negócios: venda e permuta abrem o formulário com o tipo certo", () => {
  for (const [form, kind] of [["deal_sale", "venda"], ["deal_exchange", "permuta"]] as const) {
    const item = localItems.find((candidate) => candidate.form === form);
    assert.ok(item, form);
    const { state } = fakeState();
    const { host, appended } = fakeHost();
    createImobStructuredForms(state, host).handleActionMenuSelect(item);
    assert.equal(appended[0].form?.submitTarget, "imob.deals.create");
    assert.equal(appended[0].form?.action, kind);
  }
});

test("itens de pedido (cadastrar) viram texto para o chat, com o rótulo exibido", () => {
  const { state } = fakeState();
  const { host, sent } = fakeHost();
  const forms = createImobStructuredForms(state, host);
  forms.handleActionMenuSelect({ id: "owner-create", label: "Cadastrar proprietário", kind: "prompt", prompt: "cadastrar proprietário" });
  assert.deepEqual(sent, [["cadastrar proprietário", "Cadastrar proprietário"]]);
});

test("próximo passo prepara o formulário seguinte já ligado ao cadastro", () => {
  const { state, raw } = fakeState();
  const { host, sent } = fakeHost();
  createImobStructuredForms(state, host).startPropertyCreateFor("owner-9");
  assert.deepEqual(raw.pendingFormPrefillRef.current, { submitTarget: "imob.properties.create", values: { ownerId: "owner-9" } });
  assert.deepEqual(sent, [["cadastrar imóvel", "Cadastrar imóvel"]]);
});

test("formulário que não é do IMOB estruturado fica com o chat; cancelar um estruturado fecha sem gravar", async () => {
  const { state } = fakeState();
  const { host, appended, updated } = fakeHost();
  const forms = createImobStructuredForms(state, host);
  const generic: StructuredMessage = {
    id: "m1",
    role: "assistant",
    text: "",
    form: { label: "Formulário genérico", entity: "anuncio", action: "publish", fields: [], actions: [] },
  };
  assert.equal(await forms.handleStructuredFormAction(generic, "submit"), false);

  forms.openRentalLifecycleForm("rental_history");
  const history = appended[0];
  assert.equal(await forms.handleStructuredFormAction(history, "cancel"), true);
  assert.deepEqual(updated, [[history.id, { form: undefined }]]);
  assert.equal(appended.at(-1)?.text, "Histórico fechado.");
});

test("enviar sem escolher o imóvel mostra o erro no campo, sem chamar a API", async () => {
  const { state, getErrors } = fakeState();
  const { host, appended } = fakeHost();
  const forms = createImobStructuredForms(state, host);
  forms.openRentalLifecycleForm("rental_history");
  assert.equal(await forms.handleStructuredFormAction(appended[0], "submit"), true);
  assert.deepEqual(getErrors()[appended[0].id], { propertyId: "Selecione o imóvel." });
});

const access = { tenantId: "tenant-test", workspaceId: "workspace-test", entitlements: { REAL_ESTATE_CORE: true } };
const caseContext = { caseId: "case-proposal", threadId: "thread-server", flow: "proposal.create", stage: "proposal_collecting", status: "pending_data" };
function proposalTurn() {
  return { ...resolveImobTurn({ message: "Quero gerar uma proposta comercial para um cliente.", access }), caseContext } as unknown as ImobResolveTurnResponse;
}

function frontDoorHarness(resolve: typeof apiResolveImobTurn = async () => ({ ok: true, data: proposalTurn() }), conversationGenerationRef = { current: 0 }, prepareForms = false,
  transport: Pick<Parameters<typeof createImobFrontDoorForms>[0], "getConversationScopeKey" | "getLatestAssistantMessageId" | "trackPending" | "getPropertyHistory" | "propertyIntakeTimeoutMs"> = {},
  // P11: por padrão a vertical NÃO reivindica o turno (os testes antigos seguem herméticos, sem rede).
  claim: NonNullable<Parameters<typeof createImobFrontDoorForms>[0]["claimTurn"]> = async () => ({ ok: true, claimed: false, data: null })) {
  const { state, raw, getValues, getErrors } = fakeState();
  const claimCalls: Parameters<typeof apiResolveImobTurn>[0][] = [];
  if (prepareForms) {
    // Executa o callback real do hook, com setters em memória, sem copiar a regra de prefill.
    const source = ts.createSourceFile("useImobFormState.ts", readFileSync(new URL("./useImobFormState.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    let callback: ts.Expression | undefined;
    function visit(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === "prepareIncomingMessage") {
        callback = (node.initializer as ts.CallExpression).arguments[0];
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.ok(callback);
    raw.prepareIncomingMessage = new Function("pendingFormPrefillRef", "setFormValuesByMessageId", "withInlineDocumentFields",
      ts.transpileModule(`return (${callback.getText(source)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    )(raw.pendingFormPrefillRef, raw.setFormValuesByMessageId, withInlineDocumentFields);
  }
  let messages: StructuredMessage[] = [];
  const calls: Parameters<typeof apiResolveImobTurn>[0][] = [];
  const echoed: string[] = [];
  const adapter = createImobFrontDoorForms({
    imobForms: state, getMessages: () => messages, ...transport,
    getConversationGeneration: () => conversationGenerationRef.current,
    appendStructured: (message) => { messages.push(raw.prepareIncomingMessage(message)); },
    patchStructured: (id, update) => { messages = messages.map((message) => message.id === id ? update(message) : message); },
    echoUser: (text) => echoed.push(text),
    resolveTurn: async (request) => { calls.push(JSON.parse(JSON.stringify(request))); return resolve(request); },
    claimTurn: async (request) => { claimCalls.push(JSON.parse(JSON.stringify(request))); return claim(request); },
  });
  function fill(message: StructuredMessage, values: Record<string, string> = {}) {
    raw.setFormValuesByMessageId((previous: Record<string, Record<string, string>>) => ({
      ...previous, [message.id]: { propertyId: "4455", offerAmount: "100000", buyerName: "Maria", buyerPhone: "47999998888", contractType: "venda", ...values },
    }));
  }
  return { ...adapter, imobForms: state, messages: () => messages, calls, claimCalls, echoed, fill, getValues, getErrors, raw,
    setMessages: (next: StructuredMessage[]) => { messages = next; }, conversationGenerationRef };
}

test("paridade Front Door: proprietário → imóvel → locação → contrato preenchido, sem criar run", async (t) => {
  const harness = frontDoorHarness(async (request) => ({ ok: true, data: {
    ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }),
    // Este teste isola a continuidade; a interpretação real é exercitada nos testes de intake abaixo.
    ...(request.intake === "property_units" ? { propertyUnitIntake: { status: "resolved", source: "openai", unitLabels: ["Kit Paridade"] } } : {}),
  } as unknown as ImobResolveTurnResponse }), { current: 0 }, true);
  let owner: Record<string, unknown> = {};
  let property: Record<string, unknown> = {};
  let rental: Record<string, unknown> = {};
  const requests: Array<{ path: string; method: string; body: Record<string, unknown> }> = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    requests.push({ path, method, body });
    let data: unknown;
    if (path === "/imob/owners" && method === "GET") data = { items: [] };
    else if (path === "/imob/owners" && method === "POST") data = owner = { ...body, id: "owner-parity" };
    else if (path === "/imob/properties" && method === "GET") data = { items: [] };
    else if (path === "/imob/properties" && method === "POST") data = property = { ...body, id: "property-parity", owner };
    else if (path === "/imob/rentals" && method === "POST") {
      rental = body;
      data = { propertyId: body.propertyId, caseId: "lease-parity", propertyLabel: "Kit Paridade", tenantName: body.tenantName, pendingItems: [], tenantDocumentMasked: null };
    } else if (path === "/imob/contracts/rental/prefill" && method === "GET") {
      assert.equal(url.searchParams.get("propertyId"), property.id);
      data = {
        propertyId: property.id, leaseCaseId: "lease-parity", landlordName: owner.name, landlordDocument: owner.document,
        tenantName: rental.tenantName, tenantDocument: rental.tenantDocument, propertyAddress: property.address,
        purpose: "residencial", registryNumber: null, startDate: rental.startDate, durationMonths: 12,
        rentCents: rental.rentCents, dueDay: rental.dueDay, adjustmentIndex: null, adjustmentMonth: null,
        guaranteeType: null, guaranteeAmountCents: null, guarantorName: null, iptu: null, condominio: null,
        condominioAmountCents: null, forumCity: property.city, gaps: [],
      };
    } else throw new Error(`requisição indevida: ${method} ${path}`);
    return new Response(JSON.stringify({ ok: true, data }), { status: method === "POST" ? 201 : 200 });
  });
  const fill = (message: StructuredMessage, values: Record<string, string>) => harness.raw.setFormValuesByMessageId(
    (previous: Record<string, Record<string, string>>) => ({ ...previous, [message.id]: { ...previous[message.id], ...values } }),
  );
  const nextForm = () => harness.messages().at(-1)!;
  const follow = async (id: string) => {
    const reply = nextForm().quickReplies?.find((item) => item.id === id);
    assert.ok(reply?.onSelect, id);
    reply.onSelect();
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  await harness.forwardToImob("cadastrar proprietário");
  const ownerForm = nextForm();
  assert.equal(ownerForm.form?.submitTarget, "imob.owners.create");
  fill(ownerForm, { ownerName: "Dona Paridade" });
  await harness.structuredForms.handleStructuredFormAction(ownerForm, "submit");
  assert.match(nextForm().text, /Proprietário cadastrado: Dona Paridade/);
  assert.equal(harness.messages().find((message) => message.id === ownerForm.id)?.form, undefined);

  await follow("next-property");
  const propertyForm = nextForm();
  assert.equal(propertyForm.form?.submitTarget, "imob.properties.create");
  assert.equal(harness.getValues()[propertyForm.id].ownerId, owner.id);
  fill(propertyForm, { propertyType: "kitnet", goal: "locacao", unitLabel: "Kit Paridade", city: "Cidade Paridade", address: "Rua Paridade, 10" });
  await harness.structuredForms.handleStructuredFormAction(propertyForm, "submit");
  assert.match(nextForm().text, /Imóvel cadastrado: Kit Paridade/);
  assert.equal(property.ownerId, owner.id);

  // Destinação "locação": três próximos passos do contrato, nenhum abre contrato direto.
  assert.deepEqual(nextForm().quickReplies?.map((reply) => reply.id).filter((id) => id.startsWith("next-lease")), [
    "next-lease_register_current", "next-lease_register_historical", "next-lease_start_new",
  ]);
  assert.match(nextForm().text, /Você definiu Kit Paridade para locação/);
  await follow("next-lease_start_new");
  const leaseForm = nextForm();
  assert.equal(leaseForm.form?.submitTarget, "imob.rentals.create", "depois do imóvel, deve abrir locação, não repetir captação");
  assert.equal(harness.calls.at(-1)?.threadState?.operational, null);
  assert.equal(harness.getValues()[leaseForm.id].propertyId, property.id);
  fill(leaseForm, { tenantName: "Inquilino Paridade", startDate: "01/04/2025", endDate: "31/03/2026", rent: "900,00", dueDay: "10" });
  await harness.structuredForms.handleStructuredFormAction(leaseForm, "submit");
  await new Promise<void>((resolve) => setImmediate(resolve));
  // O contrato só é oferecido depois que a locação foi criada com sucesso (fluxo existente).
  assert.equal(nextForm().form, undefined);
  assert.ok(nextForm().quickReplies?.some((reply) => reply.id === "next-contract"));
  await follow("next-contract");
  const contract = nextForm();
  assert.equal(contract.form?.submitTarget, "imob.contracts.rental");
  assert.equal(contract.thread?.id, leaseForm.thread?.id);
  assert.equal(harness.getConversationState()?.operational, null);
  assert.equal(harness.messages().find((message) => message.id === leaseForm.id)?.form, undefined);
  assert.deepEqual(Object.fromEntries(["propertyId", "landlordName", "tenantName", "propertyAddress", "startDate", "rentValue", "dueDay"].map((key) => [key, harness.getValues()[contract.id][key]])), {
    propertyId: "property-parity", landlordName: "Dona Paridade", tenantName: "Inquilino Paridade", propertyAddress: "Rua Paridade, 10", startDate: "01/04/2025", rentValue: "900,00", dueDay: "10",
  });
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: contract, frontDoor: harness, isLast: true }));
  assert.match(html, /Gerar minuta/);
  assert.match(html, /value="Dona Paridade"/);
  assert.match(html, /value="Inquilino Paridade"/);
  assert.equal(harness.calls.filter((call) => !call.intake).length, 3, "contrato aberto pelo handler compartilhado sem novo turno operacional");
  assert.equal(harness.calls.filter((call) => call.intake === "property_units").length, 1, "identificação livre reutiliza o intake consultivo");
  assert.deepEqual(requests.filter((request) => request.method === "POST").map((request) => request.path), ["/imob/owners", "/imob/properties", "/imob/rentals"]);
  assert.equal(requests.filter((request) => request.path === "/imob/contracts/rental/prefill").length, 1);
  assert.equal(requests.filter((request) => request.path === "/runs").length, 0);
});

test("falha ao salvar cadastro mantém coleta, form e valores no Front Door", async (t) => {
  const harness = frontDoorHarness(async (request) => ({ ok: true, data: resolveImobTurn({ ...request, threadState: request.threadState as never, access }) as unknown as ImobResolveTurnResponse }));
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({ error: { code: "UNAVAILABLE" } }), { status: 503 }));
  await harness.forwardToImob("cadastrar proprietário");
  const message = harness.messages()[0];
  harness.fill(message, { ownerName: "Dona Paridade" });
  await harness.structuredForms.handleStructuredFormAction(message, "submit");
  assert.deepEqual(harness.getConversationState(), message.conversationState);
  assert.ok(harness.messages()[0].form);
  assert.equal(harness.getValues()[message.id].ownerName, "Dona Paridade");
  assert.match(harness.getErrors()[message.id]._form, /Não foi possível salvar/);
});

test("encerrar cadastro antigo não limpa estado de outra thread no Front Door", async () => {
  const harness = frontDoorHarness(async (request) => ({ ok: true, data: resolveImobTurn({ ...request, threadState: request.threadState as never, access }) as unknown as ImobResolveTurnResponse }));
  await harness.forwardToImob("cadastrar proprietário");
  const old = harness.messages()[0];
  const other: StructuredMessage = { ...old, id: "other-thread-context", thread: { id: "other-thread", label: "Outra conversa" }, conversationState: proposalTurn().conversationState };
  harness.setMessages([old, other]);
  await harness.structuredForms.handleStructuredFormAction(old, "cancel");
  assert.equal(harness.messages()[0].form, undefined);
  assert.deepEqual(harness.getConversationState(), other.conversationState);
});

test("regressão: Gerar proposta → sim oferece o segundo turno ao IMOB antes de help/preview/self-service", async () => {
  const harness = frontDoorHarness(async (request) => ({ ok: true, data: {
    ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }), caseContext,
  } as unknown as ImobResolveTurnResponse }));
  await harness.forwardToImob("Gerar proposta");
  const initial = harness.messages().at(-1)!;
  assert.equal(initial.conversationState?.operational?.status, "collecting");
  const decision = await resolveLauncherTurnDecision({
    input: "sim", trimmedInput: "sim", routeIntent: detectLauncherRouteIntent("sim", false),
    proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null,
    catalogAgents: [], intentUnknown: true, confidence: 0,
    accessContext: { ...access, activeDomain: "imob" },
    imobOperationalContinuation: {
      threadState: initial.conversationState, available: true,
      consume: harness.consumeOperationalTurn,
    },
  });
  assert.equal(decision?.turnConsumed, true);
  assert.equal(harness.calls.length, 2);
  assert.equal(harness.calls[1].message, "continuar proposta", "coleta não usa o canal de confirmação de action");
  assert.equal(harness.messages().at(-1)?.conversationState?.operational?.flow, "proposal.create");
  assert.equal(harness.messages().at(-1)?.conversationState?.operational?.status, "collecting");
  assert.doesNotMatch(decision?.content ?? "", /Preview|self-service|rodar agora/i);
  const messages = harness.messages();
  const next = messages.at(-1)!;
  assert.equal(messages.length, 2, "um assistant por resolve-turn");
  assert.equal(messages[0].text, initial.text, "coleta inicial permanece no histórico");
  assert.match(initial.text, /Ainda preciso de:/);
  assert.equal(messages.filter((message) => message.text === initial.text).length, 1);
  assert.equal(next.text, "", "na continuação, o formulário apresenta a coleta sem repetir sua lista em texto");
  assert.equal(messages.filter((message) => message.form).length, 1);
  assert.deepEqual(next.form, initial.form, "campos, tipos, valores e ações preservados");
  assert.deepEqual(next.conversationState?.operational?.proposalDraft, initial.conversationState?.operational?.proposalDraft);
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: next, frontDoor: harness, isLast: true }));
  assert.equal(html.split(next.form!.label!).length - 1, 1);
  assert.ok(html.includes(next.form!.description!));
  assert.doesNotMatch(html, /Ainda preciso de:|Preview|self-service/);
  for (const field of next.form!.fields) assert.ok(html.includes(field.label));
  assert.match(html, /Cancelar/);
  assert.match(html, /Continuar proposta/);
});

test("presentation sem texto continua renderizando o formulário com rótulo e descrição", async () => {
  const turn = proposalTurn();
  turn.presentation.text = "";
  const harness = frontDoorHarness(async () => ({ ok: true, data: turn }));
  assert.equal(await harness.forwardToImob("Gerar proposta"), true);
  assert.equal(harness.messages().length, 1);
  const message = harness.messages()[0];
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message, frontDoor: harness, isLast: true }));
  assert.ok(html.includes(turn.presentation.form!.label!));
  assert.ok(html.includes(turn.presentation.form!.description!));
  assert.match(html, /Continuar proposta/);
});

test("composição de coleta não suprime bloqueio, resposta sem form ou form sem introdução", async () => {
  for (const outcome of ["blocked", "no-form", "no-introduction"]) {
    const next = proposalTurn();
    next.presentation.text = "Resposta informativa do servidor.";
    if (outcome === "blocked") next.mode = "blocked";
    if (outcome === "no-form") next.presentation.form = undefined;
    if (outcome === "no-introduction") {
      next.presentation.form!.label = "";
      next.presentation.form!.description = "";
    }
    let count = 0;
    const harness = frontDoorHarness(async () => ({ ok: true, data: ++count === 1 ? proposalTurn() : next }));
    await harness.forwardToImob("Gerar proposta");
    await sendFrontDoorTurn(harness, "sim");
    assert.equal(harness.messages().at(-1)!.text, next.presentation.text, outcome);
    assert.equal(harness.messages().length, 2);
  }
});

test("nova coleta depois de proposta pronta preserva presentation.text junto do formulário", async () => {
  const ready = proposalTurn();
  ready.conversationState.operational!.status = "ready_for_review";
  ready.presentation.form = undefined;
  let count = 0;
  const harness = frontDoorHarness(async () => ({ ok: true, data: ++count === 1 ? ready : proposalTurn() }));
  await harness.forwardToImob("Gerar proposta");
  await harness.forwardToImob("Gerar proposta");
  assert.equal(harness.messages().length, 2);
  assert.equal(harness.messages().at(-1)!.text, proposalTurn().presentation.text);
  assert.deepEqual(harness.messages().at(-1)!.form, proposalTurn().presentation.form);
});

function sendFrontDoorTurn(harness: ReturnType<typeof frontDoorHarness>, input: string, options: {
  activeDomain?: "core" | "imob"; available?: boolean; selectedAgent?: string; withCaptureContext?: boolean;
} = {}) {
  return resolveLauncherTurnDecision({
    input, trimmedInput: input, routeIntent: detectLauncherRouteIntent(input, false),
    proposalMode: false, isUnifiedEiah: !options.selectedAgent, eiahMode: "help",
    agentProfile: options.selectedAgent ? { id: options.selectedAgent, name: options.selectedAgent } as never : null,
    catalogAgents: [], intentUnknown: true, confidence: 0,
    accessContext: { ...access, activeDomain: options.activeDomain ?? "imob" },
    imobOperationalContinuation: { threadState: harness.getConversationState(), available: options.available ?? true,
      ...(options.withCaptureContext ? { propertyCaptureContext: harness.getPropertyCaptureContext() } : {}), consume: harness.consumeOperationalTurn },
  });
}

test("coleta textual no Front Door preserva draft, campos curtos, caso e thread até revisão, sem executar run", async () => {
  const harness = frontDoorHarness(async (request) => ({ ok: true, data: {
    ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }), caseContext,
  } as unknown as ImobResolveTurnResponse }));
  await harness.forwardToImob("Gerar proposta");
  for (const [input, expected] of [
    ["sim", {}], ["Carlos", { buyerName: "Carlos" }],
    ["47999999999", { buyerName: "Carlos", buyerPhone: "47999999999" }],
    ["4455", { propertyId: "4455", buyerName: "Carlos", buyerPhone: "47999999999" }],
    ["100000", { propertyId: "4455", offerAmount: 100000, buyerName: "Carlos", buyerPhone: "47999999999" }],
  ] as const) {
    const previous = harness.getConversationState();
    const decision = await sendFrontDoorTurn(harness, input);
    assert.equal(decision?.turnConsumed, true, input);
    assert.equal(decision?.shouldCreateRun, false, input);
    assert.equal(decision?.verticalHandoffRequest, undefined);
    assert.equal(harness.calls.at(-1)?.message, input === "sim" ? "continuar proposta" : input);
    assert.deepEqual(harness.calls.at(-1)?.threadState, previous);
    assert.equal(harness.calls.at(-1)?.threadId, caseContext.threadId);
    assert.equal(harness.calls.at(-1)?.caseId, caseContext.caseId);
    const next = harness.messages().at(-1)!;
    assert.equal(next.conversationState?.operational?.flow, "proposal.create");
    assert.equal(next.thread?.id, caseContext.threadId);
    assert.deepEqual(next.caseContext, caseContext);
    for (const [key, value] of Object.entries(expected)) assert.equal(
      next.conversationState?.operational?.proposalDraft?.[key as keyof typeof expected], value, `${input}/${key}`);
    assert.doesNotMatch(next.text, /Preview|self-service|rodar agora/i);
  }
  assert.equal(harness.getConversationState()?.operational?.status, "ready_for_review");
  assert.deepEqual(harness.getConversationState()?.operational?.pendingFields, []);
  assert.equal(harness.calls.length, 6);
  assert.ok(harness.messages().every((message) => !message.form), "respostas aceitas fecham formulários anteriores, inclusive ao concluir coleta");
  assert.equal(harness.echoed.length, 0, "o launcher faz o único echo dos turnos de texto");
  await sendFrontDoorTurn(harness, "sim");
  assert.equal(harness.calls.length, 6, "coleta concluída não aprisiona os turnos seguintes");
});

test("Front Door → engine CRM real: sim continua coleta sem passar pelo gate de confirmação de action", async () => {
  const harness = frontDoorHarness(async (request) => {
    const result = await resolveImobCrmTurnEngine({
      prisma: {} as never, authContext: { tenantId: access.tenantId, workspaceId: access.workspaceId, userId: "user-test" },
      body: request, entitlements: access.entitlements, workspaceResponsibleLabel: "Corretor",
      helpers: {
        asString: (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null,
        hydrateThreadStateWithPersistedLead: async ({ threadState }: { threadState: unknown }) => threadState,
        resolveImobOperationalUpdate: async () => null,
        resolveImobOperationalConsult: async () => null,
        applyCanonicalJourneyToResolvedData: (data: unknown) => data,
        applyExistingRegistrationResolution: async ({ resolved }: { resolved: unknown }) => resolved,
        injectResolvedPendingSuggestion: (resolved: unknown) => resolved,
        upsertImobCaseFromResolvedTurn: async () => caseContext,
        normalizeImobRouteText: (value: string) => value.toLowerCase(),
        formatImobCaseFlowLabel: (flow: string) => flow,
      } as never,
    });
    return { ok: true, data: result as unknown as ImobResolveTurnResponse };
  });
  await harness.forwardToImob("Gerar proposta");
  const draft = harness.getConversationState()?.operational?.proposalDraft;
  const decision = await sendFrontDoorTurn(harness, "sim");
  assert.equal(decision?.turnConsumed, true);
  assert.equal(harness.calls[1].message, "continuar proposta");
  assert.equal(harness.calls[1].threadId, caseContext.threadId);
  assert.equal(harness.calls[1].caseId, caseContext.caseId);
  assert.equal(harness.getConversationState()?.operational?.status, "collecting");
  assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, draft);
  assert.ok(harness.messages().at(-1)?.form);
  assert.equal(harness.messages().length, 2);
  assert.equal(harness.messages().filter((message) => message.form).length, 1);
  assert.equal(harness.messages().at(-1)?.text, "", "engine CRM real: form e descrição são a resposta de coleta na continuação");
  assert.doesNotMatch(harness.messages().at(-1)?.text ?? "", /ação pendente|Preview|self-service/i);
  for (const input of ["Carlos", "47999999999", "4455", "100000"]) {
    assert.equal((await sendFrontDoorTurn(harness, input))?.turnConsumed, true);
    assert.equal(harness.calls.at(-1)?.threadId, caseContext.threadId);
    assert.equal(harness.calls.at(-1)?.caseId, caseContext.caseId);
  }
  assert.equal(harness.getConversationState()?.operational?.status, "ready_for_review");
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.buyerName, "Carlos");
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.buyerPhone, "47999999999");
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.propertyId, "4455");
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.offerAmount, 100000);
});

for (const input of ["como criar um run?", "quero falar sobre billing", "voltar para core"]) {
  test(`assunto explícito libera coleta: ${input}`, async () => {
    const harness = frontDoorHarness();
    await harness.forwardToImob("Gerar proposta");
    const previous = harness.messages()[0];
    const decision = await sendFrontDoorTurn(harness, input);
    assert.notEqual(decision?.turnConsumed, true);
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.getConversationState()?.operational, null);
    assert.equal(harness.messages()[0].form, undefined);
    assert.equal(harness.messages()[0].conversationState, previous.conversationState, "histórico preservado");
    await sendFrontDoorTurn(harness, "sim");
    assert.equal(harness.calls.length, 1, "a coleta antiga não volta depois do novo assunto");
  });
}

for (const input of ["cancelar proposta", "cancelar", "não quero continuar"]) {
  test(`cancelamento textual reutiliza fechamento local sem chamar a API: ${input}`, async () => {
    const harness = frontDoorHarness();
    await harness.forwardToImob("Gerar proposta");
    const initial = harness.messages()[0];
    harness.fill(initial);
    const decision = await sendFrontDoorTurn(harness, input);
    assert.equal(decision?.turnConsumed, true);
    assert.equal(decision?.shouldCreateRun, false);
    assert.equal(harness.calls.length, 1);
    assert.equal(harness.getConversationState()?.operational, null);
    assert.equal(harness.messages()[0].form, undefined);
    assert.match(harness.messages().at(-1)!.text, /Nada foi gravado/);
    await harness.structuredForms.handleStructuredFormAction(initial, "submit");
    await sendFrontDoorTurn(harness, "sim");
    assert.equal(harness.calls.length, 1, "nem callback antigo nem texto posterior submete");
  });
}

test("domínio core ou disponibilidade não confirmada não consome continuidade histórica", async () => {
  for (const options of [{ activeDomain: "core" as const }, { available: false }]) {
    const harness = frontDoorHarness();
    await harness.forwardToImob("Gerar proposta");
    const decision = await sendFrontDoorTurn(harness, "sim", options);
    assert.notEqual(decision?.turnConsumed, true);
    assert.equal(harness.calls.length, 1);
  }
  const harness = frontDoorHarness();
  await harness.forwardToImob("Gerar proposta");
  for (const input of ["cancelar proposta", "como criar um run?"]) {
    const decision = await sendFrontDoorTurn(harness, input, { activeDomain: "core" });
    assert.notEqual(decision?.turnConsumed, true);
    assert.equal(harness.getConversationState()?.operational?.status, "collecting", "estado histórico não participa do turno core");
  }
});

test("seleção de especialista não altera continuidade da vertical ativa", async () => {
  const harness = frontDoorHarness();
  await harness.forwardToImob("Gerar proposta");
  const decision = await sendFrontDoorTurn(harness, "Carlos", { selectedAgent: "J_360" });
  assert.equal(decision?.turnConsumed, true);
  assert.equal(harness.calls.at(-1)?.message, "Carlos");
});

test("continuidade textual funciona quando backend não entrega form; erro mantém coleta sem fallback genérico", async () => {
  let count = 0;
  const harness = frontDoorHarness(async () => {
    if (++count > 1) throw new Error("falha controlada");
    const turn = proposalTurn();
    delete turn.presentation.form;
    return { ok: true, data: turn };
  });
  await harness.forwardToImob("Gerar proposta");
  const previous = harness.getConversationState();
  assert.equal(harness.messages()[0].form, undefined);
  const decision = await sendFrontDoorTurn(harness, "sim");
  assert.equal(decision?.turnConsumed, true);
  assert.deepEqual(harness.getConversationState(), previous);
  assert.equal(harness.calls.length, 2);
  assert.doesNotMatch(decision?.content ?? "", /Preview|self-service|rodar agora/i);
});

test("resposta tardia após cancelamento não reabre coleta e envio duplicado não repete query", async () => {
  let complete!: (response: Awaited<ReturnType<typeof apiResolveImobTurn>>) => void;
  let count = 0;
  const harness = frontDoorHarness(async () => ++count === 1 ? { ok: true, data: proposalTurn() }
    : new Promise((resolve) => { complete = resolve; }));
  await harness.forwardToImob("Gerar proposta");
  const pending = sendFrontDoorTurn(harness, "sim");
  await sendFrontDoorTurn(harness, "sim");
  assert.equal(harness.calls.length, 2);
  await sendFrontDoorTurn(harness, "cancelar proposta");
  complete({ ok: true, data: proposalTurn() });
  await pending;
  assert.equal(harness.getConversationState()?.operational, null);
  assert.equal(harness.messages().at(-1)?.form, undefined);
});

test("Negócios → Gerar proposta usa o dispatcher existente e abre proposal.create no Front Door vazio", async () => {
  const harness = frontDoorHarness();
  const item = IMOB_ACTION_MENUS.find((menu) => menu.id === "deals")!.items.find((entry) => entry.id === "deal-proposal")!;
  harness.structuredForms.handleActionMenuSelect(item);
  // O menu é fire-and-forget; deixa sua resposta imediata terminar antes das assertions.
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].message, "Quero gerar uma proposta comercial para um cliente.");
  assert.equal(harness.messages()[0].form?.entity, "proposta");
  assert.equal(harness.messages()[0].form?.submitTarget, undefined);
  assert.equal(harness.messages()[0].conversationState?.operational?.flow, "proposal.create");
  assert.deepEqual(harness.echoed, ["Gerar proposta"]);
});

test("Front Door preserva e renderiza proposal.create sem submitTarget, texto e contexto do servidor", async () => {
  const harness = frontDoorHarness();
  await harness.forwardToImob("gerar proposta", { displayText: "Gerar proposta" });
  assert.equal(harness.calls[0].threadId, FRONT_DOOR_IMOB_THREAD.id);
  const message = harness.messages()[0];
  assert.deepEqual(message.form, proposalTurn().presentation.form);
  assert.equal(message.form?.submitTarget, undefined);
  assert.equal(message.text, proposalTurn().presentation.text);
  assert.deepEqual(message.conversationState, proposalTurn().conversationState);
  assert.deepEqual(message.caseContext, caseContext);
  assert.equal(message.thread?.id, caseContext.threadId);
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message, frontDoor: harness, isLast: true }));
  assert.match(html, /Imóvel da proposta/);
  assert.match(html, /name="offerAmount"|Valor ofertado|Valor da proposta/);
  assert.match(html, /Continuar proposta/);
  assert.doesNotMatch(html, /Para este pedido, use a barra/);
});

test("Front Door mantém o dispatcher de form com submitTarget", async () => {
  const turn = proposalTurn();
  turn.presentation.form = { entity: "proprietario", action: "create", label: "Cadastro", submitTarget: "imob.owners.create", fields: [] };
  const harness = frontDoorHarness(async () => ({ ok: true, data: turn }));
  await harness.forwardToImob("cadastrar proprietário");
  const message = harness.messages()[0];
  assert.deepEqual(message.form, turn.presentation.form);
  assert.equal(await harness.structuredForms.handleStructuredFormAction(message, "cancel"), true);
  assert.equal(harness.messages()[0].form, undefined);
  assert.match(harness.messages().at(-1)!.text, /Nada foi gravado/);
  assert.equal(harness.calls.length, 1);
});

test("form desconhecido sem submitTarget mantém apresentação informativa sem inventar submissão", async () => {
  const turn = proposalTurn();
  turn.presentation.form = { entity: "desconhecido", action: "create", label: "Sem suporte", fields: [] };
  const harness = frontDoorHarness(async () => ({ ok: true, data: turn }));
  assert.equal(await harness.forwardToImob("pedido desconhecido"), false);
  const message = harness.messages()[0];
  assert.equal(message.form, undefined);
  assert.ok(message.text.startsWith(turn.presentation.text));
  assert.match(message.text, /Nenhum envio foi efetuado/);
  assert.equal(await harness.structuredForms.handleStructuredFormAction(message, "submit"), false);
  assert.equal(harness.calls.length, 1);
});

for (const [propertyId, amount, expected] of [["4455", "100000", 100000], ["98765", "450000", 450000], ["imovel-AB12", "R$ 100.000,75", 100000.75], ["4455", "100000.50", 100000.5]] as const) {
  test(`Front Door → builder compartilhado → resolver mantém ${propertyId}/${amount} e continuidade`, async () => {
    const harness = frontDoorHarness(async (request) => ({ ok: true, data: {
      ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }), caseContext,
    } as unknown as ImobResolveTurnResponse }));
    await harness.forwardToImob("Quero gerar uma proposta comercial para um cliente.");
    const message = harness.messages()[0];
    harness.fill(message, { propertyId, offerAmount: amount });
    await harness.structuredForms.handleStructuredFormAction(message, "submit");
    assert.equal(harness.calls.length, 2);
    const request = harness.calls[1];
    assert.equal(request.threadId, caseContext.threadId);
    assert.equal(request.caseId, caseContext.caseId);
    assert.equal(request.threadState?.operational?.proposalDraft?.propertyId, propertyId);
    assert.equal(request.threadState?.operational?.proposalDraft?.offerAmount, expected);
    assert.doesNotMatch(request.message, /\d/);
    const next = harness.messages().at(-1)!;
    assert.equal(next.conversationState?.operational?.proposalDraft?.propertyId, propertyId);
    assert.equal(next.conversationState?.operational?.proposalDraft?.offerAmount, expected);
    assert.equal(next.conversationState?.operational?.status, "ready_for_review");
    assert.equal(harness.messages()[0].form, undefined);
    assert.equal(next.thread?.id, caseContext.threadId);
    assert.equal(next.caseContext?.caseId, caseContext.caseId);
    assert.deepEqual(harness.echoed, []);
    await harness.forwardToImob("consultar proposta");
    assert.deepEqual(harness.calls[2].threadState, next.conversationState);
    assert.equal(harness.calls[2].threadId, caseContext.threadId);
    assert.equal(harness.calls[2].caseId, caseContext.caseId);
  });
}

test("cancelamento fecha e limpa erros sem chamar resolver, preservando valores e contexto", async () => {
  const harness = frontDoorHarness();
  await harness.forwardToImob("gerar proposta");
  const message = harness.messages()[0];
  harness.fill(message);
  harness.raw.setFormErrorsByMessageId({ [message.id]: { offerAmount: "erro anterior" } });
  await harness.structuredForms.handleStructuredFormAction(message, "cancel");
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.messages()[0].form, undefined);
  assert.deepEqual(harness.getErrors()[message.id], {});
  assert.equal(harness.getValues()[message.id].propertyId, "4455");
  assert.deepEqual(harness.messages()[0].conversationState, message.conversationState);
  assert.deepEqual(harness.messages()[0].caseContext, message.caseContext);
  assert.equal(harness.getConversationState()?.operational, null, "fechar formulário também encerra continuidade futura");
  assert.match(harness.messages().at(-1)!.text, /Nada foi gravado/);
  await harness.structuredForms.handleStructuredFormAction(message, "submit");
  assert.equal(harness.calls.length, 1, "callback antigo de formulário fechado não submete");
});

for (const values of [{ propertyId: "" }, { offerAmount: "" }, { offerAmount: "inválido" }, { offerAmount: "-100" }] as Record<string, string>[]) {
  test(`campos ausentes/inválidos no Front Door bloqueiam envio: ${JSON.stringify(values)}`, async () => {
    const harness = frontDoorHarness();
    await harness.forwardToImob("gerar proposta");
    const message = harness.messages()[0];
    harness.fill(message, values);
    await harness.structuredForms.handleStructuredFormAction(message, "submit");
    assert.equal(harness.calls.length, 1);
    assert.ok(Object.keys(harness.getErrors()[message.id]).length);
    assert.ok(harness.messages()[0].form);
  });
}

test("sem conversationState, proposal.create não submete", async () => {
  const turn = proposalTurn();
  delete (turn as Partial<ImobResolveTurnResponse>).conversationState;
  const harness = frontDoorHarness(async () => ({ ok: true, data: turn }));
  await harness.forwardToImob("gerar proposta");
  const message = harness.messages()[0];
  harness.fill(message);
  await harness.structuredForms.handleStructuredFormAction(message, "submit");
  assert.equal(harness.calls.length, 1);
  assert.match(harness.getErrors()[message.id]._form, /contexto/);
});

test("thread sintética continua consistente quando resposta não contém caseContext", async () => {
  const turn = proposalTurn();
  turn.caseContext = null;
  const harness = frontDoorHarness(async () => ({ ok: true, data: turn }));
  await harness.forwardToImob("gerar proposta");
  const message = harness.messages()[0];
  harness.fill(message);
  await harness.structuredForms.handleStructuredFormAction(message, "submit");
  assert.equal(harness.calls[1].threadId, FRONT_DOOR_IMOB_THREAD.id);
  assert.equal(harness.calls[1].caseId, null);
});

test("erro HTTP ou bloqueio do engine não fecha formulário nem perde campos; duplo submit envia uma vez", async () => {
  for (const outcome of ["http", "blocked", "allow"]) {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    let count = 0;
    const harness = frontDoorHarness(async () => {
      if (++count === 1) return { ok: true, data: proposalTurn() };
      await gate;
      if (outcome === "http") throw new Error("HTTP 403");
      return { ok: true, data: { ...proposalTurn(), mode: outcome === "blocked" ? "blocked" : "execute" } };
    });
    await harness.forwardToImob("gerar proposta");
    const message = harness.messages()[0];
    harness.fill(message);
    const pending = harness.structuredForms.handleStructuredFormAction(message, "submit");
    await harness.structuredForms.handleStructuredFormAction(message, "submit");
    assert.equal(harness.calls.length, 2);
    finish();
    await pending;
    assert.equal(Boolean(harness.messages()[0].form), outcome !== "allow");
    assert.equal(harness.getValues()[message.id].offerAmount, "100000");
    assert.equal(harness.raw.formSubmittingRef.current.size, 0);
  }
});


// Callbacks canônicos do launcher: inclui reset, chave e hidratação reais, sem rede/SSE.
const launcherAst = ts.createSourceFile("ChatAgentLauncher.tsx", readFileSync(new URL("../../../components/agents/ChatAgentLauncher.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function launcherCallback(name: "threadKey" | "handleNewConversation" | "hydrate" | "persist") {
  let callback: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(launcherAst) === name) {
      callback = name === "threadKey" ? (node.initializer as ts.CallExpression).arguments[0] : node.initializer;
    }
    if (name === "hydrate" && ts.isCallExpression(node) && node.expression.getText(launcherAst) === "useEffect"
        && node.arguments[0]?.getText(launcherAst).includes("window.sessionStorage.getItem(threadKey)")) callback = node.arguments[0];
    if (name === "persist" && ts.isCallExpression(node) && node.expression.getText(launcherAst) === "useEffect"
        && node.arguments[0]?.getText(launcherAst).includes("window.sessionStorage.setItem(threadKey")) callback = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(launcherAst);
  assert.ok(callback, name);
  return new Function("environment", `with (environment) { ${ts.transpileModule(`return (${callback.getText(launcherAst)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText} }`);
}
function launcherEnvironment(harness: ReturnType<typeof frontDoorHarness>, storage = new Map<string, string>()) {
  const env: Record<string, unknown> = {
    session: { ...access, activeDomain: "imob" }, effectiveWorkspaceId: access.workspaceId,
    activeAgentId: "EIAH", historyScope: "conversation", FALLBACK_AGENT: { id: "EIAH" }, launcherContext: undefined,
    skipHistoryPersistRef: { current: false }, runId: null, messages: [],
    conversationGenerationRef: harness.conversationGenerationRef, setMessages: harness.setMessages, imobPersistence: { startNew: () => undefined },
    threadKey: "", baseLedger: () => [],
    // Acompanhamento de run (ciclo de vida): sem run em andamento, nada a cancelar, avisar ou retomar nestes cenários de IMOB.
    runTrackingRef: { current: null }, abandonTracking: async () => null, pushMessage: () => undefined, describeAbandonResult: () => null, trackedRun: null,
    pendingWork: { tracker: { scope: () => "scope-forms-test" } }, getSession: () => ({ token: null }), credentialOf: () => ({ token: null, tenantId: null, workspaceId: null, userId: null }), sameCredential: () => true,
    readPersistedTracking: () => null, resumeTrackingRef: { current: () => undefined },
    window: { sessionStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } },
  };
  for (const key of ["stopStreaming", "setRunId", "onRunIdChange", "setLedger", "onLedgerChange", "setEvidenceEvent", "setCopyToast", "setLastRouteIntent", "clearAttachmentComposer", "setAttachmentDocumentType", "setAttachmentAnalysisMode"]) env[key] = () => undefined;
  for (const key of ["seenEventsRef", "lastEventIdRef", "runSummaryLoadedRef", "runPromptRef", "runIntentRef", "runPresentationRef", "runGuardrailRef"]) env[key] = { current: null };
  return env;
}

for (const requestNumber of [1, 2, 3]) {
  test(`Nova conversa descarta resposta IMOB pendente da solicitação ${requestNumber}, sem reabrir form`, async () => {
    let complete!: (response: Awaited<ReturnType<typeof apiResolveImobTurn>>) => void;
    let count = 0;
    const harness = frontDoorHarness(async () => ++count < requestNumber ? { ok: true, data: proposalTurn() }
      : new Promise((resolve) => { complete = resolve; }));
    for (let i = 1; i < requestNumber; i++) await harness.forwardToImob("Gerar proposta");
    const pending = harness.forwardToImob("Gerar proposta");
    launcherCallback("handleNewConversation")(launcherEnvironment(harness))();
    complete({ ok: true, data: proposalTurn() });
    assert.equal(await pending, false);
    assert.deepEqual(harness.messages(), []);
    assert.equal(harness.getConversationState(), null);
    const current = harness.forwardToImob("Gerar proposta");
    complete({ ok: true, data: proposalTurn() });
    assert.equal(await current, true, "resposta da conversa atual continua entrando");
    assert.equal(harness.messages().length, 1);
    assert.ok(harness.messages()[0].form);
  });
}

test("erro IMOB tardio após Nova conversa também não escreve na conversa nova", async () => {
  let fail!: (error: Error) => void;
  const harness = frontDoorHarness(() => new Promise((_, reject) => { fail = reject; }));
  const pending = harness.forwardToImob("Gerar proposta");
  launcherCallback("handleNewConversation")(launcherEnvironment(harness))();
  fail(new Error("synthetic late error"));
  assert.equal(await pending, false);
  assert.deepEqual(harness.messages(), []);
});

test("troca real de agente e hidratação mantêm draft na conversa Front Door, sem compartilhar outro workspace", async () => {
  const harness = frontDoorHarness(async (request) => ({ ok: true, data: {
    ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }), caseContext,
  } as unknown as ImobResolveTurnResponse }));
  await harness.forwardToImob("Gerar proposta");
  await sendFrontDoorTurn(harness, "Carlos");
  const draft = harness.getConversationState()?.operational?.proposalDraft;
  const storage = new Map<string, string>();
  const env = launcherEnvironment(harness, storage);
  const key = launcherCallback("threadKey")(env)();
  env.threadKey = key;
  env.messages = harness.messages();
  launcherCallback("persist")(env)();
  // Mesmo callback do AgentSelect no Front Door: onChange={setAgentId}.
  const page = ts.createSourceFile("index.tsx", readFileSync(new URL("../../../pages/app/agents/index.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let onChange: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText(page) === "onChange" && ts.isJsxExpression(node.initializer!)
        && node.initializer.expression?.getText(page) === "setAgentId") onChange = node.initializer.expression;
    ts.forEachChild(node, visit);
  }
  visit(page); assert.ok(onChange);
  const select = new Function("setAgentId", `return (${onChange.getText(page)});`)((id: string) => { env.activeAgentId = id; });
  for (const agent of ["J_360", "EIAH"]) {
    select(agent);
    env.threadKey = launcherCallback("threadKey")(env)();
    assert.equal(env.threadKey, key, "agente sem histórico próprio mantém identidade da conversa");
    launcherCallback("hydrate")(env)();
    assert.equal(harness.getConversationState()?.operational?.status, "collecting");
    assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, draft);
    assert.equal((env.session as typeof access & { activeDomain: string }).activeDomain, "imob");
  }
  await sendFrontDoorTurn(harness, "47999999999", { selectedAgent: "J_360" });
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.buyerName, "Carlos");
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.buyerPhone, "47999999999");
  env.messages = harness.messages(); // renderização anterior, antes de aplicar setMessages da hidratação.
  env.effectiveWorkspaceId = "workspace-other";
  env.threadKey = launcherCallback("threadKey")(env)();
  launcherCallback("hydrate")(env)();
  assert.deepEqual(harness.messages(), []);
  assert.equal(harness.getConversationState(), null, "proposta não migra de workspace");
  launcherCallback("persist")(env)();
  assert.equal(storage.has(env.threadKey as string), false, "persistência não grava mensagens antigas na chave nova");
  env.historyScope = "agent";
  env.activeAgentId = "EIAH";
  const agentKey = launcherCallback("threadKey")(env)();
  env.activeAgentId = "J_360";
  assert.notEqual(launcherCallback("threadKey")(env)(), agentKey, "uso explicitamente agent-scoped preservado");
});


test("geração de Nova conversa protege também cadastro IMOB, sem regra específica de proposta", async () => {
  let complete!: (response: Awaited<ReturnType<typeof apiResolveImobTurn>>) => void;
  const harness = frontDoorHarness(() => new Promise((resolve) => { complete = resolve; }));
  const pending = harness.forwardToImob("cadastrar proprietário");
  launcherCallback("handleNewConversation")(launcherEnvironment(harness))();
  complete({ ok: true, data: resolveImobTurn({ message: "cadastrar proprietário", access }) as unknown as ImobResolveTurnResponse });
  assert.equal(await pending, false);
  assert.deepEqual(harness.messages(), []);
});

test("resposta IMOB não escreve após troca de workspace, mesmo antes de renderizar a chave nova", async () => {
  const initial = getSession();
  let complete!: (response: Awaited<ReturnType<typeof apiResolveImobTurn>>) => void;
  const harness = frontDoorHarness(() => new Promise((resolve) => { complete = resolve; }));
  const pending = harness.forwardToImob("Gerar proposta");
  updateSession({ workspaceId: "workspace-other" });
  complete({ ok: true, data: proposalTurn() });
  try {
    assert.equal(await pending, false);
    assert.deepEqual(harness.messages(), []);
  } finally { updateSession(initial); }
});


// FDC-03A deterministic integration: Front Door → CRM engine → domain presentation, with no database/provider.
function reviewIntegrationHarness() {
  const helperCalls: string[] = [];
  const helpers: any = {
    asString: (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : null,
    hydrateThreadStateWithPersistedLead: async ({ threadState }: any) => { helperCalls.push("hydrate"); return threadState; },
    resolveImobOperationalUpdate: async () => { helperCalls.push("update"); return null; },
    resolveImobOperationalConsult: async () => { helperCalls.push("consult"); return null; },
    applyCanonicalJourneyToResolvedData: (data: any) => data,
    applyExistingRegistrationResolution: async ({ resolved }: any) => { helperCalls.push("registration"); return resolved; },
    injectResolvedPendingSuggestion: (data: any) => data,
    upsertImobCaseFromResolvedTurn: async ({ resolved }: any) => { helperCalls.push("upsert"); return {
      caseId: "case-proposal", threadId: "thread-server", flow: "proposal.create", stage: resolved.conversationState.operational.status,
      status: resolved.conversationState.operational.status, blockers: ["Aprovação necessária"], pendingItems: ["Revisão humana"] }; },
    normalizeImobRouteText: (value: string) => value.toLowerCase(), formatImobCaseFlowLabel: (value: string) => value,
  };
  let reviewCase: any = null;
  let reviewDraftRef: string | null = null;
  const harness = frontDoorHarness(async (request) => {
    const result = await resolveImobCrmTurnEngine({ prisma: {}, authContext: { tenantId: access.tenantId, workspaceId: access.workspaceId, userId: "user-test" },
      body: { ...request }, reviewCase, reviewDraftRef, helpers, workspaceResponsibleLabel: "Corretor", entitlements: access.entitlements }) as any;
    reviewCase = result.caseContext;
    if (result.mode === "execute") reviewDraftRef = proposalDraftRef(result.conversationState.operational.proposalDraft);
    return { ok: true, data: result as ImobResolveTurnResponse };
  });
  async function ready() {
    await harness.forwardToImob("Gerar proposta");
    const message = harness.messages().at(-1)!;
    harness.fill(message);
    await harness.structuredForms.handleStructuredFormAction(message, "submit");
    assert.equal(harness.getConversationState()?.operational?.status, "ready_for_review");
    assert.ok(harness.getConversationState()?.operational?.continuity?.pending?.ref);
  }
  return { harness, ready, helperCalls };
}

for (const input of ["Não", "Sim", "Talvez"]) {
  test(`FDC-03A Front Door: coleta → revisão → ${input} mantém ownership IMOB e não cria run`, async () => {
    const { harness, ready, helperCalls } = reviewIntegrationHarness();
    await ready();
    const previous = structuredClone(harness.getConversationState());
    const mutationsBefore = [...helperCalls];
    const decision = await sendFrontDoorTurn(harness, input);
    assert.equal(decision?.kind, "imob_operational_continuation");
    assert.equal(decision?.shouldCreateRun, false);
    assert.equal(decision?.turnConsumed, true);
    assert.equal(harness.calls.at(-1)?.continuityReplyRef, previous!.operational!.continuity!.pending!.ref);
    assert.equal(harness.calls.at(-1)?.message, input, "frontend não interpreta respostas da revisão");
    assert.deepEqual(helperCalls, mutationsBefore, "resposta de revisão não percorre helpers ou writes");
    assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, previous?.operational?.proposalDraft);
    assert.deepEqual(harness.messages().at(-1)?.caseContext?.blockers, ["Aprovação necessária"]);
    assert.equal(harness.messages().at(-1)?.thread?.id, "thread-server");
    const rendered = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: harness.messages().at(-1)!, frontDoor: harness as never, isLast: true }));
    assert.doesNotMatch(rendered, /use a barra do IMOB|Tutor/);
    if (input === "Não") {
      assert.match(harness.messages().at(-1)!.text, /Qual dado ou condição/);
      assert.equal(harness.getConversationState()?.operational?.continuity?.phase, "clarification");
      await sendFrontDoorTurn(harness, "O valor precisa ser corrigido");
      assert.deepEqual(helperCalls, mutationsBefore);
      assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, previous?.operational?.proposalDraft);
    }
    if (input === "Sim") {
      assert.equal(harness.getConversationState()?.operational?.continuity?.pending, null);
      const before = harness.calls.length;
      await sendFrontDoorTurn(harness, "Sim");
      assert.equal(harness.calls.length, before, "pergunta respondida não captura um novo sim");
    }
  });
}

for (const scenario of ["unknown_version", "expired", "answered", "other_thread", "other_case", "other_assistant", "conversation", "workspace", "user", "agent", "vertical", "unavailable"]) {
  test(`FDC-03A revisão não captura resposta após ${scenario}`, async (t) => {
    const { harness, ready } = reviewIntegrationHarness();
    const savedSession = { ...getSession() };
    t.after(() => updateSession(savedSession));
    await ready();
    const messages = harness.messages();
    const context = messages.at(-1)!;
    const pending = context.conversationState!.operational!.continuity!.pending!;
    let options: Parameters<typeof sendFrontDoorTurn>[2] = {};
    if (scenario === "unknown_version") (context.conversationState!.operational!.continuity as any).version = "v8";
    if (scenario === "expired") pending.expiresAt = "2000-01-01T00:00:00Z";
    if (scenario === "answered") context.conversationState!.operational!.continuity!.pending = null;
    if (scenario === "other_thread") pending.threadId = "other-thread";
    if (scenario === "other_case") pending.caseId = "other-case";
    if (scenario === "other_assistant") harness.setMessages([...messages, { id: "billing-reply", role: "assistant", text: "Sobre cobrança: deseja ver a fatura?" }]);
    if (scenario === "conversation") harness.conversationGenerationRef.current += 1;
    if (scenario === "workspace") updateSession({ workspaceId: "another-workspace" });
    if (scenario === "user") updateSession({ userId: "another-user" });
    if (scenario === "vertical") { updateSession({ activeDomain: "core" }); options = { activeDomain: "core" }; }
    if (scenario === "agent") {
      // Agent switch changes transport identity without needing to alter the conversational draft.
      let agent = "EIAH";
      const adapter = createImobFrontDoorForms({ imobForms: harness.imobForms, getMessages: harness.messages,
      getContinuityContextRef: () => harness.messages().find((m) => m.conversationState?.operational?.continuity?.pending)?.conversationState?.operational?.continuity?.pending?.contextRef ?? "v1:no-question",
        getConversationGeneration: () => 0, getConversationScopeKey: () => agent,
        appendStructured: () => assert.fail("should not append"), patchStructured: () => undefined, echoUser: () => undefined });
      assert.ok(adapter.getConversationState()?.operational?.continuity?.pending);
      agent = "J_360";
      assert.equal(adapter.getConversationState()?.operational?.continuity, null);
      return;
    }
    if (scenario === "unavailable") options = { available: false };
    const before = harness.calls.length;
    const decision = await sendFrontDoorTurn(harness, "Sim", options);
    assert.notEqual(decision?.kind, "imob_operational_continuation");
    assert.equal(harness.calls.length, before);
    assert.equal(context.conversationState?.operational?.proposalDraft?.offerAmount, 100000);
  });
}

for (const input of ["Como vejo minha fatura?", "Preciso de ajuda do Jurídico", "Preciso de ajuda jurídica", "Quero ativar o IMOB", "Quero sair do IMOB"]) {
  test(`FDC-03A pergunta explícita posterior (${input}) suspende revisão e preserva draft`, async () => {
    const { harness, ready } = reviewIntegrationHarness();
    await ready();
    const draft = structuredClone(harness.getConversationState()?.operational?.proposalDraft);
    const count = harness.calls.length;
    await sendFrontDoorTurn(harness, input);
    assert.equal(harness.calls.length, count);
    assert.equal(harness.getConversationState()?.operational?.continuity, null);
    assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, draft);
    await sendFrontDoorTurn(harness, "Sim");
    assert.equal(harness.calls.length, count);
  });
}

test("FDC-03A falha HTTP de revisão mantém pergunta e draft para retry, sem run", async () => {
  const { harness, ready } = reviewIntegrationHarness();
  await ready();
  const context = structuredClone(harness.getConversationState());
  let fail = true;
  const adapter = createImobFrontDoorForms({ imobForms: harness.imobForms, getMessages: harness.messages,
      getContinuityContextRef: () => harness.messages().find((m) => m.conversationState?.operational?.continuity?.pending)?.conversationState?.operational?.continuity?.pending?.contextRef ?? "v1:no-question",
    getConversationGeneration: () => 0, appendStructured: (message) => harness.setMessages([...harness.messages(), message]),
    patchStructured: () => undefined, echoUser: () => undefined,
    resolveTurn: async (request) => { if (fail) throw new Error("HTTP 503");
      assert.equal(request.continuityReplyRef, context!.operational!.continuity!.pending!.ref);
      return { ok: true, data: { ...proposalTurn(), mode: "consult", conversationState: context!, presentation: { text: "retry aceito" } } }; },
  });
  await adapter.consumeOperationalTurn("continue", "Sim");
  assert.match(harness.messages().at(-1)!.text, /contexto foi preservado/);
  assert.deepEqual(adapter.getConversationState(), context);
  fail = false;
  await adapter.consumeOperationalTurn("continue", "Sim");
  assert.equal(harness.messages().at(-1)!.text, "retry aceito");
});

for (const change of ["conversation", "workspace", "agent", "vertical", "question_replaced"]) {
  test(`FDC-03A resposta atrasada após ${change} não altera conversa`, async (t) => {
    const savedSession = { ...getSession() };
    t.after(() => updateSession(savedSession));
    updateSession({ activeDomain: "imob" });
    const { harness, ready } = reviewIntegrationHarness();
    await ready();
    let finish!: (value: { ok: true; data: ImobResolveTurnResponse }) => void;
    const response = new Promise<{ ok: true; data: ImobResolveTurnResponse }>((resolve) => { finish = resolve; });
    let agent = "EIAH";
    const adapter = createImobFrontDoorForms({ imobForms: harness.imobForms, getMessages: harness.messages,
      getContinuityContextRef: () => harness.messages().find((m) => m.conversationState?.operational?.continuity?.pending)?.conversationState?.operational?.continuity?.pending?.contextRef ?? "v1:no-question",
      getConversationGeneration: () => harness.conversationGenerationRef.current, getConversationScopeKey: () => agent,
      appendStructured: (message) => harness.setMessages([...harness.messages(), message]), patchStructured: () => undefined,
      echoUser: () => undefined, resolveTurn: async () => response });
    const pending = adapter.consumeOperationalTurn("continue", "Sim");
    if (change === "conversation") harness.conversationGenerationRef.current += 1;
    if (change === "workspace") updateSession({ workspaceId: "other-workspace" });
    if (change === "agent") agent = "J_360";
    if (change === "vertical") updateSession({ activeDomain: "core" });
    if (change === "question_replaced") harness.setMessages([...harness.messages(), { id: "new-question", role: "assistant", text: "Ver sua fatura?" }]);
    const snapshot = structuredClone(harness.messages());
    finish({ ok: true, data: { ...proposalTurn(), presentation: { text: "late answer" } } });
    await pending;
    assert.deepEqual(harness.messages(), snapshot);
  });
}

test("FDC-03A requisições fora de ordem no bootstrap só apresentam a resposta mais recente", async () => {
  const completions: Array<(value: { ok: true; data: ImobResolveTurnResponse }) => void> = [];
  const harness = frontDoorHarness(async () => new Promise((resolve) => completions.push(resolve)));
  const first = harness.forwardToImob("Gerar proposta");
  const second = harness.forwardToImob("Gerar proposta de locação");
  completions[1]({ ok: true, data: { ...proposalTurn(), presentation: { text: "latest" } } });
  await second;
  completions[0]({ ok: true, data: { ...proposalTurn(), presentation: { text: "outdated" } } });
  await first;
  assert.deepEqual(harness.messages().map((message) => message.text), ["latest"]);
});


test("FDC-03A duas respostas simultâneas à mesma pergunta enviam uma vez e preservam a primeira resposta", async () => {
  const { harness, ready } = reviewIntegrationHarness();
  await ready();
  let finish!: () => void;
  const response = new Promise<void>((resolve) => { finish = resolve; });
  let calls = 0;
  const before = harness.messages().length;
  const context = harness.getConversationState()!;
  const adapter = createImobFrontDoorForms({ imobForms: harness.imobForms, getMessages: harness.messages,
      getContinuityContextRef: () => harness.messages().find((m) => m.conversationState?.operational?.continuity?.pending)?.conversationState?.operational?.continuity?.pending?.contextRef ?? "v1:no-question",
    getConversationGeneration: () => 0, appendStructured: (message) => harness.setMessages([...harness.messages(), message]),
    patchStructured: () => undefined, echoUser: () => undefined,
    resolveTurn: async () => { calls += 1; await response; return { ok: true, data: {
      ...proposalTurn(), mode: "consult", conversationState: { ...context, operational: {
        ...context.operational!, continuity: { ...context.operational!.continuity!, pending: null } } },
      presentation: { text: "Dados confirmados sem execução." }, caseContext: harness.messages().at(-1)!.caseContext,
    } }; },
  });
  const first = adapter.consumeOperationalTurn("continue", "Sim");
  await adapter.consumeOperationalTurn("continue", "Não");
  assert.equal(calls, 1);
  assert.equal(harness.messages().length, before);
  finish();
  await first;
  assert.equal(harness.messages().length, before + 1);
  assert.equal(harness.messages().at(-1)!.text, "Dados confirmados sem execução.");
  assert.equal(adapter.getConversationState()?.operational?.continuity?.pending, null);
});

for (const scenario of ["remount", "restored_history", "another_conversation", "replaced_origin", "another_user"]) {
  test(`FDC-03A-R1 restored descriptor cannot capture a reply in ${scenario}`, async (t) => {
    const saved = { ...getSession() };
    t.after(() => updateSession(saved));
    const { harness, ready } = reviewIntegrationHarness();
    await ready();
    const original = structuredClone(harness.messages());
    if (scenario === "another_user") updateSession({ userId: "other-user" });
    const adapter = createImobFrontDoorForms({ imobForms: harness.imobForms, getMessages: () => JSON.parse(JSON.stringify(original)),
      getConversationGeneration: () => scenario === "another_conversation" ? 99 : 0,
      getConversationScopeKey: () => "EIAH",
      ...(scenario === "replaced_origin" ? { getContinuityContextRef: () => "v1:replacement" } : {}),
      appendStructured: () => assert.fail("stale review cannot append"), patchStructured: () => undefined,
      echoUser: () => undefined, resolveTurn: async () => { assert.fail("stale review cannot send"); },
    });
    assert.equal(adapter.getConversationState()?.operational?.continuity, null);
    assert.deepEqual(adapter.getConversationState()?.operational?.proposalDraft, harness.getConversationState()?.operational?.proposalDraft);
    await adapter.consumeOperationalTurn("continue", "Sim");
    // A remount invalidates even after the history hydration effect restores its old bytes.
    assert.ok(original.at(-1)?.conversationState?.operational?.continuity?.pending);
  });
}

test("FDC-03A-R1 Front Door presents draft summary → No → concrete details, without writes", async () => {
  const { harness, ready, helperCalls } = reviewIntegrationHarness();
  await ready();
  const question = harness.messages().at(-1)!;
  const rendered = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: question, frontDoor: harness as never, isLast: true }));
  assert.match(rendered, /100\.000,00/);
  assert.doesNotMatch(rendered, /Maria|47999998888/);
  const before = [...helperCalls];
  await sendFrontDoorTurn(harness, "Não");
  const clarification = structuredClone(harness.getConversationState()?.operational?.continuity);
  await sendFrontDoorTurn(harness, "O valor precisa ser 90000");
  assert.deepEqual(harness.getConversationState()?.operational?.continuity, clarification);
  assert.equal(harness.getConversationState()?.operational?.proposalDraft?.offerAmount, 100000);
  assert.match(harness.messages().at(-1)!.text, /Nenhum dado foi alterado.*Gerar proposta/);
  assert.match(harness.messages().at(-1)!.text, /Continuar revisão da proposta.*Mudar de assunto/);
  assert.deepEqual(helperCalls, before);
});

test("FDC-03A-R1 Front Door cancellation preserves domain and approval", async () => {
  const { harness, ready, helperCalls } = reviewIntegrationHarness();
  await ready();
  const draft = structuredClone(harness.getConversationState()?.operational?.proposalDraft);
  const before = [...helperCalls];
  const decision = await sendFrontDoorTurn(harness, "Cancelar proposta");
  assert.equal(decision?.shouldCreateRun, false);
  assert.equal(harness.getConversationState()?.operational?.continuity?.pending, null);
  assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, draft);
  assert.deepEqual(helperCalls, before);
  assert.match(harness.messages().at(-1)!.text, /nenhuma ação, negócio ou registro foi cancelado/);
});

test("FDC-03A-R1 real hook mounted with restored history invalidates old review before any effect", async () => {
  const { harness, ready } = reviewIntegrationHarness();
  await ready();
  const restored = JSON.parse(JSON.stringify(harness.messages())).map((message: StructuredMessage) => ({
    id: message.id, role: message.role, content: message.text, imobStructured: message,
  }));
  let state: ReturnType<typeof harness.getConversationState>;
  function RestoredConversation() {
    const adapter = useImobFrontDoorForms({ messages: restored, setMessages: () => undefined,
      getConversationGeneration: () => 0, getConversationScopeKey: () => "EIAH" });
    state = adapter.getConversationState();
    return null;
  }
  renderToStaticMarkup(React.createElement(RestoredConversation));
  assert.equal(state!.operational?.continuity, null);
  assert.deepEqual(state!.operational?.proposalDraft, harness.getConversationState()?.operational?.proposalDraft);
  assert.ok(restored.at(-1).imobStructured.conversationState.operational.continuity.pending);
});

test("FDC-03A-R1 actual history invalidation effect handles hydration after mount, preserves draft and is stable", async () => {
  const { harness, ready } = reviewIntegrationHarness();
  await ready();
  let messages = harness.messages().map((m) => ({ id: m.id, role: m.role, content: m.text, imobStructured: structuredClone(m) }));
  const draft = structuredClone(messages.at(-1)!.imobStructured.conversationState?.operational?.proposalDraft);
  const file = ts.createSourceFile("useImobFrontDoorForms.ts", readFileSync(new URL("./useImobFrontDoorForms.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  let callback: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "React.useEffect"
      && node.arguments[0].getText(file).includes("History hydration")) callback = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.ok(callback);
  const env = { previousScope: { current: "scope" }, questionScope: "scope", requestSequenceRef: { current: 0 },
    reviewOriginRef: { current: { ref: "v1:new-mount" } }, setMessages: (update: (value: typeof messages) => typeof messages) => { messages = update(messages); } };
  const run = new Function("env", `with (env) { ${ts.transpileModule(`return (${callback.getText(file)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText} }`)(env);
  const restored = structuredClone(messages);
  messages = [];
  run();
  messages = restored; // The parent history effect runs later and restores old snapshots.
  run();
  assert.equal(messages.at(-1)!.imobStructured.conversationState?.operational?.continuity, null);
  assert.match(messages.at(-1)!.content, /contexto anterior.*Reabra Gerar proposta/);
  assert.deepEqual(messages.at(-1)!.imobStructured.conversationState?.operational?.proposalDraft, draft);
  const stable = messages;
  run();
  assert.equal(messages, stable, "no state update loop");
});

for (const target of ["IMOB", "LEGAL", "COMEX", "HEALTH", "financeiro"]) {
  for (const command of ["Quero mudar para", "Trocar para", "Ir para"]) {
    test(`FDC-03A-R3 ${command} ${target} releases review into governed handoff without running`, async () => {
      const { harness, ready, helperCalls } = reviewIntegrationHarness();
      await ready();
      const draft = structuredClone(harness.getConversationState()?.operational?.proposalDraft);
      const calls = harness.calls.length;
      const before = [...helperCalls];
      const decision = await sendFrontDoorTurn(harness, `${command} ${target}`);
      assert.equal(decision?.kind, "vertical_handoff");
      assert.equal(decision?.verticalHandoffRequest?.verticalId, target.toLowerCase());
      assert.equal(decision?.shouldCreateRun, false);
      assert.equal(harness.calls.length, calls);
      assert.equal(harness.getConversationState()?.operational?.continuity, null);
      assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, draft);
      assert.deepEqual(helperCalls, before);
    });
  }
}

for (const input of ["O valor de venda precisa ser 90000", "Quero corrigir o valor de venda", "O contrato precisa de outro valor", "A cláusula de pagamento precisa ser corrigida", "O imóvel informado está errado"]) {
  test(`FDC-03A-R3 clarification stays with proposal domain: ${input}`, async () => {
    const { harness, ready, helperCalls } = reviewIntegrationHarness();
    await ready();
    await sendFrontDoorTurn(harness, "Não");
    const before = [...helperCalls];
    const decision = await sendFrontDoorTurn(harness, input);
    assert.equal(decision?.kind, "imob_operational_continuation");
    assert.equal(decision?.shouldCreateRun, false);
    assert.match(harness.messages().at(-1)!.text, /Nenhum dado foi alterado.*Gerar proposta/);
    assert.equal(harness.getConversationState()?.operational?.proposalDraft?.offerAmount, 100000);
    assert.deepEqual(helperCalls, before);
  });
}

for (const input of ["Quero mudar para a vertical LEGAL", "Mude para COMEX", "Quero revisar o prazo de pagamento da proposta", "Preciso avaliar o reajuste do valor da proposta", "Vamos revisar a cláusula de pagamento desta proposta", "Gostaria de tratar outra coisa"]) {
  test(`FDC mínimo: dúvida de ownership (${input}) pede escolha sem transferir nem descartar contexto`, async () => {
    const { harness, ready, helperCalls } = reviewIntegrationHarness();
    await ready();
    await sendFrontDoorTurn(harness, "Não");
    const state = structuredClone(harness.getConversationState());
    const helpers = [...helperCalls];
    const decision = await sendFrontDoorTurn(harness, input);
    assert.equal(decision?.shouldCreateRun, false);
    assert.equal(decision?.verticalHandoffRequest, undefined);
    assert.equal(decision?.kind, "imob_operational_continuation");
    assert.deepEqual(harness.getConversationState()?.operational, state?.operational);
    assert.deepEqual(helperCalls, helpers);
    assert.match(harness.messages().at(-1)!.text, /Continuar revisão da proposta.*Mudar de assunto/);
    assert.deepEqual(harness.messages().at(-1)!.caseContext?.blockers, ["Aprovação necessária"]);
    await sendFrontDoorTurn(harness, "Mudar de assunto");
    assert.equal(harness.getConversationState()?.operational?.continuity?.pending, null);
    assert.deepEqual(harness.getConversationState()?.operational?.proposalDraft, state?.operational?.proposalDraft);
    const calls = harness.calls.length;
    await sendFrontDoorTurn(harness, "Como vejo minha fatura?");
    assert.equal(harness.calls.length, calls, "a nova pergunta não é capturada pela revisão pausada");
  });
}

for (const transport of ["reply", "direct_turn"]) {
for (const outcome of ["success", "transport_failure"]) {
  for (const replacement of ["changed_ref", "invalidated_ref"]) {
    test(`FDC mínimo: Front Door rejeita ${transport} ${outcome} após ${replacement} no mesmo ID`, async () => {
      const { harness, ready } = reviewIntegrationHarness();
      await ready();
      const question = harness.messages().at(-1)!;
      const state = structuredClone(harness.getConversationState()!);
      let finish!: (value: { ok: true; data: ImobResolveTurnResponse }) => void;
      let fail!: (error: Error) => void;
      const response = new Promise<{ ok: true; data: ImobResolveTurnResponse }>((resolve, reject) => { finish = resolve; fail = reject; });
      const adapter = createImobFrontDoorForms({ imobForms: harness.imobForms, getMessages: harness.messages,
        getContinuityContextRef: () => state.operational!.continuity!.pending!.contextRef,
        getConversationGeneration: () => 0,
        appendStructured: (message) => harness.setMessages([...harness.messages(), message]),
        patchStructured: () => assert.fail("stale reply cannot patch"), echoUser: () => undefined,
        resolveTurn: async () => response });
      const request = transport === "reply" ? adapter.consumeOperationalTurn("continue", "Não") : adapter.forwardToImob("Gerar proposta");
      harness.setMessages(harness.messages().map((message) => message.id === question.id ? {
        ...message, conversationState: { ...state, operational: { ...state.operational!,
          continuity: { ...state.operational!.continuity!, pending: replacement === "changed_ref"
            ? { ...state.operational!.continuity!.pending!, ref: "replacement-question" } : null } } },
      } : message));
      const snapshot = structuredClone(harness.messages());
      if (outcome === "success") finish({ ok: true, data: { ...proposalTurn(), mode: "consult",
        action: "crm.proposal.review", conversationState: state, presentation: { text: "obsolete reply" } } });
      else fail(new Error("transport unavailable"));
      await request;
      assert.deepEqual(harness.messages(), snapshot);
      assert.equal(harness.imobForms.formSubmittingRef.current.has(question.id), false);
    });
  }
}
}


// ---------------------------------------------------------------------------------------------
// P11 — o Front Door deixa a VERTICAL reivindicar o turno (somente leitura) e mostra o resultado na MESMA conversa.
// O engine geral não tem regra de IMOB: só pergunta ao servidor. Sem reivindicação o fluxo do Front Door é idêntico.
// ---------------------------------------------------------------------------------------------

const mktCapability = {
  need: { needId: "imob.listing.promotion", domain: "marketing", capability: "campaign", label: "Campanha de divulgação do imóvel" },
  state: "habilitavel", authority: { status: "somente_consulta", reasonCode: "MEMBERSHIP_PERMISSION_MISSING" }, reasons: ["NOT_ENABLED_IN_WORKSPACE"],
  provider: { agentId: "MKT", name: "Marketing GPS", description: "Planeja campanhas.", origin: "agent_registry", declaredCapabilities: ["Planejamento de campanha"] },
  recipes: { status: "ok", items: [] }, enablement: null,
  nextAction: { kind: "request_approval", actionDomain: "agent_enablement", enabled: false, reason: "APPROVAL_REQUEST_NOT_IMPLEMENTED", requiredAuthority: "marketplace.subscribe",
    marketplaceItemId: "mkt-1", workspaceId: "workspace-test", detailsPath: "/self-service?marketplaceItem=mkt-1&workspaceId=workspace-test" },
};
function claimedMarketingTurn(): ImobResolveTurnResponse {
  return { mode: "consult", action: "crm.case.transversal.request_capability", threadLabel: "Anúncio",
    conversationState: { mode: "consult", pendingSlot: "none", resultOffset: 0, slots: {}, operational: null },
    caseContext: { ...caseContext, caseId: "case-batel", threadId: "thread-batel", flow: "listing.activate", stage: "listing", status: "running" },
    presentation: { text: "Para divulgar este imóvel você pode contar com um especialista de Marketing.",
      widget: { kind: "case_summary", title: "Resumo do negócio", journeyLabel: "Captação", stageLabel: "Anúncio", nextStep: "ativar anúncio", blocker: null,
        recommendedActions: [{ id: "publish", label: "Publicar anúncio", autoprompt: "publicar anúncio deste caso" }], specialists: [], transversalCapabilities: [mktCapability] } },
  } as unknown as ImobResolveTurnResponse;
}

test("P11 reivindicação: a vertical responde na MESMA conversa, com o cartão governado, sem repetir o usuário nem executar ações", async () => {
  const harness = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => ({ ok: true, claimed: true, data: claimedMarketingTurn() }));
  const consumed = await harness.consumeOperationalTurn("claim", "Quero divulgar este apartamento do Batel.");
  assert.equal(consumed, true);
  assert.deepEqual(harness.echoed, [], "o eco do usuário é do launcher; a vertical só acrescenta a resposta");
  assert.equal(harness.calls.length, 0, "a reivindicação não passa pelo resolve-turn completo");
  assert.equal(harness.claimCalls.length, 1);
  assert.equal(harness.claimCalls[0].message, "Quero divulgar este apartamento do Batel.");
  const message = harness.messages().at(-1)!;
  assert.equal(message.caseContext?.caseId, "case-batel", "o caso fica na conversa para os próximos turnos");
  assert.deepEqual((message.widget as { recommendedActions: unknown[] }).recommendedActions, [], "o Front Door não oferece ações de recomendação do caso");
  assert.equal((message.widget as { transversalCapabilities: unknown[] }).transversalCapabilities.length, 1);
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message, frontDoor: harness, isLast: true }));
  assert.match(html, /Especialistas transversais/);
  assert.match(html, /Marketing GPS \(MKT\)/);
  assert.match(html, /data-capability-authority="somente_consulta"/);
  assert.match(html, /href="\/self-service\?marketplaceItem=mkt-1&(amp;)?workspaceId=workspace-test"/);
  assert.doesNotMatch(html, /Publicar anúncio|<button/, "sem botões nem ações executáveis no Front Door");
  // o próximo turno da conversa já leva o caso (preservado entre mensagens)
  await harness.consumeOperationalTurn("claim", "O Marketing pode ajudar a anunciar essa unidade?");
  assert.equal(harness.claimCalls[1].caseId, "case-batel");
  assert.equal(harness.claimCalls[1].threadId, "thread-batel");
});

test("P11 reivindicação: sem reivindicação (ou falha de transporte/acesso) nada é mostrado e o Front Door segue o fluxo normal", async () => {
  const unclaimed = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => ({ ok: true, claimed: false, data: null, reasonCode: "VERTICAL_ACCESS_PERMISSION_DENIED" }));
  assert.equal(await unclaimed.consumeOperationalTurn("claim", "Como funciona o billing?"), false);
  assert.deepEqual(unclaimed.messages(), []);
  const failing = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => { throw new Error("HTTP 503"); });
  assert.equal(await failing.consumeOperationalTurn("claim", "Quero divulgar este apartamento"), false);
  assert.deepEqual(failing.messages(), [], "falha silenciosa: nenhuma mensagem de erro do IMOB é inventada");
  assert.equal(failing.calls.length, 0);
});

test("P11 engine: a vertical reivindica antes do fallback local; sem reivindicação, o mesmo fluxo de antes; casos protegidos nunca consultam", async () => {
  const claimed = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => ({ ok: true, claimed: true, data: claimedMarketingTurn() }));
  const decision = await sendFrontDoorTurn(claimed, "Quero divulgar este apartamento do Batel.", { activeDomain: "core" });
  assert.equal(decision?.turnConsumed, true);
  assert.equal(decision?.kind, "imob_operational_continuation");
  assert.equal(claimed.claimCalls.length, 1);
  assert.equal(claimed.messages().length, 1);
  // sem reivindicação: decisão local normal (não consumida) e nenhuma mensagem do IMOB
  const none = frontDoorHarness();
  const local = await sendFrontDoorTurn(none, "Quero divulgar este apartamento do Batel.", { activeDomain: "core" });
  assert.notEqual(local?.turnConsumed, true);
  assert.equal(none.claimCalls.length, 1, "a vertical foi consultada e não reivindicou");
  assert.deepEqual(none.messages(), []);
  // P3.2 (evolução de contrato autorizada): sem reivindicação legítima da vertical, sem fluxo operacional ativo, sem
  // aprovação pendente e com acesso permitido, o palpite genérico do Front Door passa pela recepção semântica da EIAH.
  // Invariantes preservadas: a vertical decide ANTES (consultada 1x); o turno não é consumido; nenhuma mensagem do IMOB;
  // nenhum run; o fallback anterior fica guardado INTACTO e é restaurado quando o modelo classifica o turno como pedido
  // existente (route_existing). A descoberta não contorna decisão, bloqueio ou permissão da vertical.
  assert.equal(local?.kind, "front_door_discovery");
  assert.equal(local?.shouldCreateRun, false);
  const preserved = local?.frontDoorDiscoveryRequest?.deterministicDecision;
  assert.equal(preserved?.kind, "contextual_fallback", "o fallback do Front Door fica preservado como decisão determinística");
  assert.equal(preserved?.shouldCreateRun, false);
  const restored = await enrichLauncherDecisionWithFrontDoorDiscovery(local ?? null, async () => ({ data: {
    outcome: "route_existing",
    interpretation: { intent: "specialist_request", segment: "real_estate", profession: null, activity: null, objectives: [], needs: [], constraints: [], urgency: null, needsClarification: false, confidence: 0.9 },
    meta: { interpretationSource: "model", provider: "simulated", modelRequested: null, modelUsed: null, requestId: null, completionId: null, inputTokens: null, outputTokens: null, latencyMs: null, attempts: 1, estimatedCostUsd: null, errorCategory: null },
  } }));
  assert.equal(restored?.kind, "contextual_fallback", "route_existing restaura exatamente o fallback anterior");
  assert.equal(restored?.content, preserved?.content);
  assert.equal(none.claimCalls.length, 1, "a recepção semântica não consulta a vertical de novo");
  // pergunta de plataforma com resposta própria do Front Door (help) não consulta a vertical
  const help = frontDoorHarness();
  assert.equal((await sendFrontDoorTurn(help, "Posso ver o billing deste mês?", { activeDomain: "core" }))?.kind, "help_reply");
  assert.equal(help.claimCalls.length, 0);
  // protegidos: IMOB indisponível, agente selecionado (não é o EIAH unificado), pergunta exata do tutor, pedido operacional (handoff),
  // e revisão de proposta pendente (FDC-03A) não chegam a consultar a vertical
  const guarded = frontDoorHarness(async (request) => ({ ok: true, data: { ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }), caseContext } as unknown as ImobResolveTurnResponse }));
  await sendFrontDoorTurn(guarded, "Posso ver o billing deste mês?", { available: false });
  await sendFrontDoorTurn(guarded, "Posso ver o billing deste mês?", { selectedAgent: "MKT" });
  await sendFrontDoorTurn(guarded, "O que o EIAH pode fazer por mim?");
  const operational = await sendFrontDoorTurn(guarded, "Quero cadastrar um imóvel");
  assert.equal(operational?.kind, "vertical_handoff", "operações do IMOB seguem o handoff governado existente");
  assert.equal(guarded.claimCalls.length, 0);
  await guarded.forwardToImob("Gerar proposta");
  assert.ok(guarded.getConversationState()?.operational, "revisão/coleta de proposta em andamento");
  const reviewTurn = await sendFrontDoorTurn(guarded, "sim");
  assert.notEqual(reviewTurn?.kind, "front_door_discovery", "fluxo operacional com revisão pendente não é capturado pela descoberta");
  assert.equal(guarded.claimCalls.length, 0, "a revisão de proposta (FDC-03A) continua só com o fluxo de continuidade");
});

test("P11 engine: 'contratou o Marketing?' deixa de cair na regra jurídica quando a vertical reivindica; contrato real segue o fluxo existente", async () => {
  const claims = frontDoorHarness(undefined, { current: 0 }, false, {}, async (request) => ({ ok: true, claimed: /marketing/i.test(request.message), ...(/marketing/i.test(request.message)
    ? { data: claimedMarketingTurn() } : { data: null }) } as never));
  const engagement = await sendFrontDoorTurn(claims, "Isso já contratou o Marketing?", { activeDomain: "core" });
  assert.equal(engagement?.turnConsumed, true, "a conversa responde pela vertical, na mesma conversa");
  assert.equal(claims.claimCalls.length, 1);
  const legal = await sendFrontDoorTurn(claims, "Quero revisar um contrato de locação", { activeDomain: "core" });
  assert.notEqual(legal?.turnConsumed, true, "contrato real segue o roteamento existente do Front Door");
  assert.equal(claims.claimCalls.length, 1, "e nem consulta a vertical (resposta de contexto exata)");
});

test("P11 + FDC-03A: durante uma revisão de proposta pendente o Front Door NÃO consulta a vertical (nem para 'contratou o Marketing?')", async () => {
  const savedSession = { ...getSession() };
  try {
    updateSession({ activeDomain: "imob" });
    const { harness, ready } = reviewIntegrationHarness();
    await ready();
    assert.ok(harness.getConversationState()?.operational?.continuity?.pending, "há revisão pendente");
    const claimsBefore = harness.claimCalls.length;
    await sendFrontDoorTurn(harness, "Isso já contratou o Marketing?", { activeDomain: "imob" });
    assert.equal(harness.claimCalls.length, claimsBefore, "a continuidade da revisão não é interceptada");
  } finally {
    updateSession(savedSession);
  }
});

test("P11 engine: conversa ainda no EIAH (superfície IMOB inativa) também pergunta à vertical quando o produto está instalado", async () => {
  const harness = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => ({ ok: true, claimed: true, data: claimedMarketingTurn() }));
  const decision = await resolveLauncherTurnDecision({
    input: "Quero divulgar este apartamento do Batel.", trimmedInput: "Quero divulgar este apartamento do Batel.", routeIntent: detectLauncherRouteIntent("Quero divulgar este apartamento do Batel.", false),
    proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null, catalogAgents: [], intentUnknown: true, confidence: 0,
    accessContext: { ...access, entitlements: { IMOB_INSTALLED: true }, activeDomain: "core" },
    imobOperationalContinuation: { threadState: harness.getConversationState(), available: false, consume: harness.consumeOperationalTurn },
  });
  assert.equal(decision?.turnConsumed, true);
  assert.equal(harness.claimCalls.length, 1);
  // sem o produto instalado (nem superfície), a vertical nem é consultada
  const none = frontDoorHarness();
  await resolveLauncherTurnDecision({
    input: "Quero divulgar este apartamento do Batel.", trimmedInput: "Quero divulgar este apartamento do Batel.", routeIntent: "help",
    proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null, catalogAgents: [], intentUnknown: true, confidence: 0,
    accessContext: { ...access, entitlements: { IMOB_INSTALLED: false }, activeDomain: "core" },
    imobOperationalContinuation: { threadState: none.getConversationState(), available: false, consume: none.consumeOperationalTurn },
  });
  assert.equal(none.claimCalls.length, 0);
});

// ---------------------------------------------------------------------------------------------
// P11-FIX — vínculo conversa↔caso FAIL-CLOSED no Front Door: o caso só existe se o SERVIDOR o devolveu (explícito); resposta sem caso
// ou negada limpa o caso da conversa e o próximo turno NÃO reenvia um caseId antigo; o cartão sem caso é renderizado.
// ---------------------------------------------------------------------------------------------

const emptyConversationState = { mode: "consult", pendingSlot: "none", resultOffset: 0, slots: {}, operational: null };
function claimedCaselessTurn(): ImobResolveTurnResponse {
  return { mode: "consult", action: "crm.case.transversal.request_capability", threadLabel: "IMOB", conversationState: emptyConversationState, caseContext: null,
    presentation: { text: "Para divulgar um imóvel você pode contar com um especialista de Marketing. Ainda não vinculei esta conversa a nenhum imóvel ou caso: diga qual imóvel você quer divulgar.", blocks: [],
      widget: { kind: "document_checklist", title: "Especialista de Marketing para divulgação", checklist: [], blocker: null, nextStep: null, specialists: [], transversalCapabilities: [mktCapability] } },
  } as unknown as ImobResolveTurnResponse;
}
function claimedDeniedTurn(): ImobResolveTurnResponse {
  return { mode: "consult", action: "crm.case.transversal.case_denied", reasonCode: "CASE_NOT_IN_SCOPE", threadLabel: "IMOB", conversationState: emptyConversationState, caseContext: null,
    presentation: { text: "Não encontrei esse caso neste workspace, então não vinculei nenhum imóvel nem usei outro caso no lugar. Diga qual imóvel ou caso você quer divulgar.", blocks: [] },
  } as unknown as ImobResolveTurnResponse;
}

test("P11-FIX Front Door: resposta SEM caso renderiza a recomendação sem afirmar imóvel e não grava caso na conversa", async () => {
  const harness = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => ({ ok: true, claimed: true, data: claimedCaselessTurn() }));
  assert.equal(await harness.consumeOperationalTurn("claim", "Quero divulgar este apartamento do Batel."), true);
  const message = harness.messages().at(-1)!;
  assert.equal(message.caseContext, null);
  assert.equal(harness.claimCalls[0].caseId ?? null, null);
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message, frontDoor: harness, isLast: true }));
  assert.match(html, /Especialistas transversais/);
  assert.match(html, /Marketing GPS \(MKT\)/);
  assert.match(html, /Ainda não vinculei esta conversa a nenhum imóvel ou caso/);
  assert.doesNotMatch(html, /imóvel deste caso|<button/);
  // o turno seguinte continua sem caso: nada foi "lembrado"
  await harness.consumeOperationalTurn("claim", "O Marketing pode ajudar a anunciar essa unidade?");
  assert.equal(harness.claimCalls[1].caseId ?? null, null);
});

test("P11-FIX Front Door: caso explícito confirmado pelo servidor fica na conversa; uma resposta sem caso/negada o LIMPA (não reenvia caseId antigo)", async () => {
  const sequence: ImobResolveTurnResponse[] = [claimedMarketingTurn(), claimedMarketingTurn(), claimedDeniedTurn(), claimedCaselessTurn()];
  const harness = frontDoorHarness(undefined, { current: 0 }, false, {}, async () => ({ ok: true, claimed: true, data: sequence.shift()! }));
  await harness.consumeOperationalTurn("claim", "Quero divulgar este apartamento do Batel.");
  assert.equal(harness.messages().at(-1)!.caseContext?.caseId, "case-batel", "confirmado pelo servidor");
  await harness.consumeOperationalTurn("claim", "O Marketing pode ajudar a anunciar essa unidade?");
  assert.equal(harness.claimCalls[1].caseId, "case-batel", "caso confirmado é reenviado");
  await harness.consumeOperationalTurn("claim", "Quero divulgar este apartamento do Batel.");
  const denied = harness.messages().at(-1)!;
  assert.equal(denied.caseContext, null, "negado: o caso não é herdado");
  assert.match(denied.text, /Não encontrei esse caso neste workspace/);
  assert.equal(denied.widget, undefined, "sem cartão nem dados na negativa");
  await harness.consumeOperationalTurn("claim", "Quero divulgar meu apartamento.");
  assert.equal(harness.claimCalls[3].caseId ?? null, null, "após a negativa o próximo turno não reenvia o caseId negado");
});

// ---------------------------------------------------------------------------
// Destinação, lote de unidades, venda/permuta e locação encerrada — pelo Front Door (host compartilhado)
// ---------------------------------------------------------------------------

type Call = { path: string; method: string; body: Record<string, any> };

function mockImobApi(t: { mock: { method: (target: object, name: string, impl: unknown) => unknown } }, options: { failPropertyPostAt?: number } = {}) {
  const calls: Call[] = [];
  const properties: Array<Record<string, any>> = [];
  let postCount = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path, method, body });
    let data: unknown;
    if (path === "/imob/properties" && method === "GET") data = { items: properties };
    else if (path === "/imob/properties" && method === "POST") {
      postCount += 1;
      if (options.failPropertyPostAt === postCount) return new Response(JSON.stringify({ error: { code: "UNAVAILABLE" } }), { status: 503 });
      const created = { ...body, id: `property-${properties.length + 1}`, ownerId: body.ownerId ?? null, owner: body.ownerId ? { id: body.ownerId, name: "Dona Lote" } : null };
      properties.push(created);
      data = created;
    } else if (path === "/imob/deals" && method === "POST") {
      data = { caseId: "deal-1", propertyId: body.propertyId, propertyLabel: "Kitnet 101", kind: body.kind, state: body.state, askingPriceCents: body.askingPriceCents ?? null, propertyProjection: body.kind === "venda" && body.askingPriceCents ? "applied" : "not_applicable" };
    } else if (path === "/imob/rentals" && method === "POST") {
      data = { propertyId: body.propertyId, caseId: "lease-1", propertyLabel: "Kitnet 101", tenantName: body.tenantName, pendingItems: [], tenantDocumentMasked: null, historical: Boolean(body.closure) };
    } else throw new Error(`requisição indevida: ${method} ${path}`);
    return new Response(JSON.stringify({ ok: true, data }), { status: method === "POST" ? 201 : 200 });
  });
  return { calls, properties, posts: (path: string) => calls.filter((call) => call.method === "POST" && call.path === path) };
}

function realResolverHarness(unitLabels?: string[]) {
  return frontDoorHarness(async (request) => ({ ok: true, data: request.intake === "property_units"
    ? await resolveImobPropertyUnitIntakeTurn(request.message, request.threadState as never) as unknown as ImobResolveTurnResponse
    : resolveImobTurn({ ...request, threadState: request.threadState as never, access,
        ...(unitLabels ? { propertyUnitIntake: { status: "resolved" as const, source: "openai" as const, unitLabels } } : {}),
      }) as unknown as ImobResolveTurnResponse }), { current: 0 }, true);
}

/** Valores efetivos do formulário no chat real: padrões dos campos + o que o usuário digitou. */
function withDefaults(harness: ReturnType<typeof frontDoorHarness>, message: StructuredMessage, typed: Record<string, string> = {}) {
  const defaults = Object.fromEntries((message.form?.fields ?? []).map((field) => [field.name, String(field.value ?? "")]));
  harness.raw.setFormValuesByMessageId((previous: Record<string, Record<string, string>>) => ({
    ...previous, [message.id]: { ...defaults, ...(previous[message.id] ?? {}), ...typed },
  }));
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function semanticUnitFixture(t: TestContext) {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "synthetic-test-only";
  t.after(() => { if (previous === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = previous; });
  const api = mockImobApi(t);
  const apiFetch = globalThis.fetch;
  let units: Record<string, unknown> = { status: "not_mentioned", confidence: 0.99, expressions: [], singleLabel: null };
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (new URL(String(input)).hostname !== "api.openai.com") return apiFetch(input, init);
    return new Response(JSON.stringify({ output_text: JSON.stringify({ entity: "imovel", action: "create", confidence: 0.97,
      needsClarification: false, composedIntents: [], propertyUnits: units }) }));
  });
  const harness = frontDoorHarness(async (request) => {
    if (request.intake === "property_units") return { ok: true, data: await resolveImobPropertyUnitIntakeTurn(request.message, request.threadState as never) as unknown as ImobResolveTurnResponse };
    const semantic = await resolveImobSemanticIntent(request.message);
    return { ok: true, data: resolveImobTurn({ ...request, access, threadState: request.threadState as never,
      semanticIntent: semantic.parsedIntent, propertyUnitIntake: semantic.propertyUnits }) as unknown as ImobResolveTurnResponse };
  }, { current: 0 }, true);
  return { api, harness, setUnits: (value: Record<string, unknown>) => { units = value; } };
}

test("texto direto no formulário usa intake existente, apresenta lote e só grava após confirmação", async (t) => {
  const { api, harness, setUnits } = semanticUnitFixture(t);
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { propertyType: "kitnet", city: "Joinville", address: "Rua A, 783", unitLabel: "Tenho três kitnets de teste, da 102 à 104." });
  renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: form, frontDoor: harness, isLast: true }));
  assert.equal(harness.calls.filter((call) => call.intake).length, 0, "editar e renderizar não interpreta o campo");
  setUnits({ status: "resolved", confidence: 0.97, expressions: [{ kindText: "kitnets", identifiersText: "102 à 104" }], singleLabel: null });
  await Promise.all([harness.structuredForms.handleStructuredFormAction(form, "submit"), harness.structuredForms.handleStructuredFormAction(form, "submit")]);
  assert.equal(harness.calls.filter((call) => call.intake).length, 1, "submit concorrente não duplica interpretação");
  assert.equal(harness.calls.at(-1)?.intake, "property_units");
  const batch = harness.messages().at(-1)!;
  assert.equal(batch.form?.submitTarget, "imob.properties.batch");
  assert.equal(api.posts("/imob/properties").length, 0);
  assert.deepEqual(batch.form?.fields.filter((field) => /^unit_\d+$/.test(field.name)).map((field) => field.value), ["Kitnet 102", "Kitnet 103", "Kitnet 104"]);
  assert.deepEqual(batch.conversationState?.operational?.propertyDraft?.unitLabels, ["Kitnet 102", "Kitnet 103", "Kitnet 104"]);
  withDefaults(harness, batch);
  await harness.structuredForms.handleStructuredFormAction(batch, "submit");
  assert.deepEqual(api.posts("/imob/properties").map((call) => (call.body.metadata as any).externalPropertyRef), ["Kitnet 102", "Kitnet 103", "Kitnet 104"]);
});

test("campo ambíguo clarifica no Front Door com zero write e retoma com os dados já digitados", async (t) => {
  const { api, harness, setUnits } = semanticUnitFixture(t);
  await harness.forwardToImob("cadastrar imóvel");
  const form = { ...harness.messages().at(-1)!, caseContext: { ...caseContext, flow: "property.create" } };
  harness.setMessages([form]);
  withDefaults(harness, form, { propertyType: "sala", ownerId: "owner-known", goal: "venda", city: "Joinville", address: "Rua A, 783", unitLabel: "São três salas, mas ainda não sei quais." });
  setUnits({ status: "needs_clarification", confidence: 0.3, expressions: [], singleLabel: null });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  assert.equal(api.posts("/imob/properties").length, 0);
  assert.match(harness.messages().at(-1)!.text, /Quais unidades/);
  assert.deepEqual(harness.messages().at(-1)!.caseContext, form.caseContext, "clarificação preserva o caso já conhecido");
  assert.ok(harness.messages().find((item) => item.id === form.id)?.form);
  assert.equal(harness.getValues()[form.id].unitLabel, "São três salas, mas ainda não sei quais.");
  setUnits({ status: "resolved", confidence: 0.97, expressions: [{ kindText: "salas", identifiersText: "1, 2 e 3" }], singleLabel: null });
  await harness.forwardToImob("São as salas 1, 2 e 3 desse endereço.");
  const resumed = harness.messages().at(-1)!;
  assert.equal(harness.getValues()[resumed.id].city, "Joinville");
  assert.equal(harness.getValues()[resumed.id].address, "Rua A, 783");
  assert.equal(harness.getValues()[resumed.id].ownerId, "owner-known");
  assert.equal(harness.getValues()[resumed.id].goal, "venda");
  assert.equal(harness.calls.at(-1)?.caseId, form.caseContext.caseId);
  assert.equal(resumed.form?.fields.find((field) => field.name === "unitLabel")?.value, "Sala 1, Sala 2, Sala 3");
  assert.equal(api.posts("/imob/properties").length, 0);
});

test("unidade singular livre usa intake e preserva seu nome no cadastro", async (t) => {
  const { api, harness, setUnits } = semanticUnitFixture(t);
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { propertyType: "kitnet", city: "Joinville", address: "Rua A, 783", unitLabel: "É só a unidade do fundo." });
  setUnits({ status: "resolved", confidence: 0.97, expressions: [], singleLabel: "unidade do fundo" });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  assert.equal(api.posts("/imob/properties").length, 1);
  assert.equal((api.posts("/imob/properties")[0].body.metadata as any).externalPropertyRef, "unidade do fundo");
});

test("corrigir outro campo reutiliza unidade singular já resolvida sem chamar provider novamente", async (t) => {
  const { api, harness, setUnits } = semanticUnitFixture(t);
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { propertyType: "kitnet", city: "", address: "Rua A, 783", unitLabel: "É só a unidade do fundo." });
  setUnits({ status: "resolved", confidence: 0.97, expressions: [], singleLabel: "unidade do fundo" });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  assert.equal(api.posts("/imob/properties").length, 0);
  const current = harness.messages().find((item) => item.id === form.id)!;
  withDefaults(harness, current, { city: "Joinville" });
  await harness.structuredForms.handleStructuredFormAction(current, "submit");
  assert.equal(harness.calls.filter((call) => call.intake).length, 1);
  assert.equal(api.posts("/imob/properties").length, 1);
});

test("novo turno iniciado durante intake impede aplicação e escrita da resposta antiga", async (t) => {
  const api = mockImobApi(t);
  type Response = Awaited<ReturnType<typeof apiResolveImobTurn>>;
  let finishIntake!: (value: Response) => void;
  let finishTurn!: (value: Response) => void;
  const intake = new Promise<Response>((resolve) => { finishIntake = resolve; });
  const turn = new Promise<Response>((resolve) => { finishTurn = resolve; });
  const harness = frontDoorHarness(async (request) => request.intake ? intake : request.message === "outro assunto" ? turn : {
    ok: true, data: resolveImobTurn({ ...request, threadState: request.threadState as never, access }) as unknown as ImobResolveTurnResponse,
  }, { current: 0 }, true);
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { propertyType: "kitnet", city: "Joinville", address: "Rua A, 783", unitLabel: "unidade do fundo" });
  const pending = harness.structuredForms.handleStructuredFormAction(form, "submit");
  const next = harness.forwardToImob("outro assunto");
  finishIntake({ ok: true, data: { action: "property.units.intake", mode: "consult", threadLabel: "IMOB",
    conversationState: emptyConversationState, presentation: { text: "Identifiquei a unidade do fundo." },
    propertyUnitIntake: { status: "resolved", source: "openai", unitLabels: ["unidade do fundo"] },
  } as ImobResolveTurnResponse });
  await pending;
  finishTurn({ ok: true, data: proposalTurn() });
  await next;
  assert.equal(api.posts("/imob/properties").length, 0);
});

test("prefill de clarificação não transporta dados de imóvel para outra conversa", async (t) => {
  const { harness, setUnits } = semanticUnitFixture(t);
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { city: "Joinville", address: "Rua A, 783", ownerId: "owner-private", goal: "venda", unitLabel: "Não sei quais unidades." });
  setUnits({ status: "needs_clarification", confidence: 0.3, expressions: [], singleLabel: null });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  harness.conversationGenerationRef.current += 1;
  harness.setMessages([]);
  harness.raw.prepareIncomingMessage({ ...form, id: "new-conversation-form" });
  assert.equal(harness.getValues()["new-conversation-form"]?.ownerId, undefined);
});

test("adicionar unidades em linguagem natural volta à confirmação e preserva destinação", async (t) => {
  const { api, harness, setUnits } = semanticUnitFixture(t);
  await harness.forwardToImob("cadastrar imóvel");
  const original = harness.messages().at(-1)!;
  withDefaults(harness, original, { propertyType: "kitnet", city: "Joinville", address: "Rua A, 783", unitLabel: "Kitnets 102 a 104" });
  await harness.structuredForms.handleStructuredFormAction(original, "submit");
  const batch = harness.messages().at(-1)!;
  withDefaults(harness, batch, { extraUnits: "Também as kitnets de teste 105 e 106.", dest_0: "uso_proprio" });
  setUnits({ status: "resolved", confidence: 0.97, expressions: [{ kindText: "kitnets", identifiersText: "105 e 106" }], singleLabel: null });
  const messageCount = harness.messages().length;
  await harness.structuredForms.handleStructuredFormAction(batch, "submit");
  assert.equal(harness.messages().length, messageCount, "interpretação apenas atualiza a confirmação existente");
  assert.equal(api.posts("/imob/properties").length, 0);
  const revised = harness.messages().find((item) => item.id === batch.id)!;
  assert.equal(revised.form?.fields.filter((field) => /^unit_\d+$/.test(field.name)).length, 5);
  assert.equal(harness.getValues()[batch.id].dest_0, "uso_proprio");
  withDefaults(harness, revised);
  await harness.structuredForms.handleStructuredFormAction(revised, "submit");
  assert.equal(api.posts("/imob/properties").length, 5);
  assert.equal(api.posts("/imob/properties")[0].body.goal, "uso_proprio");
});

test("resposta tardia do intake não grava nem substitui edição, cancelamento ou outra conversa", async (t) => {
  for (const change of ["edit", "cancel", "conversation"] as const) await t.test(change, async (subtest) => {
    const api = mockImobApi(subtest);
    let finish!: (response: Awaited<ReturnType<typeof apiResolveImobTurn>>) => void;
    const delayed = new Promise<Awaited<ReturnType<typeof apiResolveImobTurn>>>((resolve) => { finish = resolve; });
    const harness = frontDoorHarness(async (request) => request.intake ? delayed : {
      ok: true, data: resolveImobTurn({ ...request, threadState: request.threadState as never, access }) as unknown as ImobResolveTurnResponse,
    }, { current: 0 }, true);
    await harness.forwardToImob("cadastrar imóvel");
    const form = harness.messages().at(-1)!;
    withDefaults(harness, form, { city: "Joinville", address: "Rua A, 783", unitLabel: "É a unidade do fundo." });
    const pending = harness.structuredForms.handleStructuredFormAction(form, "submit");
    if (change === "edit") withDefaults(harness, form, { address: "Rua Editada, 900" });
    else if (change === "cancel") await harness.structuredForms.handleStructuredFormAction(form, "cancel");
    else { harness.conversationGenerationRef.current += 1; harness.setMessages([]); }
    const count = harness.messages().length;
    finish({ ok: true, data: { action: "property.units.intake", mode: "consult", threadLabel: "IMOB",
      conversationState: emptyConversationState, presentation: { text: "Identifiquei a unidade do fundo." },
      propertyUnitIntake: { status: "resolved", source: "openai", unitLabels: ["unidade do fundo"] },
    } as ImobResolveTurnResponse });
    await pending;
    assert.equal(api.posts("/imob/properties").length, 0);
    assert.equal(harness.messages().length, count);
    if (change === "edit") assert.equal(harness.getValues()[form.id].address, "Rua Editada, 900");
  });
});

test("lote pelo Front Door: interpreta unidades, confirma ANTES de gravar, destinação geral + individual, próximos passos por destinação", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness(["Kitnet 101", "Kitnet 102", "Kitnet 103"]);

  await harness.forwardToImob("cadastrar imóvel: kitnets 101 a 103 na Rua Alvin Bauer, 783 em Joinville");
  const first = harness.messages().at(-1)!;
  assert.equal(first.form?.submitTarget, "imob.properties.create");
  const goalField = first.form?.fields.find((field) => field.name === "goal");
  assert.equal(goalField?.required, false, "destinação é opcional no cadastro");
  assert.match(String(first.form?.fields.find((field) => field.name === "unitLabel")?.value), /Kitnet 101, Kitnet 102, Kitnet 103/);

  withDefaults(harness, first, { propertyType: "kitnet", city: "Joinville", address: "Rua Alvin Bauer, 783", ownerId: "owner-1" });
  await harness.structuredForms.handleStructuredFormAction(first, "submit");

  // Confirmação do lote aberta; NADA gravado ainda; formulário original fechado.
  const batch = harness.messages().at(-1)!;
  assert.equal(batch.form?.submitTarget, "imob.properties.batch");
  assert.equal(api.posts("/imob/properties").length, 0, "nenhuma gravação antes da confirmação");
  assert.equal(harness.messages().find((message) => message.id === first.id)?.form, undefined);
  assert.match(batch.text, /Identifiquei 3 unidades/);

  // Destinação geral = locação; Kitnet 102 = venda (override); Kitnet 103 removida; Kitnet 104 adicionada.
  withDefaults(harness, batch, { generalDestination: "locacao", dest_1: "venda", unit_2: "", extraUnits: "Kitnet 104" });
  await harness.structuredForms.handleStructuredFormAction(batch, "submit");

  const posts = api.posts("/imob/properties");
  assert.deepEqual(posts.map((call) => [call.body.metadata.externalPropertyRef, call.body.goal]), [
    ["Kitnet 101", "locacao"], ["Kitnet 102", "venda"], ["Kitnet 104", "locacao"],
  ]);
  assert.ok(posts.every((call) => call.body.ownerId === "owner-1" && call.body.address === "Rua Alvin Bauer, 783" && call.body.city === "Joinville"));
  assert.equal(harness.messages().find((message) => message.id === batch.id)?.form, undefined, "lote confirmado fecha o formulário");

  const texts = harness.messages().map((message) => message.text);
  assert.ok(texts.some((text) => /3 imóveis cadastrados em Rua Alvin Bauer, 783, Joinville: Kitnet 101, Kitnet 102, Kitnet 104/.test(text)));
  // Locação (2 unidades): "as 2 unidades", chips sem imóvel fixo. Venda (1): leva o imóvel.
  const leaseStep = harness.messages().find((message) => /Você definiu as 2 unidades para locação/.test(message.text));
  assert.ok(leaseStep, "próximos passos da locação em lote");
  assert.deepEqual(leaseStep.quickReplies?.map((reply) => reply.id), ["next-lease_register_current", "next-lease_register_historical", "next-lease_start_new"]);
  const saleStep = harness.messages().find((message) => /Você definiu Kitnet 102 para venda/.test(message.text));
  assert.deepEqual(saleStep?.quickReplies?.map((reply) => reply.id), ["next-sale_register_existing", "next-sale_start_new"]);
  assert.equal(api.posts("/imob/deals").length + api.posts("/imob/rentals").length, 0, "próximo passo nunca abre nada sozinho");

  // "Iniciar venda" da unidade 102 abre o formulário de venda já com imóvel e situação.
  saleStep!.quickReplies!.find((reply) => reply.id === "next-sale_start_new")!.onSelect!();
  const dealForm = harness.messages().at(-1)!;
  assert.equal(dealForm.form?.submitTarget, "imob.deals.create");
  assert.deepEqual([harness.getValues()[dealForm.id].propertyId, harness.getValues()[dealForm.id].state], ["property-2", "em_andamento"]);
});

test("lote: erro de pré-validação mantém o formulário e não grava nada", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness(["Kitnet 101", "Kitnet 102"]);
  await harness.forwardToImob("cadastrar imóvel: kitnets 101 a 102 na Rua Alvin Bauer, 783 em Joinville");
  const first = harness.messages().at(-1)!;
  withDefaults(harness, first, { propertyType: "kitnet", city: "Joinville", address: "Rua Alvin Bauer, 783" });
  await harness.structuredForms.handleStructuredFormAction(first, "submit");
  const batch = harness.messages().at(-1)!;
  withDefaults(harness, batch, { unit_1: "Kitnet 101" });
  await harness.structuredForms.handleStructuredFormAction(batch, "submit");
  assert.match(harness.getErrors()[batch.id].unit_1, /mais de uma vez/);
  assert.ok(harness.messages().find((message) => message.id === batch.id)?.form, "formulário segue aberto");
  assert.equal(api.posts("/imob/properties").length, 0);
  // cancelar o lote também não grava
  await harness.structuredForms.handleStructuredFormAction(batch, "cancel");
  assert.match(harness.messages().at(-1)!.text, /Cadastro em lote cancelado\. Nada foi gravado\./);
  assert.equal(api.posts("/imob/properties").length, 0);
});

test("lote: falha no meio mantém o que entrou e devolve ao formulário só as pendentes", async (t) => {
  const api = mockImobApi(t, { failPropertyPostAt: 2 });
  const harness = realResolverHarness(["Kitnet 101", "Kitnet 102", "Kitnet 103"]);
  await harness.forwardToImob("cadastrar imóvel: kitnets 101 a 103 na Rua Alvin Bauer, 783 em Joinville");
  const first = harness.messages().at(-1)!;
  withDefaults(harness, first, { propertyType: "kitnet", city: "Joinville", address: "Rua Alvin Bauer, 783" });
  await harness.structuredForms.handleStructuredFormAction(first, "submit");
  const batch = harness.messages().at(-1)!;
  withDefaults(harness, batch, { generalDestination: "uso_proprio" });
  await harness.structuredForms.handleStructuredFormAction(batch, "submit");

  assert.equal(api.properties.length, 1, "só a primeira entrou");
  assert.match(harness.getErrors()[batch.id]._form, /1 unidade\(s\) já gravada\(s\)\. Não foi possível cadastrar 2 unidade\(s\) \(HTTP 503\)/);
  assert.ok(harness.messages().find((message) => message.id === batch.id)?.form, "formulário segue aberto para as pendentes");
  assert.equal(harness.getValues()[batch.id].unit_0, "", "já gravada sai do lote");
  assert.equal(harness.getValues()[batch.id].unit_1, "Kitnet 102");

  // Tentar de novo grava apenas as pendentes (sem duplicar a primeira).
  await harness.structuredForms.handleStructuredFormAction(batch, "submit");
  assert.deepEqual(api.properties.map((row) => row.metadata.externalPropertyRef), ["Kitnet 101", "Kitnet 102", "Kitnet 103"]);
  assert.equal(harness.messages().find((message) => message.id === batch.id)?.form, undefined);
});

test("uma unidade com destinação sem operação (uso próprio) confirma e não oferece contrato nem negócio", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness();
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { propertyType: "kitnet", city: "Joinville", address: "Rua Alvin Bauer, 783", unitLabel: "Kitnet 104", goal: "uso_proprio" });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  const done = harness.messages().at(-1)!;
  assert.equal(api.posts("/imob/properties")[0].body.goal, "uso_proprio");
  assert.match(done.text, /Você definiu Kitnet 104 como uso próprio\. Nenhum contrato ou negócio foi iniciado/);
  assert.deepEqual(done.quickReplies ?? [], []);
});

test("sem destinação informada: cadastra sem goal e sem sugerir próximo passo", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness();
  await harness.forwardToImob("cadastrar imóvel");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, { propertyType: "kitnet", city: "Joinville", address: "Rua Alvin Bauer, 783", unitLabel: "Kitnet 105", goal: "" });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  assert.equal("goal" in api.posts("/imob/properties")[0].body, false);
  assert.doesNotMatch(harness.messages().at(-1)!.text, /Você definiu/);
});

test("venda e permuta pelo host compartilhado: formulário → POST /imob/deals → confirmação", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness();
  harness.structuredForms.openAssetDealForm("venda", "property-1", "em_andamento");
  const sale = harness.messages().at(-1)!;
  assert.equal(sale.form?.action, "venda");
  withDefaults(harness, sale, { askingPrice: "250.000,00", counterpartyName: "Comprador X" });
  await harness.structuredForms.handleStructuredFormAction(sale, "submit");
  assert.deepEqual(api.posts("/imob/deals")[0].body, {
    propertyId: "property-1", kind: "venda", state: "em_andamento", askingPriceCents: 25_000_000, counterpartyName: "Comprador X", notes: null,
  });
  const done = harness.messages().at(-1)!;
  assert.match(done.text, /Venda registrada: Kitnet 101 — em andamento\./);
  assert.doesNotMatch(done.text, /Comprador X/);
  assert.deepEqual(done.quickReplies?.map((reply) => reply.id), ["next-sale-contract"]);

  harness.structuredForms.openAssetDealForm("permuta", "property-1");
  const exchange = harness.messages().at(-1)!;
  withDefaults(harness, exchange, { state: "concluida", receivedAssetDescription: "Terreno", torna: "5.000,00" });
  await harness.structuredForms.handleStructuredFormAction(exchange, "submit");
  const body = api.posts("/imob/deals")[1].body;
  assert.deepEqual([body.kind, body.state, body.receivedAssetDescription, body.tornaCents], ["permuta", "concluida", "Terreno", 500_000]);
  assert.deepEqual(harness.messages().at(-1)!.quickReplies ?? [], [], "permuta não oferece contrato de venda");
});

test("venda: erro de validação não chama a API; cancelar não registra", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness();
  harness.structuredForms.openAssetDealForm("venda");
  const form = harness.messages().at(-1)!;
  withDefaults(harness, form, {});
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  assert.deepEqual(Object.keys(harness.getErrors()[form.id]).sort(), ["propertyId", "state"]);
  await harness.structuredForms.handleStructuredFormAction(form, "cancel");
  assert.match(harness.messages().at(-1)!.text, /Nenhum negócio foi registrado\./);
  assert.equal(api.calls.length, 0);
});

test("locação encerrada pelo Front Door: closure no POST, sem contrato e sem ocupar; 'Registrar locação encerrada' pré-configura", async (t) => {
  const api = mockImobApi(t);
  const harness = realResolverHarness();
  // chip do próximo passo → pedido de formulário com leaseState pré-configurado
  harness.structuredForms.startRentalLeaseFor("property-1", { historical: true });
  await tick();
  await tick();
  const form = harness.messages().at(-1)!;
  assert.equal(form.form?.submitTarget, "imob.rentals.create");
  assert.equal(harness.getValues()[form.id].propertyId, "property-1");
  assert.equal(harness.getValues()[form.id].leaseState, "encerrada");
  assert.ok(form.form?.fields.some((field) => field.name === "leaseState"));

  withDefaults(harness, form, { tenantName: "Pessoa A", startDate: "01/03/2024", endedOn: "28/02/2025", closeReason: "fim_contrato" });
  await harness.structuredForms.handleStructuredFormAction(form, "submit");
  const body = api.posts("/imob/rentals")[0].body;
  assert.deepEqual(body.closure, { endedOn: "2025-02-28", reason: "fim_contrato" });
  const done = harness.messages().at(-1)!;
  assert.match(done.text, /Locação encerrada registrada no histórico: Kitnet 101/);
  assert.deepEqual(done.quickReplies?.map((reply) => reply.id), ["next-history"]);
  assert.equal(harness.messages().some((message) => message.form?.submitTarget === "imob.contracts.rental"), false);
});

test("lease_start_new e lease_register_current reutilizam o formulário de locação com o imóvel (contrato só depois)", async (t) => {
  mockImobApi(t);
  const { state, raw } = fakeState();
  const { host, sent } = fakeHost();
  const forms = createImobStructuredForms(state, host);
  forms.startRentalLeaseFor("property-7");
  assert.deepEqual(raw.pendingFormPrefillRef.current, { submitTarget: "imob.rentals.create", values: { propertyId: "property-7" } });
  assert.equal(raw.contractAfterLeaseRef.current, null, "não pula para o contrato");
  assert.deepEqual(sent, [["cadastrar locatário", "Cadastrar locação"]]);
});

// ---------------------------------------------------------------------------
// Arquivar imóveis (seleção múltipla): intenção → seleção → prévia sem escrita → confirmação → execução → resultado
// Fixtures sintéticas e fetch mockado: nenhum arquivamento real é executado.
// ---------------------------------------------------------------------------

type BulkProperty = Record<string, any>;
const bulkJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bulkOwner = (id: string) => ({ id, name: `Proprietário Sintético ${id}` });
const bulkProperty = (id: string, unit: string, owner: { id: string; name: string } | null): BulkProperty => ({
  id, tenantId: "tenant-bulk", workspaceId: "workspace-bulk", ownerId: owner?.id ?? null, owner, propertyType: "kitnet", goal: "locacao",
  address: "Rua Sintética, 100", city: "Cidade Exemplo", status: "ready", metadata: { externalPropertyRef: unit },
});
const defaultBulkProperties = () => [
  bulkProperty("p1", "Kitnet 301", bulkOwner("a")),
  bulkProperty("p2", "Kitnet 302", bulkOwner("b")),
  bulkProperty("p3", "Kitnet 303", null),
  bulkProperty("p4", "Apto 101", bulkOwner("a")),
];

function bulkArchiveHarness(t: TestContext, options: {
  properties?: BulkProperty[];
  cases?: Array<{ propertyId: string }>;
  onDelete?: (id: string, attempt: number) => Response | undefined | Promise<Response | undefined>;
  listGate?: Promise<void>;
} = {}) {
  const saved = { ...getSession() };
  updateSession({ tenantId: "tenant-bulk", workspaceId: "workspace-bulk", token: "token-sintetico" });
  t.after(() => updateSession(saved));
  const properties = options.properties ?? defaultBulkProperties();
  const calls: Array<{ path: string; method: string; headers: Headers }> = [];
  const attempts: Record<string, number> = {};
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace(/^\/api/, "");
    const method = init?.method ?? "GET";
    calls.push({ path, method, headers: new Headers(init?.headers) });
    if (path === "/imob/properties" && method === "GET") {
      await options.listGate;
      return bulkJson({ ok: true, data: { items: properties.filter((item) => item.status !== "archived") } });
    }
    if (path === "/imob/cases" && method === "GET") return bulkJson({ ok: true, data: { items: options.cases ?? [] } });
    const match = path.match(/^\/imob\/properties\/([^/]+)$/);
    if (match && method === "DELETE") {
      const id = decodeURIComponent(match[1]);
      attempts[id] = (attempts[id] ?? 0) + 1;
      const custom = await options.onDelete?.(id, attempts[id]);
      if (custom) return custom;
      const found = properties.find((item) => item.id === id);
      if (found) found.status = "archived";
      return bulkJson({ ok: true, data: found });
    }
    throw new Error(`requisição indevida: ${method} ${path}`);
  });
  const messages: StructuredMessage[] = [];
  const persisted: Array<{ message: StructuredMessage; meta: { intent: string; action: string } }> = [];
  const openForms = new Set<string>();
  const host: ImobStructuredFormsHost = {
    activeThreadId: "thread-1",
    appendMessage: (message) => { messages.push(message); if (message.form) openForms.add(message.id); },
    updateMessage: (id, patch) => { if ("form" in patch && !patch.form) openForms.delete(id); },
    patchMessage: () => undefined,
    persistMessage: (message, meta) => { persisted.push({ message, meta }); },
    sendText: () => undefined,
    isFormCurrent: (message) => openForms.has(message.id),
  };
  const { state, raw } = fakeState();
  const forms = createImobStructuredForms(state, host);
  const item = localItems.find((candidate) => candidate.form === "property_archive")!;
  const bulk = (message: StructuredMessage) => raw.bulkArchiveRef.current[message.id];
  const until = async (predicate: () => boolean) => { for (let index = 0; index < 100 && !predicate(); index += 1) await tick(); assert.ok(predicate(), "condição não atingida a tempo"); };
  const send = (message: StructuredMessage, event: Parameters<typeof forms.handlePropertyBulkArchiveEvent>[1]) => forms.handlePropertyBulkArchiveEvent(message, event);
  const deletes = () => calls.filter((call) => call.method === "DELETE").map((call) => decodeURIComponent(call.path.split("/").pop()!));
  async function open() {
    forms.handleActionMenuSelect(item);
    const message = messages.at(-1)!;
    await until(() => bulk(message)?.stage === "select");
    return message;
  }
  async function toReview(message: StructuredMessage, ...ids: string[]) {
    for (const id of ids) await send(message, { type: "toggle", propertyId: id });
    await send(message, { type: "review" });
    assert.equal(bulk(message).stage, "review");
  }
  return { properties, calls, messages, persisted, openForms, forms, raw, bulk, until, send, deletes, open, toReview };
}

test("Arquivar imóvel abre o painel de seleção múltipla, lista os imóveis ativos e não escreve nada", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  assert.equal(message.form?.submitTarget, "imob.properties.archive_batch");
  assert.equal(message.thread?.id, "thread-1");
  assert.deepEqual(h.bulk(message).candidates.map((candidate: { id: string }) => candidate.id), ["p4", "p1", "p2", "p3"]);
  assert.deepEqual(h.calls.map((call) => `${call.method} ${call.path}`), ["GET /imob/properties"]);
  assert.deepEqual(h.bulk(message).selectedIds, []);
});

test("arquivamento individual continua: um imóvel selecionado vira um único DELETE após confirmar", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  await h.toReview(message, "p2");
  assert.deepEqual(h.deletes(), [], "a revisão não escreve");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p2"]);
  assert.equal(h.properties.find((item) => item.id === "p2")!.status, "archived");
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 1 arquivado · 0 bloqueados · 0 não processados.");
  assert.equal(h.openForms.has(message.id), false, "sem pendências o painel é encerrado");
  assert.deepEqual(h.persisted.map((entry) => entry.meta), [{ intent: "property.bulk_archived", action: "imob.properties.archive" }]);
});

test("prévia sem escrita: seleção + revisão só leem; cancelar antes de confirmar não arquiva nada", async (t) => {
  const h = bulkArchiveHarness(t, { cases: [{ propertyId: "p2" }] });
  const message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await h.until(() => h.bulk(message).eligibilityChecked);
  assert.deepEqual(h.bulk(message).eligibility, { p1: "no_case_known", p2: "case_linked", p3: "no_case_known" });
  assert.ok(h.calls.every((call) => call.method === "GET"), "somente leituras até aqui");
  await h.send(message, { type: "back" });
  assert.equal(h.bulk(message).stage, "select");
  assert.deepEqual(h.bulk(message).selectedIds, ["p1", "p2", "p3"], "voltar preserva a seleção para corrigir");
  await h.send(message, { type: "cancel" });
  assert.deepEqual(h.deletes(), []);
  assert.equal(h.messages.at(-1)!.text, "Arquivamento cancelado. Nada foi alterado.");
  assert.equal(h.openForms.has(message.id), false);
});

test("três imóveis de proprietários diferentes (um sem proprietário): três DELETEs, só os selecionados, nenhum proprietário tocado", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1", "p2", "p3"]);
  assert.equal(h.properties.find((item) => item.id === "p4")!.status, "ready", "o não selecionado permanece ativo");
  assert.ok(h.calls.every((call) => !call.path.startsWith("/imob/owners")), "arquivar imóvel não arquiva nem altera proprietário");
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 3 arquivados · 0 bloqueados · 0 não processados.");
  assert.deepEqual(h.messages.at(-1)!.card?.lines, ["Kitnet 301 — arquivado", "Kitnet 302 — arquivado", "Kitnet 303 — arquivado"]);
});

test("um sucesso e dois bloqueios (locação/caso ligado): bloqueio não impede os demais e não gera retomada", async (t) => {
  const blocked = bulkJson({ ok: false, error: { code: "PROPERTY_DELETE_BLOCKED" } }, 409);
  const h = bulkArchiveHarness(t, { onDelete: (id) => (id === "p2" ? undefined : blocked.clone()) });
  const message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1", "p2", "p3"]);
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 1 arquivado · 2 bloqueados · 0 não processados.");
  assert.deepEqual(h.messages.at(-1)!.card?.lines, [
    "Kitnet 301 — bloqueado por dependência (locação ou caso ligado)", "Kitnet 302 — arquivado", "Kitnet 303 — bloqueado por dependência (locação ou caso ligado)",
  ]);
  assert.equal(h.properties.find((item) => item.id === "p1")!.status, "ready");
  assert.equal(h.openForms.has(message.id), false, "bloqueados não são retomáveis");
});

test("falha parcial preserva os resultados e a retomada tenta só os pendentes, após nova confirmação", async (t) => {
  const h = bulkArchiveHarness(t, { onDelete: (id, attempt) => (id === "p2" && attempt === 1 ? bulkJson({ error: { code: "UNAVAILABLE" } }, 503) : undefined) });
  const message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1", "p2"], "o terceiro não foi tentado depois da falha sistêmica");
  assert.deepEqual(h.bulk(message).outcomes, { p1: "archived", p2: "failed", p3: "not_processed" });
  assert.equal(h.bulk(message).stage, "result");
  assert.equal(h.openForms.has(message.id), true, "o painel permanece para retomar");
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 1 arquivado · 0 bloqueados · 1 não processado · 1 com falha.");
  assert.equal(h.persisted.length, 1);

  await h.send(message, { type: "retry_pending" });
  await h.until(() => h.bulk(message)?.stage === "review");
  assert.deepEqual(h.bulk(message).reviewedIds, ["p2", "p3"], "p1 já arquivado não volta");
  assert.deepEqual(h.deletes(), ["p1", "p2"], "retomar apenas recarrega e pede confirmação; não escreve");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1", "p2", "p2", "p3"]);
  assert.equal(h.deletes().filter((id) => id === "p1").length, 1, "arquivado nunca é repetido");
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 3 arquivados · 0 bloqueados · 0 não processados.");
  assert.equal(h.openForms.has(message.id), false);
});

test("proteção contra duplo clique: confirmações simultâneas executam o lote uma única vez", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await Promise.all([h.send(message, { type: "confirm" }), h.send(message, { type: "confirm" }), h.send(message, { type: "confirm" })]);
  assert.deepEqual(h.deletes(), ["p1", "p2", "p3"]);
  assert.equal(h.messages.filter((entry) => entry.card).length, 1, "um único resultado registrado");
});

test("a confirmação age sobre o lote revisado: mudar a seleção sem nova revisão não amplia o lote", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  await h.toReview(message, "p1");
  await h.send(message, { type: "toggle", propertyId: "p2" }); // ignorado na etapa de revisão
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1"]);
});

test("autorização negada (403) em cada item: nada arquivado, resultado 'sem acesso', sem retomada", async (t) => {
  const h = bulkArchiveHarness(t, { onDelete: () => bulkJson({ ok: false, error: { code: "FORBIDDEN" } }, 403) });
  const message = await h.open();
  await h.toReview(message, "p1", "p2");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1", "p2"]);
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 0 arquivados · 0 bloqueados · 0 não processados · 2 sem acesso.");
  assert.equal(h.persisted.length, 0, "nada mudou: nada é gravado no histórico da conversa");
  assert.equal(h.properties.every((item) => item.status === "ready"), true);
});

test("imóvel de outro tenant/workspace ou já arquivado responde 404: 'não encontrado', sem afetar os demais; escopo vai nos cabeçalhos", async (t) => {
  const h = bulkArchiveHarness(t, { onDelete: (id) => (id === "p1" ? bulkJson({ error: { code: "PROPERTY_NOT_FOUND" } }, 404) : undefined) });
  const message = await h.open();
  await h.toReview(message, "p1", "p2");
  await h.send(message, { type: "confirm" });
  assert.equal(h.messages.at(-1)!.text, "Arquivamento de imóveis: 1 arquivado · 0 bloqueados · 0 não processados · 1 não encontrado.");
  const deleteCall = h.calls.find((call) => call.method === "DELETE")!;
  assert.equal(deleteCall.headers.get("x-tenant-id"), "tenant-bulk");
  assert.equal(deleteCall.headers.get("x-workspace-id"), "workspace-bulk");
});

test("mudança de workspace durante a operação: o item em voo termina, nada novo é escrito e não há retomada", async (t) => {
  const h = bulkArchiveHarness(t, { onDelete: (id) => { if (id === "p1") updateSession({ workspaceId: "workspace-outro" }); return undefined; } });
  const message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1"]);
  assert.deepEqual(h.bulk(message).outcomes, { p1: "archived", p2: "not_processed", p3: "not_processed" });
  assert.match(h.bulk(message).notice, /mudou durante a operação/);
  assert.deepEqual(h.bulk(message).reviewedIds, [], "seleção antiga não é reaproveitável");
  assert.equal(h.messages.filter((entry) => entry.card).length, 0, "nada é registrado na conversa de outro contexto");
  await h.send(message, { type: "retry_pending" });
  assert.deepEqual(h.deletes(), ["p1"]);
});

test("mudança de sessão entre revisão e confirmação: confirmar não escreve e a seleção fica obsoleta", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  await h.toReview(message, "p1", "p2");
  updateSession({ token: "outro-token-sintetico" });
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), []);
  assert.equal(h.bulk(message).stage, "stale");
  await h.send(message, { type: "toggle", propertyId: "p3" });
  assert.deepEqual(h.deletes(), []);
});

test("lista que chega depois da troca de workspace não é aplicada", async (t) => {
  let release!: () => void;
  const h = bulkArchiveHarness(t, { listGate: new Promise<void>((resolve) => { release = resolve; }) });
  h.forms.handleActionMenuSelect(localItems.find((candidate) => candidate.form === "property_archive")!);
  const message = h.messages.at(-1)!;
  updateSession({ workspaceId: "workspace-outro" });
  release();
  for (let index = 0; index < 10; index += 1) await tick();
  assert.equal(h.bulk(message).stage, "loading");
  assert.deepEqual(h.bulk(message).candidates, []);
});

test("interromper durante a execução impede novas escritas; os restantes ficam não processados e retomáveis", async (t) => {
  let message!: StructuredMessage;
  const h = bulkArchiveHarness(t, { onDelete: (id) => { if (id === "p1") void h.send(message, { type: "cancel" }); return undefined; } });
  message = await h.open();
  await h.toReview(message, "p1", "p2", "p3");
  await h.send(message, { type: "confirm" });
  assert.deepEqual(h.deletes(), ["p1"]);
  assert.deepEqual(h.bulk(message).outcomes, { p1: "archived", p2: "not_processed", p3: "not_processed" });
  assert.match(h.bulk(message).notice, /interrompida/);
  assert.equal(h.openForms.has(message.id), true);
});

test("mensagem restaurada sem estado/escopo vira obsoleta e nunca escreve", async (t) => {
  const h = bulkArchiveHarness(t);
  const restored: StructuredMessage = { id: "restored-1", role: "assistant", text: "", form: buildPropertyBulkArchiveForm() };
  h.openForms.add(restored.id);
  await h.send(restored, { type: "confirm" });
  await h.send(restored, { type: "review" });
  assert.equal(h.raw.bulkArchiveRef.current[restored.id].stage, "stale");
  assert.deepEqual(h.calls, []);
});

test("falha ao carregar a lista oferece nova tentativa sem alterar nada", async (t) => {
  let fail = true;
  const h = bulkArchiveHarness(t);
  const original = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (fail && (init?.method ?? "GET") === "GET") return bulkJson({ error: { code: "UNAVAILABLE" } }, 503);
    return original(input, init);
  });
  h.forms.handleActionMenuSelect(localItems.find((candidate) => candidate.form === "property_archive")!);
  const message = h.messages.at(-1)!;
  await h.until(() => h.bulk(message)?.stage === "error");
  fail = false;
  await h.send(message, { type: "reload" });
  assert.equal(h.bulk(message).stage, "select");
  assert.deepEqual(h.deletes(), []);
});

test("painel renderizado no Front Door usa o estado do runtime e a revisão exibe o lote sem checkboxes", async (t) => {
  const h = bulkArchiveHarness(t);
  const message = await h.open();
  await h.toReview(message, "p1", "p3");
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, {
    message, isLast: true,
    frontDoor: { imobForms: { ...h.raw, bulkArchiveByMessageId: h.raw.bulkArchiveRef.current }, structuredForms: h.forms } as never,
  }));
  assert.match(html, /Confirmar arquivamento de 2 imóveis/);
  assert.match(html, /Sem proprietário vinculado/);
  assert.match(html, /Nada foi arquivado ainda/);
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 0);
});

// ARCHIVED-READ Front Door: consulta de imóveis arquivados no harness do Front Door (decisão de handoff, encaminhamento e render).
// A resposta do servidor usa a forma que o engine produz para a consulta (validada nos testes da API com a cadeia governada real).
test("ARCHIVED-READ Front Door: aviso de handoff primeiro, frase original encaminhada e resposta final é a lista somente leitura", async (t) => {
  const phrase = "listar imóveis arquivados";
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname}`);
    throw new Error("nenhuma requisição é esperada: a resposta vem do resolve-turn injetado");
  });
  const base = proposalTurn();
  const archivedTurn: ImobResolveTurnResponse = {
    ...base,
    mode: "consult",
    action: "crm.property.list",
    threadLabel: "Imóvel",
    conversationState: { ...base.conversationState, operational: null },
    presentation: {
      text: "Encontrei 2 imóvel(is) arquivado(s) neste workspace.\nConsulta somente leitura: imóveis arquivados saem das listas ativas e o histórico fica guardado.",
      owner: "Corretor",
      nextStep: "Consulta somente leitura; nenhum imóvel foi alterado.",
      dedupeKey: "crm.property.list:archived",
      card: {
        title: "Imóveis arquivados",
        lines: [
          "Kitnet 301 | locacao | Cidade Exemplo | arquivado em 11/11/2026 | Proprietário: Sem proprietário vinculado",
          "Kitnet 302 | locacao | Cidade Exemplo | arquivado em 10/11/2026 | Proprietário: Proprietário Sintético",
        ],
        ctas: [],
      },
    },
  };
  const harness = frontDoorHarness(async () => ({ ok: true, data: archivedTurn }));

  // 1) A primeira resposta visível é o aviso de handoff (por desenho, ADR-010); a frase original segue para o IMOB.
  const decision = await sendFrontDoorTurn(harness, phrase, { activeDomain: "core" });
  assert.equal(decision?.kind, "vertical_handoff");
  assert.match(decision?.content ?? "", /Verificando o acesso ao IMOB/);
  assert.equal(decision?.verticalHandoffForwardInput, phrase);

  // 2) O turno encaminhado chega ao resolve-turn com a frase original e a resposta final é a listagem, não a saudação.
  assert.equal(await harness.forwardToImob(decision!.verticalHandoffForwardInput!), true);
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].message, phrase);
  const message = harness.messages().at(-1)!;
  assert.doesNotMatch(message.text ?? "", /Sigo com o IMOB/);
  const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message, frontDoor: harness, isLast: true }));
  assert.match(html, /Imóveis arquivados/);
  assert.match(html, /Kitnet 301/);
  assert.match(html, /Kitnet 302/);
  assert.match(html, /Sem proprietário vinculado/);
  assert.match(html, /Consulta somente leitura/);
  assert.doesNotMatch(html, /<button|Restaurar|Desarquivar/, "sem CTAs de escrita na resposta");
  // O harness não comprova escrita no servidor (resolve-turn é injetado): isso é coberto pelos testes da API (sem escrita no banco).
  assert.deepEqual(requests, [], "nenhuma requisição de rede pelo cliente");
});

// Espera pelo resultado: estado compartilhado do Front Door (lib/frontDoorPendingWork), com promessas controladas e sem timers.
// Estes testes cobrem o ADAPTADOR IMOB ligado ao estado compartilhado; a regra transversal é provada em lib/frontDoorPendingWork.test.ts.
function waitingHarness(resolve: (message: string) => Promise<{ ok: true; data: ImobResolveTurnResponse }>, generation = { current: 0 }) {
  const tracker = createPendingWorkTracker(() => String(generation.current));
  const events: string[] = [];
  const view: { harness?: ReturnType<typeof frontDoorHarness> } = {};
  // Cada mudança registra quantas solicitações estão pendentes e quantas mensagens já existem: a espera só pode acabar com a resposta na lista.
  tracker.subscribe(() => events.push(`${tracker.pendingCount()}@${view.harness?.messages().length ?? 0}`));
  const harness = frontDoorHarness(async (request) => resolve(request.message), generation, false, { trackPending: tracker.track });
  view.harness = harness;
  return { harness, tracker, events };
}
function archivedReply(text: string) {
  const base = proposalTurn();
  return { ok: true as const, data: { ...base, mode: "consult", action: "crm.property.list", conversationState: { ...base.conversationState, operational: null },
    presentation: { text, owner: "Corretor", nextStep: "Consulta somente leitura.", dedupeKey: "crm.property.list:archived",
      card: { title: "Imóveis arquivados", lines: ["Unidade 301 | locacao | Cidade Exemplo | arquivado em 11/11/2026 | Proprietário: Sem proprietário vinculado"], ctas: [] } } } as unknown as ImobResolveTurnResponse };
}
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };

test("espera compartilhada (adaptador IMOB): começa com a solicitação, intermediárias não a encerram e termina junto com a resposta", async () => {
  const gate = deferred<ReturnType<typeof archivedReply>>();
  const { harness, tracker, events } = waitingHarness(() => gate.promise);
  const pending = harness.forwardToImob("listar imóveis arquivados");
  assert.deepEqual(events, ["1@0"], "a espera começa quando a solicitação sai");
  // O aviso de handoff e o card de contexto entram na lista enquanto a consulta segue pendente: a espera continua.
  harness.setMessages([{ id: "handoff", role: "assistant", text: "Sigo com o IMOB nesta conversa." } as StructuredMessage, { id: "ctx", role: "assistant", text: "IMOB · Nesta conversa" } as StructuredMessage]);
  assert.equal(tracker.pendingCount(), 1, "intermediárias não encerram a espera");
  gate.resolve(archivedReply("Encontrei 1 imóvel(is) arquivado(s) neste workspace."));
  assert.equal(await pending, true);
  assert.deepEqual(events, ["1@0", "0@3"], "a espera termina com a resposta efetiva já na lista (2 intermediárias + 1 resposta)");
  assert.match(harness.messages().at(-1)!.text ?? "", /arquivado/);
});

test("espera compartilhada (adaptador IMOB): erro também a encerra, e a mensagem de erro fica na conversa", async () => {
  const gate = deferred<ReturnType<typeof archivedReply>>();
  const { harness, tracker, events } = waitingHarness(() => gate.promise);
  const pending = harness.forwardToImob("listar imóveis arquivados");
  assert.deepEqual(events, ["1@0"]);
  gate.reject(new Error("falha de rede sintética"));
  assert.equal(await pending, false);
  assert.deepEqual(events, ["1@0", "0@1"]);
  assert.equal(tracker.pendingCount(), 0);
  assert.match(harness.messages().at(-1)!.text ?? "", /Não consegui abrir o formulário do IMOB/);
});

test("espera compartilhada (adaptador IMOB): troca de conversa limpa a espera e a resposta atrasada da outra conversa não afeta a atual", async () => {
  const generation = { current: 0 };
  const gates: Record<string, ReturnType<typeof deferred<ReturnType<typeof archivedReply>>>> = { antiga: deferred(), nova: deferred() };
  const { harness, tracker } = waitingHarness((message) => gates[message].promise, generation);
  const antiga = harness.forwardToImob("antiga");
  assert.equal(tracker.pendingCount(), 1);
  generation.current += 1; // troca de conversa (o launcher incrementa a geração): a espera da anterior deixa de valer na hora
  assert.equal(tracker.pendingCount(), 0, "a espera da conversa anterior não vale mais");
  const nova = harness.forwardToImob("nova");
  assert.equal(tracker.pendingCount(), 1, "só a nova solicitação conta na conversa atual");
  // A resposta atrasada da conversa anterior chega primeiro: é descartada e NÃO encerra a espera da atual.
  gates.antiga.resolve(archivedReply("RESPOSTA DA CONVERSA ANTERIOR"));
  assert.equal(await antiga, false);
  assert.equal(tracker.pendingCount(), 1, "resposta atrasada não encerra a espera da conversa atual");
  assert.equal(harness.messages().length, 0, "nada da conversa anterior aparece");
  gates.nova.resolve(archivedReply("RESPOSTA DA CONVERSA ATUAL"));
  assert.equal(await nova, true);
  assert.equal(tracker.pendingCount(), 0);
  assert.deepEqual(harness.messages().map((message) => message.text), ["RESPOSTA DA CONVERSA ATUAL"]);
});

test("espera compartilhada (adaptador IMOB): duas solicitações na mesma conversa; uma terminar não oculta a outra pendente", async () => {
  const gates: Record<string, ReturnType<typeof deferred<ReturnType<typeof archivedReply>>>> = { primeira: deferred(), segunda: deferred() };
  const { harness, tracker } = waitingHarness((message) => gates[message].promise);
  const primeira = harness.forwardToImob("primeira");
  const segunda = harness.forwardToImob("segunda");
  assert.equal(tracker.pendingCount(), 2, "cada solicitação tem identidade própria");
  gates.primeira.resolve(archivedReply("PRIMEIRA (obsoleta)"));
  assert.equal(await primeira, false, "a resposta da solicitação superada é descartada");
  assert.equal(tracker.pendingCount(), 1, "a mais antiga terminou, a mais nova continua pendente e a espera continua visível");
  gates.segunda.resolve(archivedReply("SEGUNDA"));
  assert.equal(await segunda, true);
  assert.equal(tracker.pendingCount(), 0);
  assert.deepEqual(harness.messages().map((message) => message.text), ["SEGUNDA"]);
});

test("espera compartilhada (adaptador IMOB): reivindicação (claim) assíncrona também é espera, mesmo sem ser consulta textual", async () => {
  const gate = deferred<{ ok: true; claimed: false; data: null }>();
  const tracker = createPendingWorkTracker(() => "c");
  const harness = frontDoorHarness(async () => archivedReply("x"), { current: 0 }, false, { trackPending: tracker.track }, () => gate.promise);
  const pending = harness.forwardToImob("reivindicação", { claim: true });
  assert.equal(tracker.pendingCount(), 1, "a reivindicação em andamento conta como trabalho pendente");
  gate.resolve({ ok: true, claimed: false, data: null });
  assert.equal(await pending, false, "claim não reivindicado");
  assert.equal(tracker.pendingCount(), 0);
});

test("espera compartilhada (adaptador IMOB): submissão de formulário assíncrona é espera e termina com a resposta", async () => {
  const gate = deferred<void>();
  let count = 0;
  const tracker = createPendingWorkTracker(() => "f");
  const harness = frontDoorHarness(async () => {
    if (++count === 1) return { ok: true, data: proposalTurn() };
    await gate.promise;
    return { ok: true, data: { ...proposalTurn(), mode: "execute" } };
  }, { current: 0 }, false, { trackPending: tracker.track });
  await harness.forwardToImob("gerar proposta");
  assert.equal(tracker.pendingCount(), 0, "sem pendência depois da primeira resposta");
  const message = harness.messages()[0];
  harness.fill(message);
  const pending = harness.structuredForms.handleStructuredFormAction(message, "submit");
  assert.ok(tracker.pendingCount() >= 1, "o envio do formulário está pendente enquanto aguarda o servidor");
  gate.resolve();
  await pending;
  assert.equal(tracker.pendingCount(), 0, "terminou a ação, terminou a espera");
});

test("espera compartilhada (adaptador IMOB): sem trackPending o adaptador funciona igual", async () => {
  const harness = frontDoorHarness(async () => archivedReply("Encontrei 1 imóvel(is) arquivado(s)."));
  assert.equal(await harness.forwardToImob("comum"), true);
});

const propertyDraftMessage = (): StructuredMessage => ({ id: "property-form", role: "assistant", text: "Preencha o cadastro.",
  thread: { id: "property-thread", label: "Captação" }, form: buildPropertyCreateForm({ propertyType: "apartamento", goal: "locacao", city: "Balneário Camboriú" }),
  conversationState: resolveImobTurn({ message: "Cadastrar imóvel", access }).conversationState as never });
const interpretedProperty = (message: string, changes: unknown[] = [], extra = {}) => JSON.stringify({ intent: "continue", confidence: 0.96, changes, ...extra });
function propertyHarness(interpret: (request: any) => Promise<string> = async ({ message }) => interpretedProperty(message), transport: Parameters<typeof frontDoorHarness>[3] = {}) {
  const harness = frontDoorHarness(async (body) => {
    assert.equal(body.intake, "property_draft", "continuidade passa somente pelo intake consultivo, nunca pelo resolvedor operacional");
    const propertyCapture = await interpretImobPropertyCapture(body.propertyCapture!, { interpret: async () => interpret(body.propertyCapture), scope: { tenantId: "test-tenant", workspaceId: "test-workspace", userId: "test-user" }, timeoutMs: 100 });
    return { ok: true, data: { mode: "consult", action: "property.draft.intake", propertyCapture, threadLabel: "Captação", presentation: { text: propertyCapture.content }, conversationState: {} as never } };
  }, { current: 0 }, false, transport);
  const form = propertyDraftMessage();
  harness.setMessages([form]);
  harness.raw.setFormValuesByMessageId({ [form.id]: Object.fromEntries(form.form!.fields.map((field) => [field.name, String(field.value ?? "")])) });
  let revision = 0;
  (harness.imobForms as any).getFormRevision = () => revision;
  const edit = (patch: Record<string, string>) => { revision += 1; harness.raw.setFormValuesByMessageId((previous: any) => ({ ...previous, [form.id]: { ...previous[form.id], ...patch } })); };
  return { ...harness, form, edit };
}

test("cadastro pendente: reprodução e mensagem mista vão ao intake antes do jurídico, propõem e só aplicam após confirmação contextual, sem escrita", async (t) => {
  const fetches: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: any) => { fetches.push(String(input)); throw new Error("nenhuma rede permitida"); });
  const message = "Esse imóvel tem dois quartos e uma vaga. O que mais preciso informar?";
  const harness = propertyHarness(async ({ pendingProposal }) => pendingProposal
    ? interpretedProperty("", [], { intent: "confirm_changes", proposalRef: pendingProposal.ref }) : interpretedProperty(message, [
    { field: "bedrooms", value: "2", evidence: "dois quartos", correction: false },
    { field: "garageSpots", value: "1", evidence: "uma vaga", correction: false },
  ]), { getPropertyHistory: () => [{ role: "user", text: "Quero cadastrar um apartamento para locação em Balneário Camboriú." }] });
  harness.edit({ neighborhood: "Centro", ownerId: "owner-manual", documentType: "documento" });
  harness.raw.setFormErrorsByMessageId({ [harness.form.id]: { bedrooms: "Use só números", address: "Informe o endereço" } });
  const decision = await resolveLauncherTurnDecision({ input: message, trimmedInput: message, routeIntent: detectLauncherRouteIntent(message, false),
    proposalMode: false, isUnifiedEiah: true, eiahMode: "help", agentProfile: null, catalogAgents: [], intentUnknown: true, confidence: 0,
    imobOperationalContinuation: { propertyCaptureContext: harness.getPropertyCaptureContext(), available: true, consume: harness.consumeOperationalTurn },
  });
  assert.equal(decision?.turnConsumed, true);
  assert.equal(decision?.shouldCreateRun, false);
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].propertyCapture?.draft.neighborhood, "Centro");
  assert.equal(harness.calls[0].propertyCapture?.history.length, 1);
  assert.equal("ownerId" in harness.calls[0].propertyCapture!.draft, false);
  assert.equal("documentType" in harness.calls[0].propertyCapture!.draft, false);
  assert.equal(harness.getValues()[harness.form.id].bedrooms, "");
  assert.equal(harness.getValues()[harness.form.id].garageSpots, "");
  assert.deepEqual(harness.getErrors()[harness.form.id], { bedrooms: "Use só números", address: "Informe o endereço" });
  const proposal = harness.messages()[0].propertyCaptureProposal;
  assert.ok(proposal);
  const proposed: any = toLauncherMessage(harness.messages().at(-1)!);
  assert.equal(resolveSnapshotInputPlaceholder(proposed.presentationSnapshot), propertyPolicy.confirmationPlaceholder);
  assert.deepEqual(resolveSnapshotQuickReplies(proposed.presentationSnapshot), [propertyPolicy.confirmReply, propertyPolicy.rejectReply, propertyPolicy.questionReply]);
  await harness.consumeOperationalTurn("continue", "Pode colocar os dois dados que você propôs.");
  assert.equal(harness.getValues()[harness.form.id].bedrooms, "2");
  assert.equal(harness.getValues()[harness.form.id].garageSpots, "1");
  assert.equal(harness.messages()[0].propertyCaptureProposal, null);
  assert.match(harness.messages().at(-1)!.text, /ainda não foi salvo/);
  assert.equal(harness.getValues()[harness.form.id].city, "Balneário Camboriú");
  assert.equal(harness.getValues()[harness.form.id].ownerId, "owner-manual");
  assert.deepEqual(harness.getErrors()[harness.form.id], { address: "Informe o endereço" }, "limpa apenas o erro do campo atualizado");
  assert.equal(harness.messages().filter((item) => item.form).length, 1);
  assert.match(harness.messages().at(-1)!.text, /Endereço/);
  assert.doesNotMatch(harness.messages().at(-1)!.text, /jurídico/);
  assert.deepEqual(fetches, []);
});

test("cadastro: perguntas e correções preservam estado, campos manuais e alterações anteriores", async () => {
  const harness = propertyHarness(async ({ message, pendingProposal }) => pendingProposal ? interpretedProperty("", [], { intent: "confirm_changes", proposalRef: pendingProposal.ref }) : interpretedProperty(message, message.startsWith("Corrigindo") ? [
    { field: "city", value: "Itajaí", evidence: message, correction: true },
  ] : []));
  harness.edit({ bedrooms: "3", garageSpots: "2", address: "Rua Manual, 500" });
  const state = harness.getConversationState();
  await harness.consumeOperationalTurn("continue", "Proprietário é obrigatório?");
  assert.equal(harness.getPropertyCaptureContext(), "active");
  assert.deepEqual(harness.getConversationState(), state);
  await harness.consumeOperationalTurn("continue", "Corrigindo: a cidade é Itajaí.");
  assert.equal(harness.getValues()[harness.form.id].city, "Balneário Camboriú");
  assert.ok(harness.messages()[0].propertyCaptureProposal);
  await harness.consumeOperationalTurn("continue", "Sim, troque só a cidade como proposto.");
  assert.equal(harness.getValues()[harness.form.id].city, "Itajaí");
  assert.equal(harness.getValues()[harness.form.id].address, "Rua Manual, 500");
  assert.equal(harness.getValues()[harness.form.id].bedrooms, "3");
  assert.equal(harness.calls[1].propertyCapture?.draft.garageSpots, "2");
  assert.equal(harness.messages().filter((item) => item.form).length, 1);
});

test("cadastro: conflito ou ambiguidade não aplicam mudanças silenciosas e mantêm formulário e ações", async () => {
  for (const extra of [{ intent: "clarify", question: "A qual imóvel você se refere?" }, {}]) {
    const harness = propertyHarness(async ({ message }) => interpretedProperty(message, [
      { field: "city", value: "Itajaí", evidence: "Itajaí", correction: false },
    ], extra));
    const before = JSON.stringify(harness.getValues());
    await harness.consumeOperationalTurn("continue", "A vaga daquele em Itajaí");
    assert.equal(JSON.stringify(harness.getValues()), before);
    assert.equal(harness.getPropertyCaptureContext(), "active");
    assert.deepEqual(harness.messages()[0].form?.actions, harness.form.form?.actions);
  }
});

test("cadastro: mudança explícita pausa e retoma o mesmo rascunho; snapshots resolvem placeholder e sugestões", async () => {
  const harness = propertyHarness(async ({ message, contextState }) => interpretedProperty(message, [], { intent: contextState === "paused" ? "resume" : "change_subject" }));
  harness.edit({ bedrooms: "4" });
  const first: any = toLauncherMessage(harness.form);
  assert.equal(resolveSnapshotInputPlaceholder(first.presentationSnapshot), propertyPolicy.placeholder);
  assert.deepEqual(resolveSnapshotQuickReplies(first.presentationSnapshot), [propertyPolicy.questionReply, propertyPolicy.pauseReply]);
  await harness.consumeOperationalTurn("continue", "Vamos deixar esse rascunho e conversar sobre outra coisa.");
  assert.equal(harness.getPropertyCaptureContext(), "paused");
  const paused: any = toLauncherMessage(harness.messages().at(-1)!);
  assert.deepEqual(resolveSnapshotQuickReplies(paused.presentationSnapshot), [propertyPolicy.resumeReply]);
  assert.equal(resolveSnapshotInputPlaceholder(paused.presentationSnapshot), propertyPolicy.pausedPlaceholder);
  await harness.consumeOperationalTurn("continue", "Vamos voltar àquele apartamento que estávamos cadastrando.");
  assert.equal(harness.getPropertyCaptureContext(), "active");
  assert.equal(harness.getValues()[harness.form.id].bedrooms, "4");
  assert.equal(harness.calls.length, 2, "pausa e retomada semânticas passam pelo mesmo intake");
  assert.equal(harness.messages().filter((item) => item.form).length, 1);
});

test("cadastro: retorno após edição manual, inclusive apagar e redigitar o mesmo valor, não altera o rascunho", async () => {
  for (const editAgain of [false, true]) {
    let finish!: (value: string) => void;
    const harness = propertyHarness(() => new Promise((resolve) => { finish = resolve; }));
    let revision = 0;
    (harness.imobForms as any).getFormRevision = () => revision;
    const pending = harness.consumeOperationalTurn("continue", "Ele tem dois quartos.");
    harness.edit({ bedrooms: "3" }); revision += 1;
    if (editAgain) { harness.edit({ bedrooms: "" }); revision += 1; }
    finish(interpretedProperty("", [{ field: "bedrooms", value: "2", evidence: "dois quartos", correction: false }]));
    await pending;
    assert.equal(harness.getValues()[harness.form.id].bedrooms, editAgain ? "" : "3");
    assert.match(harness.messages().at(-1)!.text, /editou o formulário/);
  }
});

test("cadastro: troca de usuário, sessão, workspace, tenant, domínio, conversa, formulário ou turno descarta resposta tardia", async () => {
  const original = getSession();
  try {
    for (const kind of ["userId", "token", "tenantId", "workspaceId", "activeDomain", "conversation", "form", "thread", "case", "turn"] as const) {
      let finish!: (value: string) => void;
      let modelCalls = 0;
      const harness = propertyHarness(() => ++modelCalls === 1 ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(interpretedProperty("", [], { intent: "pause" })));
      const pending = harness.consumeOperationalTurn("continue", "Ele tem dois quartos.");
      const reply = interpretedProperty("", [{ field: "bedrooms", value: "2", evidence: "dois quartos", correction: false }]);
      if (kind === "conversation") harness.conversationGenerationRef.current += 1;
      else if (kind === "form") harness.setMessages([{ ...harness.form, id: "new-form" }]);
      else if (kind === "thread") harness.setMessages([{ ...harness.form, thread: { id: "new-thread", label: "Outro" } }]);
      else if (kind === "case") harness.setMessages([{ ...harness.form, caseContext: { caseId: "new-case" } as never }]);
      else if (kind === "turn") await harness.consumeOperationalTurn("continue", propertyPolicy.pauseReply);
      else updateSession({ [kind]: kind === "activeDomain" ? "logistica" : `new-${kind}` });
      const count = harness.messages().length;
      finish(reply);
      await pending;
      assert.equal(harness.messages().length, count, kind);
      assert.equal(harness.getValues()[harness.form.id].bedrooms, "", kind);
      updateSession(original);
    }
  } finally { updateSession(original); }
});

test("cadastro: falhas, timeout do cliente e payload inválido encerram espera e permitem nova tentativa", async () => {
  const tracker = createPendingWorkTracker(() => "property-scope");
  let mode = "timeout";
  const harness = frontDoorHarness(async () => {
    if (mode === "timeout") return new Promise(() => {});
    if (mode === "error") throw new Error("network unavailable");
    return { ok: true, data: { propertyCapture: { outcome: "updated", patch: { ownerId: "inventado" }, content: "errado" } } as any };
  }, { current: 0 }, false, { trackPending: tracker.track, propertyIntakeTimeoutMs: 5 });
  const form = propertyDraftMessage();
  harness.setMessages([form]);
  harness.raw.setFormValuesByMessageId({ [form.id]: { city: "Balneário Camboriú" } });
  for (mode of ["timeout", "error", "invalid"]) {
    const pending = harness.consumeOperationalTurn("continue", "O que falta?");
    assert.ok(tracker.pendingCount() > 0);
    await pending;
    assert.equal(tracker.pendingCount(), 0);
    assert.equal(harness.getPropertyCaptureContext(), "active");
    assert.deepEqual(harness.getValues()[form.id], { city: "Balneário Camboriú" });
    assert.equal(harness.messages().at(-1)!.text, propertyPolicy[mode === "error" ? "unavailable" : mode === "timeout" ? "timeout" : "invalid"]);
    const message: any = toLauncherMessage(harness.messages().at(-1)!);
    assert.equal(resolveSnapshotInputPlaceholder(message.presentationSnapshot), propertyPolicy.placeholder);
  }
});


test("cadastro: falha tipada do provider encerra espera e preserva formulário, proposta e contexto IMOB sem escrita", async (t) => {
  const tracker = createPendingWorkTracker(() => "property-failure-scope");
  const network: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: any) => { network.push(String(input)); throw new Error("nenhuma escrita ou rede permitida"); });
  let fail = false;
  let reject!: (error: Error) => void;
  const delayed = new Promise<string>((_, no) => { reject = no; });
  const harness = propertyHarness(async () => fail ? delayed : interpretedProperty("", [
    { field: "bedrooms", value: "2", evidence: "dois quartos", correction: false },
    { field: "garageSpots", value: "1", evidence: "uma vaga", correction: false },
  ]), { trackPending: tracker.track });
  harness.edit({ address: "Rua Sintética", ownerId: "synthetic-owner" });
  await harness.consumeOperationalTurn("continue", "São dois quartos e uma vaga.");
  const proposal = structuredClone(harness.messages().find((message) => message.id === harness.form.id)!.propertyCaptureProposal);
  assert.ok(proposal);
  const values = structuredClone(harness.getValues());
  fail = true;
  const pending = harness.consumeOperationalTurn("continue", "Pode aplicar a proposta?");
  assert.ok(tracker.pendingCount() > 0);
  reject(new LLMProviderError({ provider: "openai", model: "gpt-4.1", code: "credit_balance_exhausted", providerType: "insufficient_quota", httpStatus: 429 }));
  assert.equal(await pending, true, "turno consumido no IMOB; não libera roteamento para outro domínio");
  assert.equal(tracker.pendingCount(), 0);
  assert.deepEqual(harness.getValues(), values);
  assert.deepEqual(harness.messages().find((message) => message.id === harness.form.id)!.propertyCaptureProposal, proposal);
  assert.equal(harness.getPropertyCaptureContext(), "active");
  assert.equal(harness.messages().at(-1)!.text, propertyPolicy.unavailable);
  assert.equal(harness.messages().find((message) => message.id === harness.form.id)!.form?.submitTarget, harness.form.form?.submitTarget);
  assert.deepEqual(network, [], "nenhum save, run ou chamada real");
  assert.equal(resolveSnapshotInputPlaceholder(toLauncherMessage(harness.messages().at(-1)!).presentationSnapshot), propertyPolicy.confirmationPlaceholder);
});

test("cadastro guiado: dúvida e recusa preservam campos; informações distribuídas criam nova proposta completa", async () => {
  let step = "propose";
  const harness = propertyHarness(async ({ message, pendingProposal }) => {
    if (step === "question") return interpretedProperty(message, [], { topics: ["ownerId"] });
    if (step === "reject") return interpretedProperty(message, [], { intent: "reject_changes" });
    if (step === "ambiguous") return interpretedProperty(message, [], { intent: "clarify", question: "Deseja incluir os dois dados ou revisar algum deles?" });
    return interpretedProperty(message, [step === "more"
      ? { field: "garageSpots", value: "1", evidence: message, correction: false }
      : { field: "bedrooms", value: "2", evidence: message, correction: false }]);
  });
  const before = JSON.stringify(harness.getValues());
  await harness.consumeOperationalTurn("continue", "Ele possui dois dormitórios.");
  const first = harness.messages()[0].propertyCaptureProposal!;
  step = "question"; await harness.consumeOperationalTurn("continue", "Preciso informar o proprietário agora?");
  assert.equal(harness.messages()[0].propertyCaptureProposal?.ref, first.ref);
  assert.match(harness.messages().at(-1)!.text, /Proprietário: opcional/);
  step = "ambiguous"; await harness.consumeOperationalTurn("continue", "Talvez, deixa eu ver.");
  assert.equal(harness.messages()[0].propertyCaptureProposal?.ref, first.ref);
  step = "more"; await harness.consumeOperationalTurn("continue", "E também tem uma vaga.");
  const next = harness.messages()[0].propertyCaptureProposal!;
  assert.notEqual(next.ref, first.ref); assert.deepEqual(next.changes, { bedrooms: "2", garageSpots: "1" });
  assert.equal(JSON.stringify(harness.getValues()), before);
  step = "reject"; await harness.consumeOperationalTurn("continue", "Prefiro não incluir essas informações agora.");
  assert.equal(harness.messages()[0].propertyCaptureProposal, null);
  assert.equal(JSON.stringify(harness.getValues()), before); assert.equal(harness.messages().filter((m) => m.form).length, 1);
});

test("cadastro guiado: confirmação após edição manual descarta proposta inteira sem aplicar subconjunto", async () => {
  const harness = propertyHarness(async ({ message, pendingProposal }) => pendingProposal
    ? interpretedProperty(message, [], { intent: "confirm_changes", proposalRef: pendingProposal.ref })
    : interpretedProperty(message, [{ field: "bedrooms", value: "2", evidence: message, correction: false }, { field: "garageSpots", value: "1", evidence: message, correction: false }]));
  await harness.consumeOperationalTurn("continue", "São dois quartos e uma vaga.");
  harness.edit({ bedrooms: "4" });
  await harness.consumeOperationalTurn("continue", "Pode aplicar o que propôs.");
  assert.equal(harness.getValues()[harness.form.id].bedrooms, "4");
  assert.equal(harness.getValues()[harness.form.id].garageSpots, "");
  assert.equal(harness.messages()[0].propertyCaptureProposal, null);
  assert.match(harness.messages().at(-1)!.text, /Não há uma proposta vigente/);
});

test("cadastro guiado: resposta de confirmação tardia não altera conversa ou formulário de outro contexto", async () => {
  let finish!: (value: string) => void;
  let ref = "";
  const harness = propertyHarness(async ({ message, pendingProposal }) => {
    if (pendingProposal) { ref = pendingProposal.ref; return new Promise((resolve) => { finish = resolve; }); }
    return interpretedProperty(message, [{ field: "bedrooms", value: "2", evidence: message, correction: false }]);
  });
  await harness.consumeOperationalTurn("continue", "Esse tem dois quartos.");
  const pending = harness.consumeOperationalTurn("continue", "Pode incluir os quartos.");
  harness.conversationGenerationRef.current += 1;
  const count = harness.messages().length;
  finish(interpretedProperty("", [], { intent: "confirm_changes", proposalRef: ref }));
  await pending;
  assert.equal(harness.getValues()[harness.form.id].bedrooms, ""); assert.equal(harness.messages().length, count);
});

test("cadastro guiado: formulário pausado interpreta retomada livre e só libera tema diferente após intake", async () => {
  let intent = "pause";
  const harness = propertyHarness(async ({ message }) => interpretedProperty(message, [], { intent }));
  await harness.consumeOperationalTurn("continue", "Deixe isso para depois.");
  intent = "change_subject";
  const other = "Quero falar de outro assunto agora.";
  const released = await harness.consumeOperationalTurn("continue", other);
  assert.equal(released, false); assert.equal(harness.getPropertyCaptureContext(), "paused");
  intent = "resume";
  const input = "Vamos seguir preenchendo aquele apartamento?";
  const decision = await resolveLauncherTurnDecision({ input, trimmedInput: input, routeIntent: "help", proposalMode: false,
    isUnifiedEiah: true, eiahMode: "help", agentProfile: null, catalogAgents: [], intentUnknown: true, confidence: 0,
    imobOperationalContinuation: { propertyCaptureContext: "paused", available: true, consume: harness.consumeOperationalTurn } });
  assert.equal(decision?.turnConsumed, true); assert.equal(harness.getPropertyCaptureContext(), "active");
  assert.equal(harness.calls.length, 3);
});

test("cadastro guiado: adaptador rejeita confirmação parcial, ampliada ou de proposta substituída", async () => {
  for (const invalid of ["partial", "extra", "old_ref"]) {
    const harness = frontDoorHarness(async ({ propertyCapture }) => {
      assert.ok(propertyCapture);
      if (!propertyCapture.pendingProposal) {
        const result = await interpretImobPropertyCapture(propertyCapture, {
          scope: { tenantId: "test-tenant", workspaceId: "test-workspace", userId: "test-user" },
          interpret: async () => interpretedProperty("", [
            { field: "bedrooms", value: "2", evidence: propertyCapture.message, correction: false },
            { field: "garageSpots", value: "1", evidence: propertyCapture.message, correction: false },
          ]),
        });
        return { ok: true, data: { propertyCapture: result } as ImobResolveTurnResponse };
      }
      const proposal = propertyCapture.pendingProposal;
      return { ok: true, data: { propertyCapture: { outcome: "updated", content: "Aplicado.", proposal: null,
        confirmedProposalRef: invalid === "old_ref" ? "previous-proposal" : proposal.ref,
        patch: invalid === "partial" ? { bedrooms: "2" } : invalid === "extra" ? { ...proposal.changes, bathrooms: "3" } : proposal.changes,
      } } as ImobResolveTurnResponse };
    });
    const form = propertyDraftMessage();
    harness.setMessages([form]);
    harness.raw.setFormValuesByMessageId({ [form.id]: Object.fromEntries(form.form!.fields.map((field) => [field.name, String(field.value ?? "")])) });
    const before = JSON.stringify(harness.getValues());
    await harness.consumeOperationalTurn("continue", "Dois quartos e uma vaga.");
    const proposal = harness.messages()[0].propertyCaptureProposal!;
    assert.ok(proposal);
    await harness.consumeOperationalTurn("continue", "Pode aplicar os dois dados.");
    assert.equal(JSON.stringify(harness.getValues()), before, invalid);
    assert.equal(harness.messages()[0].propertyCaptureProposal?.ref, proposal.ref);
    assert.equal(harness.messages().at(-1)!.text, propertyPolicy.invalid);
  }
});

test("cadastro guiado: edição manual durante confirmação descarta tudo, inclusive após desfazer a edição", async () => {
  for (const revert of [false, true]) {
    let finish!: (value: string) => void;
    let ref = "";
    const harness = propertyHarness(async ({ message, pendingProposal }) => {
      if (pendingProposal) { ref = pendingProposal.ref; return new Promise((resolve) => { finish = resolve; }); }
      return interpretedProperty(message, [
        { field: "bedrooms", value: "2", evidence: message, correction: false },
        { field: "garageSpots", value: "1", evidence: message, correction: false },
      ]);
    });
    await harness.consumeOperationalTurn("continue", "Dois quartos e uma vaga.");
    const pending = harness.consumeOperationalTurn("continue", "Quero aplicar essas duas inclusões.");
    harness.edit({ bedrooms: "4" });
    if (revert) harness.edit({ bedrooms: "" });
    finish(interpretedProperty("", [], { intent: "confirm_changes", proposalRef: ref }));
    await pending;
    assert.equal(harness.getValues()[harness.form.id].bedrooms, revert ? "" : "4");
    assert.equal(harness.getValues()[harness.form.id].garageSpots, "");
    assert.equal(harness.messages()[0].propertyCaptureProposal, null);
    assert.match(harness.messages().at(-1)!.text, /descartei a resposta e a proposta anteriores por inteiro/);
  }
});

test("cadastro guiado: correção sem diferenças remove proposta e impede reaplicar a versão anterior", async () => {
  let step = "propose";
  let oldRef = "";
  const harness = propertyHarness(async ({ message, pendingProposal }) => {
    if (step === "confirm") return interpretedProperty(message, [], { intent: "confirm_changes", proposalRef: oldRef });
    if (pendingProposal) oldRef = pendingProposal.ref;
    return interpretedProperty(message, [
      { field: "bedrooms", value: step === "correct" ? "" : "2", evidence: message, correction: step === "correct" },
    ]);
  });
  const before = JSON.stringify(harness.getValues());
  await harness.consumeOperationalTurn("continue", "Ele tem dois quartos.");
  assert.ok(harness.messages()[0].propertyCaptureProposal);
  step = "correct";
  await harness.consumeOperationalTurn("continue", "Corrigindo: deixe quartos vazio como estava.");
  assert.equal(harness.messages()[0].propertyCaptureProposal, null);
  assert.equal(JSON.stringify(harness.getValues()), before);
  step = "confirm";
  await harness.consumeOperationalTurn("continue", "Pode aplicar.");
  assert.equal(JSON.stringify(harness.getValues()), before);
  assert.equal(harness.messages()[0].propertyCaptureProposal, null);
  assert.match(harness.messages().at(-1)!.text, /Não há uma proposta vigente/);
});

import { IMOB_PROPERTY_GUIDED_POLICY as guidedPolicy } from "@eiah/contracts";
import { visiblePropertyCaptureForm } from "@/pages/app/imob/propertyCreateForm";

function guidedFrontDoorFixture(interpret: () => Promise<string> = async () => { throw new Error("unexpected model"); }) {
  const server = guidedPropertyFixture();
  const harness = frontDoorHarness(async (body) => {
    assert.equal(body.intake, "property_draft"); assert.ok(body.propertyCapture?.guided);
    return { ok: true, data: await server.run(body.propertyCapture, interpret) };
  }, { current: 0 }, true);
  return { ...harness, server, current: () => harness.messages().find((message) => Boolean(message.form && message.propertyGuided))! };
}

test("coleta guiada v1 Front Door: abertura determinística oculta formulário completo; seletor aplica somente o campo", async () => {
  const h = guidedFrontDoorFixture();
  const decision = await sendFrontDoorTurn(h, guidedPolicy.startReply);
  assert.equal(decision?.kind, "imob_operational_continuation"); assert.equal(decision?.shouldCreateRun, false);
  assert.equal(h.server.control.transports, 0); assert.equal(h.calls[0].propertyCapture?.guided?.action, "start");
  assert.equal(visiblePropertyCaptureForm(h.current()), undefined);
  const opened = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: h.current(), frontDoor: h, isLast: true }));
  assert.doesNotMatch(opened, /imob-structured-form|<button[^>]*>Salvar cadastro|type="file"/);
  await h.consumeOperationalTurn("continue", guidedPolicy.collectReply);
  assert.deepEqual(visiblePropertyCaptureForm(h.current())?.fields.map((field) => field.name), ["propertyType"]);
  const count = h.calls.length;
  h.structuredForms.handleSelectChange(h.current(), "propertyType", "apartamento");
  for (let wait = 0; wait < 30 && (h.calls.length === count || h.current().propertyGuided?.currentField === "propertyType"); wait++) await tick();
  assert.deepEqual(h.getValues()[h.current().id], { propertyType: "apartamento" });
  assert.equal(h.current().propertyGuided?.currentField, "goal"); assert.equal(h.server.control.transports, 0);
  assert.equal(h.calls[h.calls.length - 1]?.propertyCapture?.guided?.action, "set");
});

test("coleta guiada v1 Front Door: IA propõe 2/1, sim contextual aplica uma vez e continua sem IA", async () => {
  const h = guidedFrontDoorFixture(async () => interpretedProperty("São dois quartos e uma vaga", [
    { field: "bedrooms", value: "2", evidence: "dois quartos", correction: false }, { field: "garageSpots", value: "1", evidence: "uma vaga", correction: false },
  ]));
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  await h.consumeOperationalTurn("continue", "São dois quartos e uma vaga");
  const id = h.current().id;
  assert.equal(h.getValues()[id]?.bedrooms, undefined);
  assert.deepEqual(h.current().propertyCaptureProposal?.changes, { bedrooms: "2", garageSpots: "1" });
  await h.consumeOperationalTurn("continue", "sim");
  assert.equal(h.getValues()[id].bedrooms, "2"); assert.equal(h.getValues()[id].garageSpots, "1");
  await h.consumeOperationalTurn("continue", propertyPolicy.confirmReply);
  assert.equal(h.server.control.transports, 1); assert.equal(h.current().propertyCaptureProposal, null);
  await h.structuredForms.focusPropertyField(h.current(), "garageSpots");
  await h.consumeOperationalTurn("continue", "0");
  assert.equal(h.getValues()[id].garageSpots, "0"); assert.equal(h.server.control.transports, 1);
});

test("coleta guiada v1 Front Door: revisão reutiliza formulário, bloqueia obrigatórios e save explícito não faz intake de unidades", async (t) => {
  const h = guidedFrontDoorFixture(); const api = mockImobApi(t);
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  await h.consumeOperationalTurn("continue", guidedPolicy.reviewReply);
  assert.ok(visiblePropertyCaptureForm(h.current())?.fields.some((field) => field.name === "address"));
  assert.equal(visiblePropertyCaptureForm(h.current())?.actions?.find((item) => item.id === "submit")?.label, "Salvar cadastro");
  await h.structuredForms.handleStructuredFormAction(h.current(), "submit");
  assert.ok(h.getErrors()[h.current().id]?.propertyType); assert.equal(api.posts("/imob/properties").length, 0);
  h.raw.setFormValuesByMessageId({ [h.current().id]: { propertyType: "apartamento", city: "Joinville", address: "Rua Sintética, 123", unitLabel: "Apartamento do fundo" } });
  const before = h.calls.length;
  await h.structuredForms.handleStructuredFormAction(h.current(), "submit");
  assert.equal(api.posts("/imob/properties").length, 1);
  assert.equal(h.calls.length, before); assert.equal(h.server.control.transports, 0);
  assert.ok(api.posts("/imob/properties")[0].body.metadata.propertyCaptureSessionRef);
});

test("coleta guiada v1 Front Door: snapshot na mesma aba preserva valores/pulados, mas cancelamento do servidor vence reload", async () => {
  const h = guidedFrontDoorFixture(); await sendFrontDoorTurn(h, guidedPolicy.startReply);
  await h.consumeOperationalTurn("continue", guidedPolicy.collectReply);
  await h.consumeOperationalTurn("continue", "Apartamento");
  await h.consumeOperationalTurn("continue", guidedPolicy.skipReply);
  await h.consumeOperationalTurn("continue", propertyPolicy.pauseReply);
  const snapshot = JSON.parse(JSON.stringify(h.messages())) as StructuredMessage[];
  const saved = snapshot.find((message) => message.form && message.propertyGuided)!;
  assert.equal(saved.form!.fields.find((field) => field.name === "propertyType")?.value, "apartamento");
  assert.ok(saved.propertyGuided!.skipped.includes("goal"));
  const serverSession = [...h.server.events.values()][0].metadata;
  await h.server.run({ message: "cancel", operation: "property.create", step: "editing_form", draft: { propertyType: "apartamento" },
    origin: saved.propertyCaptureOrigin, history: [], guided: { action: "cancel", sessionRef: serverSession.sessionRef, revision: serverSession.revision } });
  h.setMessages(snapshot);
  await h.consumeOperationalTurn("continue", propertyPolicy.resumeReply);
  assert.equal(h.current(), undefined);
  assert.equal([...h.server.events.values()][0].metadata.status, "cancelled"); assert.equal(h.server.control.transports, 0);
});


test("coleta guiada v1 Front Door: abertura com resultado desconhecido termina espera e retoma a mesma referência", async () => {
  const server = guidedPropertyFixture(); let calls = 0;
  const h = frontDoorHarness(async (body) => {
    calls++;
    const response = { ok: true as const, data: await server.run(body.propertyCapture!) };
    return calls === 1 ? new Promise<Awaited<ReturnType<typeof apiResolveImobTurn>>>(() => {}) : response;
  }, { current: 0 }, true, { propertyIntakeTimeoutMs: 5 });
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  assert.match(h.messages()[h.messages().length - 1]!.text, /Não consegui confirmar/);
  const origin = h.messages()[h.messages().length - 1]!.propertyCaptureOrigin;
  assert.ok(origin); assert.equal(server.events.size, 1);
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  const form = h.messages().find((message) => message.form && message.propertyGuided)!;
  assert.ok(form); assert.deepEqual(form.propertyCaptureOrigin, origin);
  assert.equal(server.events.size, 1); assert.equal(server.control.transports, 0);
});


test("coleta guiada v1 Front Door: pausa libera outro assunto sem IA e retoma o mesmo consumo", async () => {
  const h = guidedFrontDoorFixture(); await sendFrontDoorTurn(h, guidedPolicy.startReply);
  await h.consumeOperationalTurn("continue", guidedPolicy.collectReply);
  await h.consumeOperationalTurn("continue", propertyPolicy.pauseReply);
  const session = h.current().propertyGuided!.sessionRef, before = h.calls.length;
  assert.equal(await h.consumeOperationalTurn("continue", "Como criar um run?"), false);
  assert.equal(h.calls.length, before);
  await h.consumeOperationalTurn("continue", propertyPolicy.resumeReply);
  assert.equal(h.current().propertyGuided!.sessionRef, session);
  assert.equal(h.current().propertyGuided!.interpretation, "declined"); assert.equal(h.server.control.transports, 0);
});

test("coleta guiada v1 Front Door: efeito real espelha edição/revisão no snapshot e hook restaura valores sem renovar consumo", async () => {
  const h = guidedFrontDoorFixture(async () => interpretedProperty("dois quartos", [{ field: "bedrooms", value: "2", evidence: "dois quartos", correction: false }]));
  await sendFrontDoorTurn(h, guidedPolicy.startReply); await h.consumeOperationalTurn("continue", "dois quartos");
  const current = h.current(); assert.ok(current.propertyCaptureProposal);
  let messages = h.messages().map((message) => ({ id: message.id, role: message.role, content: message.text, imobStructured: structuredClone(message) }));
  const source = ts.createSourceFile("useImobFrontDoorForms.ts", readFileSync(new URL("./useImobFrontDoorForms.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  let callback: ts.Expression | undefined;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "React.useEffect"
      && node.arguments[0].getText(source).includes("const local = imobForms.formValuesByMessageId")) callback = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(source); assert.ok(callback);
  const env = { imobForms: { formValuesByMessageId: { [current.id]: { city: "Cidade corrigida", bedrooms: "0" } }, getFormRevision: () => 17 },
    setMessages: (update: (value: typeof messages) => typeof messages) => { messages = update(messages); } };
  const effect = new Function("env", `with (env) { ${ts.transpileModule(`return (${callback.getText(source)});`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText} }`)(env);
  effect();
  const saved = messages.find((message) => message.id === current.id)!.imobStructured;
  assert.equal(saved.propertyCaptureOrigin?.draftVersion, 17); assert.equal(saved.propertyCaptureProposal, null);
  assert.equal(saved.propertyGuided?.interpretation, "consumed");
  const restored = JSON.parse(JSON.stringify(messages));
  let values: Record<string, string> | undefined;
  function Reloaded() {
    const adapter = useImobFrontDoorForms({ messages: restored, setMessages: () => undefined, getConversationGeneration: () => 0 });
    values = adapter.imobForms.resolveFormValuesForMessage(restored.find((message: { id: string }) => message.id === current.id).imobStructured);
    return null;
  }
  renderToStaticMarkup(React.createElement(Reloaded));
  assert.equal(values?.city, "Cidade corrigida"); assert.equal(values?.bedrooms, "0");
  const serialized = JSON.stringify(messages); effect(); assert.equal(JSON.stringify(messages), serialized, "snapshot effect must be stable");
  assert.equal(h.server.control.transports, 1);
});

test("coleta guiada v1 abertura: repetição reutiliza origem e resposta atrasada não renova interpretação consumida", async () => {
  const server = guidedPropertyFixture();
  let release!: (value: Awaited<ReturnType<typeof apiResolveImobTurn>>) => void;
  let first = true;
  const h = frontDoorHarness(async (body) => {
    const response = { ok: true as const, data: await server.run(body.propertyCapture!, async () => interpretedProperty("dois quartos", [
      { field: "bedrooms", value: "2", evidence: "dois quartos", correction: false },
    ])) };
    if (first) { first = false; return new Promise((resolve) => { release = resolve; }); }
    return response;
  }, { current: 0 }, true);
  const old = sendFrontDoorTurn(h, guidedPolicy.startReply);
  for (let wait = 0; wait < 30 && !release; wait++) await tick();
  assert.ok(release);
  const oldReply = { ok: true as const, data: await server.run(h.calls[0].propertyCapture!) };
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  const form = h.messages().find((message) => message.form && message.propertyGuided)!;
  await h.consumeOperationalTurn("continue", "dois quartos");
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  assert.equal(h.messages().find((message) => message.id === form.id)?.propertyGuided?.interpretation, "consumed");
  release(oldReply); await old;
  assert.equal(h.messages().filter((message) => message.form).length, 1);
  assert.equal(h.messages().find((message) => message.id === form.id)?.propertyGuided?.interpretation, "consumed");
  assert.equal(server.events.size, 1); assert.equal(server.control.transports, 1);
  assert.equal(new Set(h.calls.filter((call) => call.propertyCapture?.guided?.action === "start").map((call) => call.propertyCapture?.origin?.formId)).size, 1);
});

test("coleta guiada v1 abertura: cancelar antes/depois da admissão impede resposta tardia de substituir cadastro mais recente", async () => {
  for (const beforeAdmission of [true, false]) {
    const server = guidedPropertyFixture();
    let release!: () => void;
    let first = true;
    const h = frontDoorHarness(async (body) => {
      if (first) {
        first = false;
        const initial = beforeAdmission ? null : await server.run(body.propertyCapture!);
        await new Promise<void>((resolve) => { release = resolve; });
        return { ok: true, data: initial ?? await server.run(body.propertyCapture!) };
      }
      return { ok: true, data: await server.run(body.propertyCapture!) };
    }, { current: 0 }, true);
    const old = sendFrontDoorTurn(h, guidedPolicy.startReply);
    for (let wait = 0; wait < 30 && !release; wait++) await tick();
    assert.ok(release); assert.equal(h.getPropertyCaptureContext(), "active");
    const originalOrigin = h.calls[0].propertyCapture!.origin!;
    await h.consumeOperationalTurn("continue", guidedPolicy.cancelReply);
    const ended = [...server.events.values()].find((event) => event.metadata.origin.formId === originalOrigin.formId);
    assert.equal(ended?.metadata.status, "cancelled");
    await sendFrontDoorTurn(h, guidedPolicy.startReply);
    const newer = h.messages().find((message) => message.form && message.propertyGuided)!;
    assert.ok(newer); assert.notEqual(newer.propertyCaptureOrigin?.formId, originalOrigin.formId);
    release(); await old;
    assert.equal(h.messages().filter((message) => message.form).length, 1);
    assert.equal(h.messages().find((message) => message.form)?.id, newer.id);
    assert.equal(server.events.size, 2); assert.equal(server.control.transports, 0);
    assert.equal([...server.events.values()].find((event) => event.metadata.origin.formId === originalOrigin.formId)?.metadata.status, "cancelled");
  }
});

// ── F-01/F-08: recuperação por 409 e entrada guiada × legada. Servidor = dublê em memória + implementação real de `openPropertyCapture`. ──
function activeCaptureFixture(options: { failCancel?: boolean; claim?: Parameters<typeof frontDoorHarness>[4] } = {}) {
  const server = guidedPropertyFixture();
  const lostOrigin = { formId: "lost-form", contextRef: "v1:lost", draftVersion: 0, threadId: "lost-thread", caseId: null };
  const harness = frontDoorHarness(async (body) => {
    const guided = body.propertyCapture?.guided;
    if (guided) {
      if (guided.action === "cancel" && guided.sessionRef && options.failCancel) throw new Error("synthetic network failure");
      // Mirrors the route: the engine's conflict (another origin while a capture is open) is the same 409 contract as the guard.
      try { return { ok: true, data: await server.run(body.propertyCapture!) }; }
      catch (error) {
        if (error instanceof PropertyCaptureActiveError) throw Object.assign(new Error("HTTP 409"), { status: 409, body: propertyCaptureActiveBody(error.open) });
        throw error;
      }
    }
    const open = await openPropertyCapture(server.prisma, server.scope, body.intake === "property_draft" || body.intake === "property_units");
    if (open) throw Object.assign(new Error("HTTP 409"), { status: 409, body: { ok: false, error: { code: "IMOB_PROPERTY_CAPTURE_ACTIVE", details: open } } });
    return { ok: true, data: proposalTurn() };
  }, { current: 0 }, true, {}, options.claim);
  const open = async () => (await server.run({ message: "start", operation: "property.create", step: "editing_form", draft: {}, origin: lostOrigin, history: [], guided: { action: "start" } })).propertyCapture.guided!.sessionRef!;
  const notice = () => harness.messages().find((message) => message.propertyRecovery);
  return { ...harness, server, open, notice };
}

test("F-01 Front Door: 409 mostra aviso com ação explícita, sem LLM, sem erro genérico e sem repetir a chamada", async () => {
  const h = activeCaptureFixture();
  const ref = await h.open();
  assert.equal(await h.forwardToImob("quero ver minha carteira"), false);
  assert.equal(h.calls.length, 1, "uma única chamada; nenhum retry automático");
  assert.equal(h.notice()?.propertyRecovery?.sessionRef, ref);
  assert.doesNotMatch(h.messages().map((message) => message.text).join("\n"), /Não consegui abrir o formulário/);
  assert.equal(h.notice()?.quickReplies?.[0].label, guidedPolicy.cancelReply);
  assert.equal(h.server.control.transports, 0);
  assert.equal(h.getPropertyCaptureContext(), "active");
  // Nada foi encerrado automaticamente.
  assert.equal([...h.server.events.values()][0].metadata.status, "active");
  // Segunda tentativa: um único aviso vivo (sem empilhar botões).
  await h.forwardToImob("e agora?");
  assert.equal(h.messages().filter((message) => message.propertyRecovery).length, 1);
  assert.equal(h.messages().filter((message) => message.quickReplies?.length).length, 1);
});

test("F-01 Front Door: a ação do aviso cancela exatamente a sessão nomeada, reflete o estado persistido e libera o usuário", async () => {
  const h = activeCaptureFixture();
  const ref = await h.open();
  await h.forwardToImob("quero ver minha carteira");
  const noticeId = h.notice()!.id;
  h.notice()!.quickReplies![0].onSelect!();
  for (let wait = 0; wait < 30 && h.notice(); wait++) await tick();
  const cancel = h.calls[h.calls.length - 1]!.propertyCapture!;
  assert.deepEqual(cancel.guided, { action: "cancel", sessionRef: ref }); assert.equal(cancel.origin, undefined, "não depende da origem perdida");
  assert.equal(h.notice(), undefined); assert.ok(h.messages().find((message) => message.id === noticeId));
  assert.equal([...h.server.events.values()][0].metadata.status, "cancelled");
  assert.match(h.messages()[h.messages().length - 1]!.text, /Cadastro pendente cancelado/);
  assert.equal(h.getPropertyCaptureContext(), null);
  assert.equal(h.server.control.transports, 0);
  const calls = h.calls.length;
  assert.equal(await h.forwardToImob("quero ver minha carteira"), true);
  assert.equal(h.calls.length, calls + 1); assert.equal(h.notice(), undefined, "sem novo aviso: o usuário não está mais bloqueado");
});

test("F-01 Front Door: cancelamento digitado só vale com o texto exato; outros assuntos seguem o roteamento sem chamar o servidor", async () => {
  const h = activeCaptureFixture();
  await h.open();
  await h.forwardToImob("quero ver minha carteira");
  const calls = h.calls.length;
  assert.equal(await h.consumeOperationalTurn("continue", "me explique o EIAH"), false);
  assert.equal(h.calls.length, calls);
  await h.consumeOperationalTurn("continue", guidedPolicy.startReply);
  assert.equal(h.calls.length, calls, "iniciar não chama o servidor enquanto o aviso está pendente");
  assert.equal(h.messages().filter((message) => message.propertyRecovery).length, 1);
  await h.consumeOperationalTurn("continue", "cancelar cadastro do imóvel");
  assert.equal([...h.server.events.values()][0].metadata.status, "cancelled");
});

test("F-01 Front Door: cancelamento não confirmado mantém o aviso e não repete automaticamente", async () => {
  const h = activeCaptureFixture({ failCancel: true });
  await h.open();
  await h.forwardToImob("quero ver minha carteira");
  const calls = h.calls.length;
  h.notice()!.quickReplies![0].onSelect!();
  for (let wait = 0; wait < 30 && h.calls.length === calls; wait++) await tick();
  await tick(); await tick();
  assert.equal(h.calls.length, calls + 1, "uma tentativa por ação do usuário");
  assert.ok(h.notice(), "o aviso permanece"); assert.match(h.messages()[h.messages().length - 1]!.text, /Não consegui confirmar o cancelamento/);
  assert.equal([...h.server.events.values()][0].metadata.status, "active", "estado do servidor não foi alegado como cancelado");
});

test("F-08 entrada: a frase guiada tem cobertura própria e a fixture legada continua legada (sem trocar só o texto)", async () => {
  // Guiada: "Cadastrar imóvel" (qualquer caixa) abre o modo guiado.
  const guided = guidedFrontDoorFixture();
  await sendFrontDoorTurn(guided, "cadastrar imóvel");
  assert.equal(guided.calls[0].propertyCapture?.guided?.action, "start");
  // Legada: "cadastrar um imóvel" NÃO abre o modo guiado e continua exercitando o caminho legado.
  const legacy = frontDoorHarness(async () => ({ ok: true, data: proposalTurn() }));
  await legacy.forwardToImob("cadastrar um imóvel");
  assert.ok(legacy.calls.length >= 1);
  assert.ok(legacy.calls.every((call) => !call.propertyCapture?.guided), "nenhuma chamada guiada no caminho legado");
});


test("coleta guiada v1 entrada: menu sem prefill abre sessão; continuidade proprietário → imóvel preserva prefill e contexto", async () => {
  const menuItem = IMOB_ACTION_MENUS.flatMap((menu) => menu.items).find((item) => item.id === "property-create");
  assert.ok(menuItem);
  const guided = guidedFrontDoorFixture();
  assert.equal(guided.imobForms.pendingFormPrefillRef.current, null);
  guided.structuredForms.handleActionMenuSelect(menuItem);
  for (let wait = 0; wait < 30 && !guided.current(); wait++) await tick();
  assert.ok(guided.current()?.propertyGuided?.sessionRef);
  assert.equal(guided.calls.length, 1);
  assert.equal(guided.calls[0].intake, "property_draft");
  assert.equal(guided.calls[0].propertyCapture?.guided?.action, "start");
  assert.equal(guided.server.events.size, 1);
  assert.equal(guided.server.control.transports, 0);

  const binding = { ...caseContext, caseId: "case-owner-property", threadId: "thread-owner-property" };
  const legacy = frontDoorHarness(async (request) => ({ ok: true, data: {
    ...resolveImobTurn({ ...request, threadState: request.threadState as never, access }), caseContext: binding,
  } as unknown as ImobResolveTurnResponse }), { current: 0 }, true);
  await legacy.forwardToImob("cadastrar proprietário");
  const ownerContext = legacy.messages().at(-1)!;
  assert.equal(ownerContext.form?.submitTarget, "imob.owners.create");
  legacy.structuredForms.startPropertyCreateFor("owner-context");
  assert.deepEqual(legacy.imobForms.pendingFormPrefillRef.current?.values, { ownerId: "owner-context" });
  for (let wait = 0; wait < 30 && legacy.messages().at(-1)?.form?.submitTarget !== "imob.properties.create"; wait++) await tick();
  const property = legacy.messages().at(-1)!;
  assert.equal(property.form?.submitTarget, "imob.properties.create");
  assert.equal(legacy.getValues()[property.id]?.ownerId, "owner-context");
  assert.equal(legacy.imobForms.pendingFormPrefillRef.current, null);
  assert.equal(property.propertyGuided, undefined);
  assert.equal(legacy.calls.length, 2);
  assert.ok(legacy.calls.every((call) => !call.intake && !call.propertyCapture?.guided));
  assert.equal(legacy.calls[1].caseId, binding.caseId);
  assert.equal(legacy.calls[1].threadId, binding.threadId);
  assert.deepEqual(
    legacy.calls[1].threadState,
    JSON.parse(JSON.stringify(ownerContext.conversationState)),
  );
});

// ── P-01: "Continuar sem IA" visível e acionável na abertura (caminho determinístico existente) ──
test("P-01 abertura guiada: Continuar sem IA é botão nativo acionável, sem provider e sem formulário completo antecipado", async () => {
  const h = guidedFrontDoorFixture();
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  const html = () => renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: h.current(), frontDoor: h, isLast: true }));
  assert.match(html(), /<button[^>]*type="button"[^>]*>Continuar sem IA<\/button>/, "controle visível e acionável (botão nativo: Tab/Enter/Espaço)");
  assert.doesNotMatch(html(), /imob-structured-form|<button[^>]*>Salvar cadastro|type="file"/, "o formulário completo não aparece antes da revisão");
  assert.equal(visiblePropertyCaptureForm(h.current()), undefined);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: h.current(), frontDoor: h, isLast: false })), /<button[^>]*>Continuar sem IA<\/button>/, "só a última mensagem oferece a ação");
  // Ativação: o mesmo comando canônico do texto digitado ("collect"), servidor determinístico, 0 transporte.
  const calls = h.calls.length;
  h.structuredForms.selectGuidedReply(h.current(), guidedPolicy.collectReply);
  for (let wait = 0; wait < 30 && h.calls.length === calls; wait++) await tick();
  await tick();
  assert.equal(h.calls[h.calls.length - 1]?.propertyCapture?.guided?.action, "collect"); assert.equal(h.calls.length, calls + 1);
  assert.equal(h.server.control.transports, 0, "não chama o provider");
  assert.equal(h.current().propertyGuided?.phase, "collecting");
  assert.deepEqual(visiblePropertyCaptureForm(h.current())?.fields.map((field) => field.name), ["propertyType"], "somente a pergunta atual");
  assert.doesNotMatch(html(), /<button[^>]*>Continuar sem IA<\/button>/, "depois de escolher, a ação deixa de ser oferecida");
});

test("P-01 o clique é equivalente ao texto digitado: mesmos efeitos no servidor; abertura duplicada/concorrente não repete a escolha", async () => {
  const byClick = guidedFrontDoorFixture(), typed = guidedFrontDoorFixture();
  await sendFrontDoorTurn(byClick, guidedPolicy.startReply); await sendFrontDoorTurn(typed, guidedPolicy.startReply);
  byClick.structuredForms.selectGuidedReply(byClick.current(), guidedPolicy.collectReply); await tick(); await tick();
  await typed.consumeOperationalTurn("continue", guidedPolicy.collectReply);
  const row = (h: typeof byClick) => { const m = [...h.server.events.values()][0].metadata; return { status: m.status, phase: m.phase, interpretation: m.interpretation, revision: m.revision }; };
  assert.deepEqual(row(byClick), row(typed));
  assert.equal(byClick.server.control.transports + typed.server.control.transports, 0);
  // Segundo clique com estado já avançado: não retorna ao início nem renova a interpretação.
  byClick.structuredForms.selectGuidedReply(byClick.current(), guidedPolicy.collectReply); await tick(); await tick();
  assert.equal([...byClick.server.events.values()][0].metadata.interpretation, "declined"); assert.equal(byClick.server.control.transports, 0);
});

// ── P-02: início guiado com sessão de outra origem: aviso de recuperação explícita (contrato 409 existente) ──
test("P-02 Front Door: Cadastrar imóvel com sessão de outra origem mostra o aviso explícito, sem erro genérico, sem marcador pendente, sem LLM e sem cancelamento automático", async () => {
  const h = activeCaptureFixture();
  const ref = await h.open();
  const decision = await sendFrontDoorTurn(h, guidedPolicy.startReply);
  assert.equal(decision?.kind, "imob_operational_continuation");
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].propertyCapture?.guided?.action, "start");
  assert.equal(h.notice()?.propertyRecovery?.sessionRef, ref, "referência validada pelo servidor");
  assert.equal(h.notice()?.quickReplies?.[0].label, guidedPolicy.cancelReply);
  const texts = h.messages().map((message) => message.text).join("\n");
  assert.doesNotMatch(texts, /Não consegui confirmar a abertura/); assert.doesNotMatch(texts, /Abrindo o cadastro/);
  assert.equal(h.messages().filter((message) => message.propertyGuided || message.propertyCaptureOrigin).length, 0, "nenhum marcador de abertura pendente sobrou");
  assert.equal(h.server.control.transports, 0); assert.equal(h.server.events.size, 1);
  assert.equal([...h.server.events.values()][0].metadata.status, "active", "nada foi cancelado automaticamente");
  // Nova tentativa digitada com o aviso vivo: nenhuma chamada, um único aviso.
  await h.consumeOperationalTurn("continue", guidedPolicy.startReply);
  assert.equal(h.calls.length, 1); assert.equal(h.messages().filter((message) => message.propertyRecovery).length, 1);
  // Ação explícita do aviso: cancela exatamente a sessão nomeada; depois o início explícito abre outra, e a referência antiga não a atinge.
  h.notice()!.quickReplies![0].onSelect!();
  for (let wait = 0; wait < 30 && h.notice(); wait++) await tick();
  assert.equal([...h.server.events.values()][0].metadata.status, "cancelled");
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  const reopened = h.messages().find((message) => message.form && message.propertyGuided);
  assert.equal(h.server.events.size, 2); assert.ok(reopened?.propertyGuided?.sessionRef);
  assert.equal(reopened?.propertyGuided?.status, "active"); assert.notEqual(reopened?.propertyGuided?.sessionRef, ref);
  assert.equal(h.server.control.transports, 0);
});

test("P-02 a mesma origem retoma a sessão (sem conflito); a abertura retomada não renova a interpretação", async () => {
  const h = guidedFrontDoorFixture();
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  const ref = h.current().propertyGuided!.sessionRef!;
  await sendFrontDoorTurn(h, guidedPolicy.startReply); // mesma aba/origem: sincroniza
  assert.equal(h.server.events.size, 1); assert.equal(h.current().propertyGuided?.sessionRef, ref);
  assert.equal([...h.server.events.values()][0].metadata.interpretation, "available"); assert.equal(h.server.control.transports, 0);
});

// ── P-04 (interface): o claim nunca apaga, substitui ou cancela em silêncio o rascunho ──
test("P-04 interface: durante a coleta ativa na mesma aba o texto vai para a coleta (nenhum claim é emitido) e o rascunho permanece", async () => {
  const h = guidedFrontDoorFixture();
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  await h.consumeOperationalTurn("continue", guidedPolicy.collectReply);
  h.structuredForms.handleSelectChange(h.current(), "propertyType", "apartamento"); for (let wait = 0; wait < 30 && h.current().propertyGuided?.currentField === "propertyType"; wait++) await tick();
  const id = h.current().id; assert.equal(h.getValues()[id].propertyType, "apartamento");
  const eventBefore = JSON.stringify([...h.server.events.values()].map((event) => event.metadata.draft));
  const decision = await sendFrontDoorTurn(h, "Isso já contratou o Marketing?", { withCaptureContext: true });
  assert.equal(decision?.kind, "imob_operational_continuation", "consumido pela coleta, não pelo claim");
  assert.equal(h.claimCalls.length, 0, "nenhum claim durante a coleta ativa");
  assert.equal(h.current().id, id, "o mesmo formulário guiado continua"); assert.equal(h.getValues()[id].propertyType, "apartamento", "rascunho preservado");
  assert.equal(JSON.stringify([...h.server.events.values()].map((event) => event.metadata.draft)), eventBefore);
  const status = [...h.server.events.values()][0].metadata.status; assert.equal(status, "active"); assert.equal(h.server.control.transports, 0);
});

test("P-04 interface: aba sem o contexto guiado (origem perdida) recebe o claim reivindicado e não toca a sessão aberta", async () => {
  const h = activeCaptureFixture({ claim: async () => ({ ok: true, claimed: true, data: claimedMarketingTurn() }) });
  const ref = await h.open();
  const before = JSON.stringify([...h.server.events.values()]);
  assert.equal(await h.consumeOperationalTurn("claim", "Isso já contratou o Marketing?"), true);
  assert.equal(h.claimCalls.length, 1); assert.equal(h.claimCalls[0].message, "Isso já contratou o Marketing?");
  assert.equal(h.calls.length, 0, "nenhuma chamada de resolve-turn comum (não bloqueada, sem aviso)");
  assert.equal(h.notice(), undefined, "sem aviso de cadastro pendente: o claim não é uma operação incompatível");
  assert.equal(JSON.stringify([...h.server.events.values()]), before, "sessão intacta (não cancelada, renovada nem alterada)");
  assert.equal(h.server.events.get(ref)!.metadata.status, "active"); assert.equal(h.server.control.transports, 0);
});


test("P-04 captura pausada na mesma aba: texto reivindicável e o comando de início não alteram a sessão, o rascunho nem o formulário (invariantes)", async () => {
  const server = guidedPropertyFixture();
  const h = frontDoorHarness(async (body) => ({ ok: true, data: await server.run(body.propertyCapture!, async () => { throw new Error("unexpected model"); }) }), { current: 0 }, true, {},
    async () => ({ ok: true, claimed: true, data: claimedMarketingTurn() }));
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  const form = () => h.messages().find((message) => message.form && message.propertyGuided)!;
  await h.consumeOperationalTurn("continue", guidedPolicy.collectReply);
  h.structuredForms.handleSelectChange(form(), "propertyType", "apartamento");
  for (let wait = 0; wait < 30 && form().propertyGuided?.currentField === "propertyType"; wait++) await tick();
  await h.consumeOperationalTurn("continue", "Mudar de assunto"); await tick();
  assert.equal(form().propertyGuided?.status, "paused"); assert.equal(h.getPropertyCaptureContext(), "paused");
  const row = () => { const meta = [...server.events.values()][0].metadata; return JSON.stringify({ status: meta.status, draft: meta.draft, interpretation: meta.interpretation, skipped: meta.skipped }); };
  const before = row(), formId = form().id;
  for (const text of ["Isso já contratou o Marketing?", guidedPolicy.startReply, "quero ver minha carteira"]) {
    await sendFrontDoorTurn(h, text, { withCaptureContext: true });
    assert.equal(row(), before, `sessão/rascunho inalterados após "${text}"`);
    assert.equal(form().id, formId, "o mesmo formulário guiado continua pendente"); assert.equal(h.getValues()[formId].propertyType, "apartamento");
    assert.equal(h.messages().filter((message) => message.propertyRecovery).length, 0, "sem aviso de outra aba");
  }
  assert.equal(server.events.size, 1, "nenhuma segunda sessão"); assert.equal(server.control.transports, 0, "nenhum provider");
});


// Caracterização do ESCOPO da interface guiada (não amplia a UI): quais ações têm controle clicável em cada fase e quais dependem de texto digitado.
// Os botões da abertura vêm das respostas do servidor para a fase `start`; nas demais fases só existem os controles do próprio formulário.
test("escopo da interface guiada: controles por fase; pular, revisar, pausar, retomar e confirmar/rejeitar proposta dependem de texto", async () => {
  const h = guidedFrontDoorFixture(async () => interpretedProperty("São dois quartos e uma vaga", [
    { field: "bedrooms", value: "2", evidence: "dois quartos", correction: false }, { field: "garageSpots", value: "1", evidence: "uma vaga", correction: false }]));
  const controls = () => {
    const html = renderToStaticMarkup(React.createElement(ImobFrontDoorPart, { message: h.current(), frontDoor: h, isLast: true }));
    return { buttons: [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) => match[1].replace(/<[^>]+>/g, "")),
      selects: [...html.matchAll(/<select[^>]*aria-label="([^"]*)"/g)].map((match) => match[1]), fields: visiblePropertyCaptureForm(h.current())?.fields.map((field) => field.name) ?? [] };
  };
  const text = async (input: string) => { await h.consumeOperationalTurn("continue", input); await tick(); };
  await sendFrontDoorTurn(h, guidedPolicy.startReply);
  assert.deepEqual(controls(), { buttons: ["Continuar sem IA", "Revisar cadastro", "Cancelar cadastro do imóvel"], selects: ["Corrigir ou retomar campo"], fields: [] }, "abertura");
  await text("São dois quartos e uma vaga");
  assert.ok(h.current().propertyCaptureProposal, "proposta pendente");
  const proposal = controls();
  assert.deepEqual(proposal.buttons, ["Continuar", "Cancelar cadastro"], "proposta pendente: NÃO há botões de confirmar/rejeitar (só texto: sim/não ou os rótulos canônicos)");
  await text("sim");
  const collecting = controls();
  assert.deepEqual(collecting.buttons, ["Continuar", "Cancelar cadastro"], "coleta: sem botões de pular/revisar/pausar (só texto)");
  assert.equal(collecting.fields.length, 1, "coleta: um campo por vez"); assert.deepEqual(collecting.selects, ["Corrigir ou retomar campo"]);
  await text("Mudar de assunto");
  assert.deepEqual(controls(), { buttons: [], selects: [], fields: [] }, "pausado: nenhum controle; retomar e cancelar dependem de texto");
  await text("Continuar cadastro do imóvel"); await text(guidedPolicy.reviewReply);
  const review = controls();
  assert.deepEqual(review.buttons, ["Cancelar", "Salvar cadastro"], "revisão: Salvar é o único caminho de gravação, por clique explícito");
  assert.ok(review.fields.includes("address") && review.fields.length > 3, "formulário completo só na revisão");
  assert.equal(h.server.control.transports, 1, "uma única interpretação em toda a jornada");
});
