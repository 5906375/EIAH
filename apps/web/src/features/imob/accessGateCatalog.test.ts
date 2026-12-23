import test from "node:test";
import assert from "node:assert/strict";

import { resolveImobAccessGateCopy } from "./accessGateCatalog";

test("resolveImobAccessGateCopy mantém a copy de cada reasonCode do catálogo", () => {
  assert.equal(resolveImobAccessGateCopy({ reasonCode: "IMOB_INSTALLATION_INACTIVE" }).title, "Instalação inativa");
  assert.equal(resolveImobAccessGateCopy({ reasonCode: "IMOB_PERMISSION_DENIED" }).title, "Acesso restrito");
  assert.equal(resolveImobAccessGateCopy({ reasonCode: "IMOB_ENTITLEMENT_MISSING" }).title, "Acesso indisponível");
});

test("resolveImobAccessGateCopy preserva a mensagem do backend e cai no padrão sem código ou sem gate", () => {
  assert.equal(resolveImobAccessGateCopy({ reasonCode: "IMOB_PERMISSION_DENIED", message: "  Sem permissão.  " }).body, "Sem permissão.");
  assert.equal(resolveImobAccessGateCopy(undefined).title, "Acesso indisponível");
  assert.equal(resolveImobAccessGateCopy(null).title, "Acesso indisponível");
  assert.equal(resolveImobAccessGateCopy({}).title, "Acesso indisponível");
});

test("resolveImobAccessGateCopy não lança com reasonCode desconhecido, inclusive chaves herdadas de Object", () => {
  for (const reasonCode of ["STAGE_DENIED", "UNAUTHORIZED", "", "toString", "__proto__", "constructor"]) {
    const copy = resolveImobAccessGateCopy({ reasonCode, message: "Bloqueado pelo backend." });
    assert.equal(copy.title, "Acesso indisponível", `title para ${JSON.stringify(reasonCode)}`);
    assert.equal(copy.body, "Bloqueado pelo backend.");
  }
  assert.match(resolveImobAccessGateCopy({ reasonCode: "STAGE_DENIED" }).body, /IMOB não está habilitado/);
});
