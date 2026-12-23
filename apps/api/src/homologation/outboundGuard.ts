import net from "node:net";

/**
 * P3.2.1 — guarda de saída do PROCESSO de homologação (fora do runtime de validação; não altera p2-preload.mjs).
 * Toda conexão TCP passa por net.Socket.prototype.connect; só destinos (host, porta) explicitamente permitidos seguem.
 * Simulação: lista vazia (nenhuma conexão). Real: apenas o host oficial do provider autorizado, porta 443.
 */
export type OutboundDestination = { host: string; port: number };

export const PROVIDER_DESTINATIONS: Readonly<Record<string, OutboundDestination>> = {
  openai: { host: "api.openai.com", port: 443 },
  anthropic: { host: "api.anthropic.com", port: 443 },
  gemini: { host: "generativelanguage.googleapis.com", port: 443 },
  deepseek: { host: "api.deepseek.com", port: 443 },
};

export class OutboundDeniedError extends Error {
  readonly code = "HOMOLOGATION_OUTBOUND_DENIED";
}

function destinationOf(args: unknown[]): { host: string | null; port: number | null; ipc: boolean } {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first && typeof first === "object") {
    const options = first as { host?: unknown; port?: unknown; path?: unknown };
    if (typeof options.path === "string") return { host: null, port: null, ipc: true };
    return { host: typeof options.host === "string" ? options.host : "localhost", port: Number(options.port), ipc: false };
  }
  if (typeof first === "string" && Number.isNaN(Number(first))) return { host: null, port: null, ipc: true };
  return { host: typeof args[1] === "string" ? args[1] : "localhost", port: Number(first), ipc: false };
}

export function installOutboundGuard(allowed: readonly OutboundDestination[]) {
  const original = net.Socket.prototype.connect;
  const stats = { allowed: 0, denied: 0 };
  const permitted = allowed.map((item) => `${item.host.toLowerCase()}:${item.port}`);
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = destinationOf(args);
    const key = target.host ? `${target.host.toLowerCase()}:${target.port}` : null;
    if (target.ipc || !key || !permitted.includes(key)) {
      stats.denied++;
      throw new OutboundDeniedError("outbound destination not allowed for homologation");
    }
    stats.allowed++;
    return (original as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof original;
  return {
    stats,
    restore() {
      net.Socket.prototype.connect = original;
    },
  };
}
