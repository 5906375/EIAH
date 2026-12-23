import type { DiscoveryObjective, DiscoverySegment } from "@eiah/contracts";
import { getPublicProductTaxonomyEntryByPublicName } from "@eiah/core/taxonomy/publicProductTaxonomy";

/**
 * P3.2 — Contrato de descoberta do agente EIAH (dono da recepção). Define o que a EIAH oferece por objetivo e atividade,
 * com o ESTADO OFICIAL de cada solução (taxonomia pública + sessão autorizada). O engine executa; o launcher renderiza.
 * Nada aqui é decidido pelo modelo: ele só entrega atividade e objetivos em schema fechado.
 */

export const EIAH_DISCOVERY_CONTRACT_VERSION = "eiah.discovery.v1" as const;

export const DISCOVERY_SEGMENT_LABELS: Record<DiscoverySegment, string> = {
  legal: "área jurídica",
  real_estate: "mercado imobiliário",
  logistics_comex: "logística e comércio exterior",
  health: "saúde",
  finance_accounting: "finanças e contabilidade",
  retail_commerce: "comércio e varejo",
  industry: "indústria",
  services: "prestação de serviços",
  technology: "tecnologia",
  public_sector: "setor público",
  education: "educação",
  other: "outra atividade",
  undeclared: "atividade não informada",
};

export const DISCOVERY_OBJECTIVE_LABELS: Record<DiscoveryObjective, string> = {
  productivity: "produtividade",
  process_automation: "automação de processos",
  regulatory_monitoring: "acompanhamento de mudanças na legislação e em normas",
  document_work: "trabalho com documentos e contratos",
  client_service: "atendimento a clientes",
  sales_growth: "oportunidades comerciais",
  cost_reduction: "redução de custos",
  billing_finance: "faturamento e finanças do negócio",
  real_estate_operations: "operação imobiliária",
  import_export_compliance: "preparação para importação e exportação",
  marketing: "marketing",
  risk_compliance: "risco e conformidade",
  platform_usage: "uso da plataforma EIAH",
  other: "outro objetivo",
};

/** Rótulos canônicos (entrada canônica, não interpretação): escolher um chip informa a área sem precisar de modelo. */
export const DISCOVERY_SEGMENT_CHOICES: ReadonlyArray<{ label: string; segment: DiscoverySegment }> = [
  { label: "Área jurídica", segment: "legal" },
  { label: "Mercado imobiliário", segment: "real_estate" },
  { label: "Logística e comércio exterior", segment: "logistics_comex" },
];

export type DiscoveryCostScope = "business" | "eiah_subscription";

/** Entradas canônicas de escopo de custos (opções exibidas pelo esclarecimento): confirmam o escopo sem modelo. */
export const DISCOVERY_COST_SCOPE_CHOICES: ReadonlyArray<{ label: string; scope: DiscoveryCostScope }> = [
  { label: "Custos do meu negócio", scope: "business" },
  { label: "Valor da minha assinatura da EIAH", scope: "eiah_subscription" },
];

/** Opções canônicas do EIAH que ABREM a descoberta (perguntam o objetivo antes de listar páginas). */
export const DISCOVERY_OPENING_LABELS = ["Explorar soluções para minha atividade", "Me mostre o caminho mais rápido"] as const;

export type SolutionStateId =
  | "platform_available"
  | "installed"
  | "catalog_not_installed"
  | "pilot_installed"
  | "pilot_not_installed"
  | "preview_not_operational"
  | "technical_preparation"
  | "vertical_not_enabled"
  | "absent";

/** Mapeia o estado oficial para a classificação de maturidade pedida na P3.2 (documentado → operacional). */
export const SOLUTION_STATE_LABELS: Record<SolutionStateId, string> = {
  platform_available: "disponível na plataforma",
  installed: "instalado neste workspace",
  catalog_not_installed: "no catálogo, não instalado neste workspace",
  pilot_installed: "piloto, instalado neste workspace",
  pilot_not_installed: "piloto, não instalado neste workspace",
  preview_not_operational: "prévia, ainda não operacional",
  technical_preparation: "em preparação técnica, não ativado",
  vertical_not_enabled: "vertical pública, não habilitada neste workspace",
  absent: "ainda não existe na EIAH",
};

export type DiscoveryAccessFacts = {
  /** Agentes que a sessão autorizada lista como disponíveis no workspace (chaves normalizadas). */
  installedAgentIds: ReadonlySet<string>;
  imobInstalled: boolean;
  logisticaEnabled: boolean;
};

type SolutionDefinition = {
  id: string;
  name: string;
  /** Nome na taxonomia pública oficial; a descrição vem dos `allowedClaims` (nunca inventada). */
  taxonomyName?: string;
  description: string;
  objectives: DiscoveryObjective[];
  segments?: DiscoverySegment[];
  state: (facts: DiscoveryAccessFacts) => SolutionStateId;
  /** Execução sempre depende de confirmação explícita, plano e permissões: a descoberta nunca executa. */
  executes?: boolean;
};

const claims = (publicName: string, fallback: string) => {
  const entry = getPublicProductTaxonomyEntryByPublicName(publicName);
  return entry?.allowedClaims.join("; ") || fallback;
};

/** Compara identificadores de agente sem depender de grafia (j360 / J_360, fin-nexus / FinNexus). */
export const normalizeAgentKeyForDiscovery = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

const specialistState = (publicName: string) => (facts: DiscoveryAccessFacts): SolutionStateId => {
  const technicalId = getPublicProductTaxonomyEntryByPublicName(publicName)?.technicalId ?? publicName;
  const keys = [technicalId, publicName].map(normalizeAgentKeyForDiscovery);
  return keys.some((key) => facts.installedAgentIds.has(key)) ? "installed" : "catalog_not_installed";
};

export const EIAH_SOLUTION_CATALOG: ReadonlyArray<SolutionDefinition> = [
  {
    id: "eiah_front_door",
    name: "EIAH (esta conversa)",
    taxonomyName: "EIAH",
    description: "organiza sua necessidade, explica a plataforma e indica o caminho certo, sem executar nada sem sua confirmação",
    objectives: ["productivity", "process_automation", "document_work", "client_service", "platform_usage", "other"],
    state: () => "platform_available",
  },
  {
    id: "self_service",
    name: "Self-service",
    taxonomyName: "Self-service",
    description: "fluxos guiados para tarefas recorrentes",
    objectives: ["productivity", "process_automation", "client_service"],
    state: () => "platform_available",
  },
  {
    id: "runs",
    name: "Runs",
    taxonomyName: "Runs",
    description: "execução e acompanhamento de tarefas, sempre com confirmação explícita, plano e permissões do workspace",
    objectives: ["process_automation"],
    state: () => "platform_available",
    executes: true,
  },
  {
    id: "legal_vertical",
    name: "EIAH Legal",
    taxonomyName: "LEGAL",
    description: "contexto jurídico controlado",
    objectives: ["document_work", "risk_compliance", "regulatory_monitoring", "productivity"],
    segments: ["legal"],
    state: () => "preview_not_operational",
  },
  {
    id: "j360",
    name: "J_360",
    taxonomyName: "J_360",
    description: "especialista jurídico para contratos, cláusulas e risco jurídico",
    objectives: ["document_work", "risk_compliance"],
    state: specialistState("J_360"),
  },
  {
    id: "imob_vertical",
    name: "EIAH IMOB",
    taxonomyName: "IMOB",
    description: "contexto operacional imobiliário: cadastro, funil, casos e acompanhamento",
    objectives: ["real_estate_operations", "sales_growth", "client_service", "productivity"],
    segments: ["real_estate"],
    state: (facts) => (facts.imobInstalled ? "pilot_installed" : "pilot_not_installed"),
  },
  {
    id: "logistica_vertical",
    name: "Logística e Comex (Oráculo)",
    description: "preparação assistida com decisão humana sobre fontes e documentos",
    objectives: ["import_export_compliance", "document_work", "risk_compliance"],
    segments: ["logistics_comex"],
    state: (facts) => (facts.logisticaEnabled ? "installed" : "vertical_not_enabled"),
  },
  {
    id: "pre_duimp",
    name: "Pré-DUIMP",
    description: "preparação técnica para a DUIMP dentro da vertical de Logística",
    objectives: ["import_export_compliance"],
    segments: ["logistics_comex"],
    state: () => "technical_preparation",
  },
  {
    id: "finnexus",
    name: "FinNexus",
    taxonomyName: "FinNexus",
    description: "especialista financeiro para pagamentos e conciliação",
    objectives: ["billing_finance", "cost_reduction"],
    state: specialistState("FinNexus"),
  },
  {
    id: "risk_analyzer",
    name: "Risk Analyzer",
    taxonomyName: "Risk Analyzer",
    description: "especialista em leitura de risco",
    objectives: ["risk_compliance"],
    state: specialistState("Risk Analyzer"),
  },
  {
    id: "mkt",
    name: "MKT",
    taxonomyName: "MKT",
    description: "especialista de negócio para marketing",
    objectives: ["marketing", "sales_growth"],
    state: specialistState("MKT"),
  },
  {
    id: "i_bc",
    name: "I_BC",
    taxonomyName: "I_BC",
    description: "especialista de negócio para inteligência comercial",
    objectives: ["sales_growth"],
    state: specialistState("I_BC"),
  },
];

/** Lacunas declaradas com honestidade: objetivo sem solução dedicada hoje. */
export const DISCOVERY_GAPS: Partial<Record<DiscoveryObjective, string>> = {
  regulatory_monitoring: "Acompanhamento automático de mudanças na legislação: ainda não existe na EIAH como solução pronta.",
  cost_reduction: "Diagnóstico automático de redução de custos do seu negócio: ainda não existe na EIAH como solução pronta.",
};

export const DISCOVERY_SEGMENT_GAPS: Partial<Record<DiscoverySegment, string>> = {
  health: "Não há vertical de saúde operacional na EIAH.",
};

/** Descrição oficial (taxonomia) quando houver; senão a descrição do contrato. */
export function solutionDescription(solution: SolutionDefinition) {
  return solution.taxonomyName ? `${solution.description} (${claims(solution.taxonomyName, solution.description)})` : solution.description;
}

export const EIAH_DISCOVERY_COPY = {
  pending: "Entendendo sua atividade e seus objetivos.",
  understoodTitle: "**Entendi sua necessidade**",
  recommendationsTitle: "**Como a EIAH pode ajudar hoje**",
  startTitle: "**Por onde começar**",
  startStep:
    "Descreva aqui uma tarefa concreta do seu dia a dia (por exemplo, algo que se repete toda semana). Eu ajudo a estruturar e indico o que dá para fazer com o que está disponível.",
  installNote: "Soluções do catálogo só são instaladas por quem tem permissão no workspace; eu não instalo nem ativo nada automaticamente.",
  noExecution: "Nada foi executado, instalado ou contratado.",
  sourceModel: "Interpretei sua mensagem e organizei a recomendação com o que existe hoje na EIAH.",
  sourceCanonical: "Organizei a recomendação a partir da área que você escolheu.",
  sourceFallback:
    "A interpretação automática da sua mensagem não está disponível agora. Organizei a recomendação apenas com o que você já confirmou nesta conversa.",
  askSegment: "Qual é a sua atividade profissional ou área de atuação?",
  askObjective: "O que você gostaria de melhorar ou resolver primeiro?",
  clarifyIntro: "Quero entender melhor antes de recomendar.",
  fallbackNoProfile:
    "A interpretação automática da sua mensagem não está disponível agora, então não vou supor o que você precisa. Para eu orientar com o que existe hoje, escolha sua área abaixo ou descreva sua atividade e o que quer melhorar em uma frase.",
  // P3.2.2: o usuário JÁ descreveu sua atividade/objetivo; a interpretação falhou. Não pede de novo a descrição, não
  // classifica nem recomenda por suposição, informa o limite e oferece próximos passos reais.
  fallbackDescribed: [
    "Recebi a sua descrição, mas a interpretação automática não está disponível agora. Para não supor o que você precisa, não vou classificar sua mensagem nem recomendar algo que talvez não sirva.",
    "",
    "Você pode:",
    "- escolher sua área abaixo — eu sigo com o que existe hoje na EIAH para ela, indicando o que está disponível, em prévia ou não instalado;",
    "- perguntar como a plataforma funciona.",
    "",
    "Nada foi executado, instalado ou contratado.",
  ].join("\n"),
  outOfScope: "Isso parece fora do que a EIAH cobre. Posso ajudar com sua atividade profissional ou com o uso da plataforma.",
  // Etapa 1: sem decisão determinística para o caminho indicado, a conversa esclarece; nada é executado por omissão.
  unresolvedRoute: [
    "Quero ter certeza do que você precisa antes de seguir.",
    "",
    "Você quer entender como algo funciona, descrever uma necessidade do seu trabalho ou pedir que algo seja executado? Pedidos de execução só seguem com sua confirmação explícita.",
    "",
    "Nada foi executado, instalado ou contratado.",
  ].join("\n"),
  unresolvedRouteReplies: ["Quero descrever minha necessidade", "Como funciona a plataforma?"],
  // Escopo de custos (critério 3g): sem escopo estabelecido, esclarece antes de recomendar; nada é executado.
  costScopeClarification: [
    "Quero entender qual custo você quer reduzir antes de recomendar algo.",
    "",
    "Você se refere aos custos do seu negócio (despesas, fornecedores, operação) ou ao valor da sua assinatura da EIAH?",
    "",
    "Nada foi executado, instalado ou contratado.",
  ].join("\n"),
  // Limite de esclarecimentos atingido sem escopo resolvido: opções explícitas, sem recomendação nem execução.
  costScopeExhausted: [
    "Ainda não consegui identificar qual custo você quer reduzir, então não vou recomendar nada por suposição.",
    "",
    "Escolha uma das opções abaixo ou descreva sua atividade e o custo que quer reduzir.",
    "",
    "Nada foi executado, instalado ou contratado.",
  ].join("\n"),
  clarifyExhausted: [
    "Ainda não tenho informação suficiente para recomendar com segurança, então não vou supor o que você precisa.",
    "",
    "Escolha sua área abaixo ou descreva sua atividade e o que quer melhorar em uma frase.",
    "",
    "Nada foi executado, instalado ou contratado.",
  ].join("\n"),
  fastPath:
    "**Caminho mais rápido**\n\nMe diga em uma frase o que você quer resolver ou melhorar no seu trabalho. Com isso eu indico o caminho certo na EIAH, sem passar por todas as páginas.",
  quickReplies: {
    detailTask: "Quero detalhar uma tarefa",
    otherObjective: "Tenho outro objetivo",
    platform: "Como funciona a plataforma?",
  },
} as const;

/**
 * Pedido de EXECUÇÃO sobre contrato sem contexto de vertical: o tipo de contrato é ambíguo e pedir não é autorizar.
 * A EIAH esclarece antes; nada é executado. As opções são entradas canônicas que levam aos roteamentos existentes.
 */
export const EIAH_CONTRACT_SCOPE_CLARIFICATION = {
  intentId: "contract_scope_clarification",
  content: [
    "**Antes de executar qualquer coisa sobre esse contrato**",
    "",
    "Pedir uma execução não a autoriza automaticamente, e o caminho certo depende do tipo de contrato:",
    "- **contrato imobiliário** (locação, compra e venda): segue pela vertical EIAH IMOB, conforme o acesso do seu workspace;",
    "- **análise jurídica** (cláusulas, riscos, parecer): segue pela orientação jurídica, que hoje está em prévia e não é operacional;",
    "- **outro processo do seu negócio**: eu ajudo a entender a necessidade e indico o que está disponível.",
    "",
    "Qual desses é o seu caso? Nada foi executado.",
  ].join("\n"),
  quickReplies: ["É um contrato imobiliário", "Quero orientação jurídica", "É outro processo do meu negócio"],
} as const;

/** Limites de continuidade: evita laço de perguntas. */
export const DISCOVERY_MAX_CLARIFICATIONS = 2;
