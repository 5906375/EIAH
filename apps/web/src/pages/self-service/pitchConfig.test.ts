import test from "node:test";
import assert from "node:assert/strict";

import { getAgentConfigBySlug, isGenericAgentConfig } from "./config";

// A página de pitch só renderiza se a configuração qualificar como genérica pelo mesmo guard do roteador.
// (O discriminante `kind` é "custom" para todas as configurações; comparar com "generic" redirecionava sempre.)
test("a configuração de pitch qualifica como genérica: tem campos e buildPrompt", () => {
  const config = getAgentConfigBySlug("pitch");
  assert.ok(config);
  assert.equal(isGenericAgentConfig(config), true);
  assert.ok(isGenericAgentConfig(config) && config.fields.length > 0);
});
