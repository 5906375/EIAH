export function inferApprovalStatusFromMetadata(
  metadata: unknown
): "pending" | "not_required" {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return "not_required";
  }
  const record = metadata as Record<string, unknown>;
  // Contratos de confirmação normalizados (inclui `requiresConfirmation`, enviado pelo launcher). Só elevam a exigência;
  // a política canônica do servidor fica em runExecutionAuthority.resolveRunApprovalRequirement.
  const requiresApproval =
    record.requiresApproval === true ||
    record.requiresConfirmation === true ||
    record.requires_confirmation === true ||
    record.approvalRequired === true;
  const riskTier =
    typeof record.riskTier === "string" ? record.riskTier.toLowerCase() : null;
  const isHighTier = riskTier === "high" || riskTier === "critical";
  return requiresApproval || isHighTier ? "pending" : "not_required";
}

export function isSimulateMode(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return false;
  }
  return (metadata as Record<string, unknown>).mode === "simulate";
}
