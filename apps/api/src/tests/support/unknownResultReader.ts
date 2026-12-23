import assert from "node:assert/strict";

// Leitura de campos de resultados cujo tipo estático é uma união heterogênea (o motor CRM do IMOB monta a resposta por dezenas de
// caminhos; alguns helpers devolvem `Record<string, unknown>`). Estes leitores NÃO afirmam conformidade com nenhum contrato: só
// leem o que o teste precisa e reprovam explicitamente quando a forma lida é inválida (nada vira "" ou undefined por engano).

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lê `value[path[0]][path[1]]...`. A RAIZ precisa ser um objeto: `null`, `undefined`, array ou primitivo reprovam o teste (uma resposta
 * ausente ou malformada nunca pode contar como "campo ausente"). Depois da raiz, um segmento ausente/nulo ENCERRA a leitura com
 * `undefined` (equivale a `?.`); um segmento presente que não seja objeto onde ainda há caminho a percorrer também reprova.
 */
export function readPath(value: unknown, ...path: string[]): unknown {
  if (!isRecord(value)) assert.fail(`resposta não é um objeto: ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`);
  let current: unknown = value;
  const walked: string[] = [];
  for (const key of path) {
    if (current === undefined || current === null) return undefined;
    if (!isRecord(current)) assert.fail(`valor não-objeto em "${walked.join(".") || "<raiz>"}": ${Array.isArray(current) ? "array" : typeof current}`);
    current = current[key];
    walked.push(key);
  }
  return current;
}

/** Como `readPath`, mas o valor precisa existir e ser texto: ausência ou outro tipo reprova o teste. */
export function requireTextAt(value: unknown, ...path: string[]): string {
  const found = readPath(value, ...path);
  if (typeof found !== "string") assert.fail(`texto esperado em "${path.join(".")}", recebido ${found === undefined ? "ausente" : typeof found}`);
  return found;
}
