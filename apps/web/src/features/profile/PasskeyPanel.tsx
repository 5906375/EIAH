import React from "react";
import { changeProfileKey, profileKeys } from "@/lib/api";

export function PasskeyPanel() {
  const [state,setState] = React.useState<Awaited<ReturnType<typeof profileKeys>>>();
  const [message,setMessage] = React.useState("Consultando vínculo…");
  const [busy,setBusy] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);
  const refresh = React.useCallback(async (note = "") => {
    try {
      setState(await profileKeys());
      setMessage(note);
    } catch {
      setState(undefined);
      setMessage("Não foi possível consultar o vínculo. Confira sua sessão e a configuração do emissor.");
    }
  }, []);
  React.useEffect(() => { void refresh(); }, [refresh]);
  async function change() {
    if (!state || busy) return;
    const code = input.current?.value.trim() ?? "";
    if (!state.active && !/^[a-zA-Z0-9_-]{43}$/.test(code)) {
      setMessage("Confira o código individual recebido do administrador.");
      return;
    }
    if (input.current) input.current.value = "";
    setBusy(true);
    setMessage("Conclua a confirmação na janela segura do EIAH.");
    try {
      await changeProfileKey(state, code);
      await refresh(state.active ? "Chave revogada no EIAH." : "Chave vinculada ao seu Perfil.");
    } catch (error) {
      await refresh(error instanceof Error && error.message === "PASSKEY_POPUP"
        ? "Permita a janela de confirmação." : "Operação sem confirmação. Verifique o vínculo atual antes de tentar novamente.");
    } finally { setBusy(false); }
  }
  return <div className="space-y-3 text-sm">
    <h3 className="font-semibold">Chave de acesso para decisões individuais</h3>
    {state && <p className="break-all text-xs text-muted-foreground">Emissor · {state.origin}</p>}
    {state?.active ? <>
      <p>Chave ativa desde {new Date(state.active.createdAt).toLocaleString("pt-BR")} · {state.active.ref.slice(-8)}</p>
      <p>Revogar encerra o vínculo neste workspace. A chave permanece no dispositivo. Se você perdeu o acesso, solicite a revogação ao administrador.</p>
      <button type="button" disabled={busy} onClick={change} className="rounded-xl border border-red-400/50 px-4 py-2">Revogar chave</button>
    </> : state?.canRegister ? <>
      <p>Solicite ao administrador um código de uso único após verificar sua identidade. Você precisará confirmar a criação e o vínculo no dispositivo.</p>
      <label className="block">Código de cadastro
        <input type="password" ref={input} autoComplete="off" disabled={busy} maxLength={43}
          className="mt-1 block w-full rounded-xl border border-white/20 bg-black/20 p-3"
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void change(); } }} />
      </label>
      <button type="button" disabled={busy} onClick={change} className="rounded-xl border border-accent/50 px-4 py-2">Cadastrar chave</button>
    </> : state ? <p>O cadastro exige permissão individual runs.approve na organização.</p> : null}
    <p role="status" className="text-muted-foreground">{message}</p>
    <button type="button" disabled={busy} onClick={() => void refresh()} className="underline">Consultar vínculo</button>
  </div>;
}
