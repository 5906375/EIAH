const web = document.currentScript.dataset.web;
const parentWindow = window.opener;
const statusLine = document.getElementById("status");
const details = document.getElementById("details");
const yes = document.getElementById("yes");
const no = document.getElementById("no");
const actions = new Map([["approve","Aprovar execução"],["adopt","Adotar recomendação"],
  ["reject","Rejeitar recomendação"],["replay","Reexecutar"]]);
const encode = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)))
  .replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
const decode = text => Uint8Array.from(atob(text.replaceAll("-","+").replaceAll("_","/")), c => c.charCodeAt(0));
let started = false, cancelled = false, id;
const send = (type, proof) => parentWindow.postMessage({ type, id, proof }, web);
async function post(path, data) {
  const response = await fetch(path, { method:"POST", credentials:"omit", redirect:"error",
    headers:{ "Content-Type":"application/json" }, body:JSON.stringify(data) });
  if (!response.ok) throw Error();
  return response.json();
}
no.onclick = () => {
  cancelled = true;
  if (parentWindow && id) send("eiah.decision.cancel.v1");
  window.close();
};
function refuse() {
  yes.disabled = true;
  statusLine.textContent = "Confirmação indisponível ou recusada. Feche a janela e confira seu acesso antes de tentar novamente.";
}
window.addEventListener("message", async event => {
  if (started || !parentWindow || event.source !== parentWindow || event.origin !== web ||
      event.data?.type !== "eiah.decision.request.v1") return;
  started = true;
  id = event.data.id;
  const { binding, operation, body } = event.data;
  try {
    if (!actions.has(operation)) throw Error();
    const { challenge, credentialId } = await post("/begin", { binding, operation, body });
    const { tenantId, workspaceId, userId, runId, revision, audience, tokenId } = binding;
    statusLine.textContent = actions.get(operation) + " — confira a operação e os dados antes de confirmar.";
    details.textContent = JSON.stringify({ tenantId, workspaceId, userId, runId, revision, audience, tokenId,
      operation, body:JSON.parse(body) }, null, 2).replace(/\p{Cf}/gu, c => "\\u{" + c.codePointAt(0).toString(16) + "}");
    yes.textContent = actions.get(operation) + " com chave de acesso";
    yes.disabled = false;
    yes.onclick = async event => {
      if (!event.isTrusted || cancelled || yes.disabled) return;
      yes.disabled = true;
      try {
        const assertion = await navigator.credentials.get({ publicKey:{
          rpId:location.hostname, challenge:decode(challenge), timeout:85000, userVerification:"required",
          allowCredentials:[{ type:"public-key", id:decode(credentialId) }],
        } });
        if (cancelled) return;
        const r = assertion.response;
        const result = await post("/confirm", { challenge, id:encode(assertion.rawId),
          handle:r.userHandle ? encode(r.userHandle) : null, clientData:encode(r.clientDataJSON),
          authenticator:encode(r.authenticatorData), signature:encode(r.signature) });
        if (!cancelled) send("eiah.decision.proof.v1", result.proof);
      } catch { refuse(); }
    };
  } catch { refuse(); }
});
if (parentWindow && window.isSecureContext && window.top === window) send("eiah.decision.ready.v1");
else refuse();
