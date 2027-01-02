const web = document.currentScript.dataset.web;
const openerWindow = window.opener;
const message = document.getElementById("status");
const yes = document.getElementById("yes");
const no = document.getElementById("no");
const encode = data => btoa(String.fromCharCode(...new Uint8Array(data)))
  .replaceAll("+","-").replaceAll("/","_").replace(/=+$/, "");
const decode = text => Uint8Array.from(atob(text.replaceAll("-","+").replaceAll("_","/")), c => c.charCodeAt(0));
let started = false, stopped = false;
const send = (type, payload = {}) => openerWindow.postMessage({ type, ...payload }, web);
no.onclick = () => {
  stopped = true;
  if (openerWindow) send("passkey.cancel");
  window.close();
};
function pack(key) {
  return { id:key.id, rawId:encode(key.rawId), type:key.type, clientExtensionResults:key.getClientExtensionResults() };
}
window.addEventListener("message", event => {
  if (started || event.origin !== web || event.source !== openerWindow || event.data?.type !== "passkey.request") return;
  const { request:r } = event.data;
  if (r.origin !== location.origin || !["register","revoke"].includes(r.action)) return;
  started = true;
  let registration;
  const creating = r.action === "register";
  document.getElementById("details").textContent = JSON.stringify({
    organização:r.tenant, workspace:r.workspace, usuário:r.user, domínio:location.hostname,
  }, null, 2);
  message.textContent = creating ? "Cadastre uma chave e confirme seu uso em seguida." :
    "Revogar esta chave impede novas decisões com ela. Para cadastrar outra será necessário um novo código.";
  yes.textContent = creating ? "Cadastrar chave" : "Confirmar revogação";
  yes.disabled = false;
  yes.onclick = async click => {
    if (!click.isTrusted || stopped || yes.disabled) return;
    yes.disabled = true;
    try {
      if (creating && !registration) {
        const key = await navigator.credentials.create({ publicKey:{
          rp:{ id:location.hostname, name:"EIAH · Decisões" },
          user:{ id:decode(r.handle), name:r.user + " · " + r.workspace, displayName:r.user },
          challenge:decode(r.registration), pubKeyCredParams:[{type:"public-key",alg:-7}],
          authenticatorSelection:{ userVerification:"required", residentKey:"preferred" },
          attestation:"none", timeout:60000,
        } });
        registration = { ...pack(key), response:{
          clientDataJSON:encode(key.response.clientDataJSON), attestationObject:encode(key.response.attestationObject),
        } };
        message.textContent = "Chave criada no dispositivo. Confirme para concluir o vínculo com o Perfil.";
        yes.textContent = "Confirmar vínculo";
        yes.disabled = false;
        return;
      }
      const key = await navigator.credentials.get({ publicKey:{
        rpId:location.hostname, challenge:decode(r.challenge), userVerification:"required", timeout:60000,
        allowCredentials:[{type:"public-key",id:decode(registration?.id ?? r.credentialId)}],
      } });
      const a = key.response;
      if (!stopped) send("passkey.result", { id:r.id, registration, assertion:{ ...pack(key), response:{
        clientDataJSON:encode(a.clientDataJSON), authenticatorData:encode(a.authenticatorData),
        signature:encode(a.signature), ...(a.userHandle ? {userHandle:encode(a.userHandle)} : {}),
      } } });
    } catch { message.textContent = "Confirmação interrompida. Cancele e confira o Perfil antes de tentar novamente."; }
  };
});
if (window.isSecureContext && window.top === window && openerWindow) send("passkey.ready");
else message.textContent = "Abra esta janela pelo Perfil.";
