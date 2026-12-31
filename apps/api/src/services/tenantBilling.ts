import { PrismaClient } from "@repo/db";

type TenantScope = {
  tenantId: string;
  workspaceId?: string | null;
};

type UsageCycle = {
  cycleStart: Date;
  cycleEnd: Date;
};

type LedgerEntryType = "debit" | "credit" | "adjustment";
export type TenantBillingGuardMode = "shadow" | "soft" | "hard";
export type TenantBillingReconcileSource = "scheduler" | "admin" | "manual";

export type TenantBillingReconcileResult = {
  tenantId: string;
  cycleStart: Date;
  cycleEnd: Date;
  expected: {
    runs: number;
    costCents: number;
  };
  before: {
    runs: number;
    costCents: number;
    exists: boolean;
  };
  after: {
    runs: number;
    costCents: number;
  };
  divergence: {
    runs: number;
    costCents: number;
  };
  hasDivergence: boolean;
  applied: boolean;
};

type InsertLedgerEntryParams = {
  tenantId: string;
  workspaceId?: string | null;
  runId?: string | null;
  amountCents: number;
  currency?: string;
  description?: string | null;
  requestId?: string | null;
  provider?: string | null;
  model?: string | null;
};

type WorkspaceUsageEventParams = {
  tenantId: string;
  workspaceId: string;
  cycleStart: Date;
  cycleEnd: Date;
  runs?: number;
  costCents?: number;
  tokens?: number;
  storageMb?: number;
};

function getClientWithTenantBillingV2(prisma: PrismaClient) {
  const client = prisma as any;
  const hasV2 =
    client &&
    typeof client === "object" &&
    client.tenantQuotaPolicy &&
    client.workspaceQuotaGrant &&
    client.tenantQuotaUsage &&
    client.tenantBillingAccount &&
    client.billingLedger;
  return hasV2 ? client : null;
}

function defaultCycle(referenceDate: Date = new Date()): UsageCycle {
  const cycleStart = new Date(Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), 1, 0, 0, 0, 0));
  const cycleEnd = new Date(Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() + 1, 1, 0, 0, 0, 0));
  return { cycleStart, cycleEnd };
}

export type TenantBillingGuardReasonCode =
  | "WORKSPACE_GRANT_DISABLED"
  | "TENANT_RUNS_SOFT_LIMIT"
  | "TENANT_RUNS_HARD_LIMIT"
  | "TENANT_COST_SOFT_LIMIT"
  | "TENANT_COST_HARD_LIMIT"
  | "WORKSPACE_RUNS_LIMIT"
  | "WORKSPACE_COST_LIMIT";

export type TenantBillingGuardReason = {
  code: TenantBillingGuardReasonCode;
  message: string;
  current: number;
  projected: number;
  limit: number;
};

export type TenantBillingGuardDecision = {
  mode: TenantBillingGuardMode;
  block: boolean;
  workspaceEnabled: boolean;
  reasons: TenantBillingGuardReason[];
  cycle: UsageCycle;
};

function normalizeAnchorDay(day: number | null | undefined) {
  if (!Number.isFinite(day)) return 1;
  return Math.min(28, Math.max(1, Math.trunc(Number(day))));
}

function clampDayInMonth(year: number, monthIndex: number, day: number) {
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  return Math.min(day, daysInMonth);
}

function withAnchorDate(year: number, monthIndex: number, anchorDay: number) {
  const clampedDay = clampDayInMonth(year, monthIndex, anchorDay);
  return new Date(Date.UTC(year, monthIndex, clampedDay, 0, 0, 0, 0));
}

function computeCycleWindow(referenceDate: Date, anchorDay: number): UsageCycle {
  const utcYear = referenceDate.getUTCFullYear();
  const utcMonth = referenceDate.getUTCMonth();
  const thisMonthAnchor = withAnchorDate(utcYear, utcMonth, anchorDay);
  const cycleStart =
    referenceDate.getTime() >= thisMonthAnchor.getTime()
      ? thisMonthAnchor
      : withAnchorDate(utcMonth === 0 ? utcYear - 1 : utcYear, utcMonth === 0 ? 11 : utcMonth - 1, anchorDay);
  const cycleEnd = withAnchorDate(
    cycleStart.getUTCMonth() === 11 ? cycleStart.getUTCFullYear() + 1 : cycleStart.getUTCFullYear(),
    cycleStart.getUTCMonth() === 11 ? 0 : cycleStart.getUTCMonth() + 1,
    anchorDay
  );
  return { cycleStart, cycleEnd };
}

export class QuotaPolicyService {
  constructor(private readonly prisma: PrismaClient) {}

  async resolveTenantPolicy(tenantId: string) {
    const client = getClientWithTenantBillingV2(this.prisma);
    if (!client) {
      return {
        tenantId,
        softLimitPct: 80,
        hardLimitPct: 100,
        monthlyRunsLimit: null,
        monthlyCostCentsLimit: null,
      };
    }
    const existing = await client.tenantQuotaPolicy.findUnique({
      where: { tenantId },
    });
    if (existing) return existing;

    return client.tenantQuotaPolicy.create({
      data: {
        tenantId,
        softLimitPct: 80,
        hardLimitPct: 100,
      },
    });
  }

  async resolveWorkspaceGrant(params: { tenantId: string; workspaceId: string }) {
    const client = getClientWithTenantBillingV2(this.prisma);
    if (!client) {
      return {
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        enabled: true,
        localRunLimit: null,
        localCostCentsLimit: null,
      };
    }
    const workspace = await client.workspace.findUnique({
      where: { id: params.workspaceId },
      select: { id: true, tenantId: true },
    });
    if (!workspace || workspace.tenantId !== params.tenantId) {
      return null;
    }

    const existing = await client.workspaceQuotaGrant.findUnique({
      where: {
        workspace_quota_grant_unique: {
          tenantId: params.tenantId,
          workspaceId: params.workspaceId,
        },
      },
    });
    if (existing) return existing;

    return client.workspaceQuotaGrant.create({
      data: {
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        enabled: true,
      },
    });
  }
}

export class BillingLedgerService {
  constructor(private readonly prisma: PrismaClient) {}

  async insertDebit(params: InsertLedgerEntryParams) {
    return this.insertEntry("debit", params);
  }

  async insertCredit(params: InsertLedgerEntryParams) {
    return this.insertEntry("credit", params);
  }

  async insertAdjustment(params: InsertLedgerEntryParams) {
    return this.insertEntry("adjustment", params);
  }

  private async insertEntry(entryType: LedgerEntryType, params: InsertLedgerEntryParams) {
    const client = getClientWithTenantBillingV2(this.prisma);
    if (!client) {
      return {
        inserted: false as const,
        entry: {
          id: `shadow-unavailable:${params.requestId ?? "no-request-id"}`,
          tenantId: params.tenantId,
          workspaceId: params.workspaceId ?? null,
          runId: params.runId ?? null,
          entryType,
          amountCents: params.amountCents,
          currency: params.currency ?? "BRL",
          description: params.description ?? null,
          requestId: params.requestId ?? null,
          provider: params.provider ?? null,
          model: params.model ?? null,
          createdAt: new Date(),
        },
      };
    }
    if (params.requestId) {
      const existing = await client.billingLedger.findFirst({
        where: {
          tenantId: params.tenantId,
          requestId: params.requestId,
          entryType,
        },
      });
      if (existing) {
        return { inserted: false as const, entry: existing };
      }
    }

    const entry = await client.billingLedger.create({
      data: {
        tenantId: params.tenantId,
        workspaceId: params.workspaceId ?? null,
        runId: params.runId ?? null,
        entryType,
        amountCents: params.amountCents,
        currency: params.currency ?? "BRL",
        description: params.description ?? null,
        requestId: params.requestId ?? null,
        provider: params.provider ?? null,
        model: params.model ?? null,
      },
    });

    return { inserted: true as const, entry };
  }
}

export class QuotaUsageService {
  constructor(private readonly prisma: PrismaClient) {}

  async resolveCycle(params: {
    tenantId: string;
    referenceDate?: Date;
  }): Promise<UsageCycle> {
    const client = getClientWithTenantBillingV2(this.prisma);
    if (!client) {
      return defaultCycle(params.referenceDate ?? new Date());
    }
    const account = await client.tenantBillingAccount.findUnique({
      where: { tenantId: params.tenantId },
      select: { cycleAnchorDay: true },
    });

    const anchorDay = normalizeAnchorDay(account?.cycleAnchorDay);
    return computeCycleWindow(params.referenceDate ?? new Date(), anchorDay);
  }

  async refreshFromLedger(params: {
    tenantId: string;
    referenceDate?: Date;
  }) {
    const client = getClientWithTenantBillingV2(this.prisma);
    const cycle = await this.resolveCycle(params);
    if (!client) {
      return {
        usage: {
          id: `usage-unavailable:${params.tenantId}`,
          tenantId: params.tenantId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
          runs: 0,
          costCents: 0,
          tokens: 0,
          storageMb: 0,
          updatedAt: new Date(),
        },
        cycle,
      };
    }
    const [sumResult, debitRuns] = await Promise.all([
      client.billingLedger.aggregate({
        where: {
          tenantId: params.tenantId,
          createdAt: { gte: cycle.cycleStart, lt: cycle.cycleEnd },
        },
        _sum: {
          amountCents: true,
        },
      }),
      client.billingLedger.count({
        where: {
          tenantId: params.tenantId,
          entryType: "debit",
          amountCents: { gt: 0 },
          createdAt: { gte: cycle.cycleStart, lt: cycle.cycleEnd },
        },
      }),
    ]);

    const usage = await client.tenantQuotaUsage.upsert({
      where: {
        tenant_quota_usage_cycle_unique: {
          tenantId: params.tenantId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
        },
      },
      create: {
        tenantId: params.tenantId,
        cycleStart: cycle.cycleStart,
        cycleEnd: cycle.cycleEnd,
        runs: debitRuns,
        costCents: sumResult._sum.amountCents ?? 0,
      },
      update: {
        runs: debitRuns,
        costCents: sumResult._sum.amountCents ?? 0,
        updatedAt: new Date(),
      },
    });

    return { usage, cycle };
  }

  async incrementFromEvent(params: {
    tenantId: string;
    amountCents: number;
    entryType: LedgerEntryType;
    tokensDelta?: number;
    storageMbDelta?: number;
    referenceDate?: Date;
  }) {
    const client = getClientWithTenantBillingV2(this.prisma);
    const cycle = await this.resolveCycle({
      tenantId: params.tenantId,
      referenceDate: params.referenceDate,
    });
    if (!client) {
      return {
        usage: {
          id: `usage-unavailable:${params.tenantId}`,
          tenantId: params.tenantId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
          runs: 0,
          costCents: 0,
          tokens: 0,
          storageMb: 0,
          updatedAt: new Date(),
        },
        cycle,
      };
    }

    const runDelta = params.entryType === "debit" && params.amountCents > 0 ? 1 : 0;
    const tokenDelta = Number.isFinite(params.tokensDelta) ? Number(params.tokensDelta) : 0;
    const storageDelta = Number.isFinite(params.storageMbDelta) ? Number(params.storageMbDelta) : 0;

    const usage = await client.tenantQuotaUsage.upsert({
      where: {
        tenant_quota_usage_cycle_unique: {
          tenantId: params.tenantId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
        },
      },
      create: {
        tenantId: params.tenantId,
        cycleStart: cycle.cycleStart,
        cycleEnd: cycle.cycleEnd,
        runs: runDelta,
        costCents: params.amountCents,
        tokens: tokenDelta,
        storageMb: storageDelta,
      },
      update: {
        runs: { increment: runDelta },
        costCents: { increment: params.amountCents },
        tokens: { increment: tokenDelta },
        storageMb: { increment: storageDelta },
        updatedAt: new Date(),
      },
    });

    return { usage, cycle };
  }
}

export async function incrementWorkspaceUsageFromEvent(
  prisma: PrismaClient,
  params: WorkspaceUsageEventParams
) {
  const client = getClientWithTenantBillingV2(prisma);
  if (!client) {
    return {
      usage: {
        id: `workspace-usage-unavailable:${params.workspaceId}`,
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        cycleStart: params.cycleStart,
        cycleEnd: params.cycleEnd,
        runs: params.runs ?? 0,
        costCents: params.costCents ?? 0,
        tokens: params.tokens ?? 0,
        storageMb: params.storageMb ?? 0,
        updatedAt: new Date(),
      },
    };
  }

  const usage = await client.workspaceQuotaUsage.upsert({
    where: {
      workspace_quota_usage_cycle_unique: {
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        cycleStart: params.cycleStart,
        cycleEnd: params.cycleEnd,
      },
    },
    create: {
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
      cycleStart: params.cycleStart,
      cycleEnd: params.cycleEnd,
      runs: params.runs ?? 0,
      costCents: params.costCents ?? 0,
      tokens: params.tokens ?? 0,
      storageMb: params.storageMb ?? 0,
    },
    update: {
      runs: { increment: params.runs ?? 0 },
      costCents: { increment: params.costCents ?? 0 },
      tokens: { increment: params.tokens ?? 0 },
      storageMb: { increment: params.storageMb ?? 0 },
      updatedAt: new Date(),
    },
  });

  return { usage };
}

export async function getWorkspaceBillingSummary(
  prisma: PrismaClient,
  params: {
    tenantId: string;
    workspaceId: string;
    cycleStart?: Date;
    cycleEnd?: Date;
  }
) {
  const client = getClientWithTenantBillingV2(prisma);
  const usageService = new QuotaUsageService(prisma);
  const cycle =
    params.cycleStart && params.cycleEnd
      ? { cycleStart: params.cycleStart, cycleEnd: params.cycleEnd }
      : await usageService.resolveCycle({ tenantId: params.tenantId });

  if (!client) {
    return {
      runs: 0,
      costCents: 0,
      tokens: 0,
      storageMb: 0,
      byAgent: [],
      byModel: [],
    };
  }

  const [workspaceUsage, breakdownItems] = await Promise.all([
    client.workspaceQuotaUsage.findUnique({
      where: {
        workspace_quota_usage_cycle_unique: {
          tenantId: params.tenantId,
          workspaceId: params.workspaceId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
        },
      },
    }),
    client.runUsageBreakdown.findMany({
      where: {
        tenantId: params.tenantId,
        workspaceId: params.workspaceId,
        createdAt: { gte: cycle.cycleStart, lt: cycle.cycleEnd },
      },
      select: {
        runId: true,
        agent: true,
        agentVersion: true,
        provider: true,
        model: true,
        amountCents: true,
        totalTokens: true,
      },
    }),
  ]);

  const byAgentMap = new Map<
    string,
    { agent: string; agentVersion: string | null; costCents: number; tokens: number; runIds: Set<string> }
  >();
  const byModelMap = new Map<
    string,
    { provider: string; model: string; costCents: number; tokens: number }
  >();

  for (const item of breakdownItems) {
    const agentKey = `${item.agent}::${item.agentVersion ?? ""}`;
    const agentCurrent =
      byAgentMap.get(agentKey) ??
      {
        agent: item.agent,
        agentVersion: item.agentVersion ?? null,
        costCents: 0,
        tokens: 0,
        runIds: new Set<string>(),
      };
    agentCurrent.costCents += item.amountCents ?? 0;
    agentCurrent.tokens += item.totalTokens ?? 0;
    agentCurrent.runIds.add(item.runId);
    byAgentMap.set(agentKey, agentCurrent);

    const modelKey = `${item.provider}::${item.model}`;
    const modelCurrent =
      byModelMap.get(modelKey) ??
      {
        provider: item.provider,
        model: item.model,
        costCents: 0,
        tokens: 0,
      };
    modelCurrent.costCents += item.amountCents ?? 0;
    modelCurrent.tokens += item.totalTokens ?? 0;
    byModelMap.set(modelKey, modelCurrent);
  }

  return {
    runs: workspaceUsage?.runs ?? 0,
    costCents: workspaceUsage?.costCents ?? 0,
    tokens: workspaceUsage?.tokens ?? 0,
    storageMb: workspaceUsage?.storageMb ?? 0,
    byAgent: Array.from(byAgentMap.values()).map((item) => ({
      agent: item.agent,
      agentVersion: item.agentVersion,
      costCents: item.costCents,
      runs: item.runIds.size,
      tokens: item.tokens,
    })),
    byModel: Array.from(byModelMap.values()),
  };
}

export async function getAgentBillingSummary(
  prisma: PrismaClient,
  params: {
    tenantId: string;
    workspaceId?: string | null;
    cycleStart?: Date;
    cycleEnd?: Date;
  }
) {
  const client = getClientWithTenantBillingV2(prisma);
  const usageService = new QuotaUsageService(prisma);
  const cycle =
    params.cycleStart && params.cycleEnd
      ? { cycleStart: params.cycleStart, cycleEnd: params.cycleEnd }
      : await usageService.resolveCycle({ tenantId: params.tenantId });

  if (!client) {
    return [];
  }

  const items = await client.runUsageBreakdown.findMany({
    where: {
      tenantId: params.tenantId,
      ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
      createdAt: { gte: cycle.cycleStart, lt: cycle.cycleEnd },
    },
    select: {
      runId: true,
      agent: true,
      agentVersion: true,
      provider: true,
      model: true,
      amountCents: true,
      totalTokens: true,
    },
  });

  const grouped = new Map<
    string,
    {
      agent: string;
      agentVersion: string | null;
      runs: Set<string>;
      costCents: number;
      tokens: number;
      byModel: Map<
        string,
        {
          provider: string;
          model: string;
          runs: Set<string>;
          costCents: number;
          tokens: number;
        }
      >;
    }
  >();

  for (const item of items) {
    const key = `${item.agent}::${item.agentVersion ?? ""}`;
    const current =
      grouped.get(key) ??
      {
        agent: item.agent,
        agentVersion: item.agentVersion ?? null,
        runs: new Set<string>(),
        costCents: 0,
        tokens: 0,
        byModel: new Map(),
      };
    current.runs.add(item.runId);
    current.costCents += item.amountCents ?? 0;
    current.tokens += item.totalTokens ?? 0;
    const modelKey = `${item.provider}::${item.model}`;
    const currentModel =
      current.byModel.get(modelKey) ??
      {
        provider: item.provider,
        model: item.model,
        runs: new Set<string>(),
        costCents: 0,
        tokens: 0,
      };
    currentModel.runs.add(item.runId);
    currentModel.costCents += item.amountCents ?? 0;
    currentModel.tokens += item.totalTokens ?? 0;
    current.byModel.set(modelKey, currentModel);
    grouped.set(key, current);
  }

  return Array.from(grouped.values()).map((item) => ({
    agent: item.agent,
    agentVersion: item.agentVersion,
    runs: item.runs.size,
    costCents: item.costCents,
    tokens: item.tokens,
    byModel: Array.from(item.byModel.values())
      .map((model) => ({
        provider: model.provider,
        model: model.model,
        runs: model.runs.size,
        costCents: model.costCents,
        tokens: model.tokens,
      }))
      .sort((a, b) => b.costCents - a.costCents),
  }));
}

type ReconcileCycleParams = {
  tenantId: string;
  cycleStart?: Date;
  cycleEnd?: Date;
  referenceDate?: Date;
  apply?: boolean;
  source?: TenantBillingReconcileSource;
};

function resolveExplicitCycle(input: { cycleStart?: Date; cycleEnd?: Date }) {
  if (!input.cycleStart && !input.cycleEnd) return null;
  if (!input.cycleStart || !input.cycleEnd) {
    throw new Error("cycleStart and cycleEnd must be provided together");
  }
  if (input.cycleEnd.getTime() <= input.cycleStart.getTime()) {
    throw new Error("cycleEnd must be greater than cycleStart");
  }
  return {
    cycleStart: input.cycleStart,
    cycleEnd: input.cycleEnd,
  } satisfies UsageCycle;
}

export async function reconcileTenantQuotaUsageCycle(
  prisma: PrismaClient,
  params: ReconcileCycleParams
): Promise<TenantBillingReconcileResult | null> {
  const client = getClientWithTenantBillingV2(prisma);
  if (!client) return null;

  const usageService = new QuotaUsageService(prisma);
  const explicitCycle = resolveExplicitCycle({
    cycleStart: params.cycleStart,
    cycleEnd: params.cycleEnd,
  });
  const cycle =
    explicitCycle ??
    (await usageService.resolveCycle({
      tenantId: params.tenantId,
      referenceDate: params.referenceDate,
    }));

  const [sumResult, debitRuns, existingUsage] = await Promise.all([
    client.billingLedger.aggregate({
      where: {
        tenantId: params.tenantId,
        createdAt: { gte: cycle.cycleStart, lt: cycle.cycleEnd },
      },
      _sum: { amountCents: true },
    }),
    client.billingLedger.count({
      where: {
        tenantId: params.tenantId,
        entryType: "debit",
        amountCents: { gt: 0 },
        createdAt: { gte: cycle.cycleStart, lt: cycle.cycleEnd },
      },
    }),
    client.tenantQuotaUsage.findUnique({
      where: {
        tenant_quota_usage_cycle_unique: {
          tenantId: params.tenantId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
        },
      },
    }),
  ]);

  const expectedRuns = debitRuns;
  const expectedCostCents = sumResult._sum.amountCents ?? 0;
  const beforeRuns = existingUsage?.runs ?? 0;
  const beforeCostCents = existingUsage?.costCents ?? 0;
  const runDiff = expectedRuns - beforeRuns;
  const costDiff = expectedCostCents - beforeCostCents;
  const hasDivergence = runDiff !== 0 || costDiff !== 0;
  const apply = params.apply !== false;

  let afterRuns = beforeRuns;
  let afterCostCents = beforeCostCents;

  if (apply) {
    const updated = await client.tenantQuotaUsage.upsert({
      where: {
        tenant_quota_usage_cycle_unique: {
          tenantId: params.tenantId,
          cycleStart: cycle.cycleStart,
          cycleEnd: cycle.cycleEnd,
        },
      },
      create: {
        tenantId: params.tenantId,
        cycleStart: cycle.cycleStart,
        cycleEnd: cycle.cycleEnd,
        runs: expectedRuns,
        costCents: expectedCostCents,
      },
      update: {
        runs: expectedRuns,
        costCents: expectedCostCents,
        updatedAt: new Date(),
      },
    });
    afterRuns = updated.runs;
    afterCostCents = updated.costCents;
  }

  if (hasDivergence) {
    await client.guardrailAuditLedger.create({
      data: {
        tenantId: params.tenantId,
        workspaceId: null,
        runId: null,
        eventType: "billing.reconcile.divergence",
        severity: "warn",
        message: "Tenant billing usage diverges from ledger aggregation",
        metadata: {
          source: params.source ?? "manual",
          apply,
          cycleStart: cycle.cycleStart.toISOString(),
          cycleEnd: cycle.cycleEnd.toISOString(),
          expectedRuns,
          expectedCostCents,
          beforeRuns,
          beforeCostCents,
          runDiff,
          costDiff,
        },
      },
    });
  }

  return {
    tenantId: params.tenantId,
    cycleStart: cycle.cycleStart,
    cycleEnd: cycle.cycleEnd,
    expected: {
      runs: expectedRuns,
      costCents: expectedCostCents,
    },
    before: {
      runs: beforeRuns,
      costCents: beforeCostCents,
      exists: Boolean(existingUsage),
    },
    after: {
      runs: afterRuns,
      costCents: afterCostCents,
    },
    divergence: {
      runs: runDiff,
      costCents: costDiff,
    },
    hasDivergence,
    applied: apply,
  };
}

export async function reconcileTenantQuotaUsageBatch(
  prisma: PrismaClient,
  params: {
    tenantIds?: string[];
    limit?: number;
    cycleStart?: Date;
    cycleEnd?: Date;
    referenceDate?: Date;
    apply?: boolean;
    source?: TenantBillingReconcileSource;
  } = {}
) {
  const client = getClientWithTenantBillingV2(prisma);
  if (!client) {
    return {
      items: [] as TenantBillingReconcileResult[],
      totals: {
        tenantsProcessed: 0,
        divergences: 0,
        unavailable: true,
      },
    };
  }

  const tenantIds =
    params.tenantIds && params.tenantIds.length > 0
      ? params.tenantIds
      : (
          await client.tenant.findMany({
            select: { id: true },
            orderBy: { createdAt: "asc" },
            take: params.limit ?? 1000,
          })
        ).map((tenant: { id: string }) => tenant.id);

  const items: TenantBillingReconcileResult[] = [];
  for (const tenantId of tenantIds) {
    const result = await reconcileTenantQuotaUsageCycle(prisma, {
      tenantId,
      cycleStart: params.cycleStart,
      cycleEnd: params.cycleEnd,
      referenceDate: params.referenceDate,
      apply: params.apply,
      source: params.source,
    });
    if (result) items.push(result);
  }

  return {
    items,
    totals: {
      tenantsProcessed: items.length,
      divergences: items.filter((item) => item.hasDivergence).length,
      unavailable: false,
    },
  };
}

export function isTenantBillingV2ShadowEnabled() {
  const raw = (process.env.TENANT_BILLING_V2_SHADOW ?? "false").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function isTenantBillingV2EnforceEnabled() {
  const raw = (process.env.TENANT_BILLING_V2_ENFORCE ?? "false").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function getTenantBillingV2GuardMode(): TenantBillingGuardMode {
  const configured = process.env.TENANT_BILLING_V2_GUARD_MODE;
  const raw = (configured ?? "").trim().toLowerCase();
  if (raw === "hard" || raw === "soft" || raw === "shadow") return raw;
  return isTenantBillingV2EnforceEnabled() ? "hard" : "shadow";
}

function calculatePercentLimit(limit: number, pct: number) {
  return Math.floor((limit * pct) / 100);
}

export async function ensureTenantBillingDefaults(
  prisma: PrismaClient,
  scope: TenantScope & { workspaceId: string }
) {
  if (!getClientWithTenantBillingV2(prisma)) return;
  const policyService = new QuotaPolicyService(prisma);
  await policyService.resolveTenantPolicy(scope.tenantId);
  await policyService.resolveWorkspaceGrant({
    tenantId: scope.tenantId,
    workspaceId: scope.workspaceId,
  });
}

export async function evaluateTenantBillingExecutionGuard(params: {
  prisma: PrismaClient;
  tenantId: string;
  workspaceId: string;
  estimatedRunCostCents: number;
  mode?: TenantBillingGuardMode;
}): Promise<TenantBillingGuardDecision> {
  if (!getClientWithTenantBillingV2(params.prisma)) {
    return {
      mode: params.mode ?? getTenantBillingV2GuardMode(),
      block: false,
      workspaceEnabled: true,
      reasons: [],
      cycle: defaultCycle(),
    };
  }
  const mode = params.mode ?? getTenantBillingV2GuardMode();
  await ensureTenantBillingDefaults(params.prisma, {
    tenantId: params.tenantId,
    workspaceId: params.workspaceId,
  });

  const policyService = new QuotaPolicyService(params.prisma);
  const usageService = new QuotaUsageService(params.prisma);

  const [policy, workspaceGrant, usageSnapshot] = await Promise.all([
    policyService.resolveTenantPolicy(params.tenantId),
    policyService.resolveWorkspaceGrant({
      tenantId: params.tenantId,
      workspaceId: params.workspaceId,
    }),
    usageService.refreshFromLedger({ tenantId: params.tenantId }),
  ]);

  const currentRuns = usageSnapshot.usage.runs ?? 0;
  const currentCost = usageSnapshot.usage.costCents ?? 0;
  const projectedRuns = currentRuns + 1;
  const projectedCost = currentCost + params.estimatedRunCostCents;

  const reasons: TenantBillingGuardReason[] = [];
  const workspaceEnabled = workspaceGrant?.enabled !== false;

  if (!workspaceEnabled) {
    reasons.push({
      code: "WORKSPACE_GRANT_DISABLED",
      message: "Workspace desabilitado para execucao.",
      current: 0,
      projected: 0,
      limit: 0,
    });
  }

  if (workspaceGrant?.localRunLimit != null && projectedRuns > workspaceGrant.localRunLimit) {
    reasons.push({
      code: "WORKSPACE_RUNS_LIMIT",
      message: "Workspace excede limite local de runs.",
      current: currentRuns,
      projected: projectedRuns,
      limit: workspaceGrant.localRunLimit,
    });
  }

  if (workspaceGrant?.localCostCentsLimit != null && projectedCost > workspaceGrant.localCostCentsLimit) {
    reasons.push({
      code: "WORKSPACE_COST_LIMIT",
      message: "Workspace excede limite local de custo.",
      current: currentCost,
      projected: projectedCost,
      limit: workspaceGrant.localCostCentsLimit,
    });
  }

  if (policy?.monthlyRunsLimit != null) {
    const softLimit = calculatePercentLimit(policy.monthlyRunsLimit, policy.softLimitPct);
    const hardLimit = calculatePercentLimit(policy.monthlyRunsLimit, policy.hardLimitPct);
    if (projectedRuns >= softLimit && projectedRuns < hardLimit) {
      reasons.push({
        code: "TENANT_RUNS_SOFT_LIMIT",
        message: "Tenant no limite soft de runs do ciclo.",
        current: currentRuns,
        projected: projectedRuns,
        limit: softLimit,
      });
    }
    if (projectedRuns >= hardLimit) {
      reasons.push({
        code: "TENANT_RUNS_HARD_LIMIT",
        message: "Tenant no limite hard de runs do ciclo.",
        current: currentRuns,
        projected: projectedRuns,
        limit: hardLimit,
      });
    }
  }

  if (policy?.monthlyCostCentsLimit != null) {
    const softLimit = calculatePercentLimit(policy.monthlyCostCentsLimit, policy.softLimitPct);
    const hardLimit = calculatePercentLimit(policy.monthlyCostCentsLimit, policy.hardLimitPct);
    if (projectedCost >= softLimit && projectedCost < hardLimit) {
      reasons.push({
        code: "TENANT_COST_SOFT_LIMIT",
        message: "Tenant no limite soft de custo do ciclo.",
        current: currentCost,
        projected: projectedCost,
        limit: softLimit,
      });
    }
    if (projectedCost >= hardLimit) {
      reasons.push({
        code: "TENANT_COST_HARD_LIMIT",
        message: "Tenant no limite hard de custo do ciclo.",
        current: currentCost,
        projected: projectedCost,
        limit: hardLimit,
      });
    }
  }

  const hasHardReason =
    reasons.some((reason) =>
      ["WORKSPACE_GRANT_DISABLED", "WORKSPACE_RUNS_LIMIT", "WORKSPACE_COST_LIMIT", "TENANT_RUNS_HARD_LIMIT", "TENANT_COST_HARD_LIMIT"].includes(reason.code)
    );

  return {
    mode,
    block: mode === "hard" && hasHardReason,
    workspaceEnabled,
    reasons,
    cycle: usageSnapshot.cycle,
  };
}

// Pure calendar adapter. Require an explicit, supported account anchor.
export function p1AccountCycle(at: Date, anchor: number) {
  if (!Number.isFinite(at.getTime()) || !Number.isInteger(anchor) || anchor < 1 ||
      normalizeAnchorDay(anchor) !== anchor) throw new Error("P1_CYCLE_INVALID");
  return computeCycleWindow(at, anchor);
}
