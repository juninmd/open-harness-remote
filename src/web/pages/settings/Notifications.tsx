import { useState } from "react";
import { errorMessage, postJson } from "../../app/api";
import { faviconBadgeDataUrl, playAlertSound, useAlertSoundEnabled } from "../../app/browser-alerts";
import { Icon } from "../../app/Icon";

export type TelegramView = {
  configured: boolean;
  chatId: string;
  enabled: boolean;
};

/** Telegram channel plus the presence-aware attention policy explained in the copy. */
export function NotificationsSection({ value, chatId, enabled, token, clearToken, onToken, onChatId, onEnabled, onClear }: {
  value: TelegramView;
  chatId: string;
  enabled: boolean;
  token: string;
  clearToken: boolean;
  onToken: (value: string) => void;
  onChatId: (value: string) => void;
  onEnabled: (value: boolean) => void;
  onClear: (value: boolean) => void;
}) {
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [soundEnabled, setSoundEnabled] = useAlertSoundEnabled();
  const [soundStatus, setSoundStatus] = useState("");

  function toggleSound(next: boolean) {
    setSoundEnabled(next);
    if (!next) { setSoundStatus("Alerta sonoro desativado neste navegador."); return; }
    const played = playAlertSound("finished", { force: true });
    setSoundStatus(played ? "Alerta sonoro ativado. Você ouvirá um aviso curto quando uma sessão terminar ou pedir aprovação." : "Alerta sonoro ativado, mas este navegador não conseguiu reproduzir áudio.");
  }

  function testSound() {
    const played = playAlertSound("approval", { force: true });
    setSoundStatus(played ? "Som de teste reproduzido." : "Este navegador não conseguiu reproduzir o som.");
  }

  async function test() {
    setTesting(true);
    setStatus("");
    setError("");
    try {
      await postJson("/api/settings/test/telegram", {});
      setStatus("Mensagem de teste enviada ao Telegram.");
    } catch (failure) {
      setError(errorMessage(failure, "Não foi possível enviar a mensagem de teste."));
    } finally {
      setTesting(false);
    }
  }

  return (
    <section id="notifications-settings" className="settings-card">
      <h2>Notificações e atenção</h2>
      <p>
        Além das notificações do navegador, o Harness pode avisar por um bot do Telegram quando o agente pede aprovação ou termina o turno.
        A atenção segue o aparelho: com a conversa aberta em primeiro plano nada é repetido; em outra tela aparece um aviso no app;
        com o app oculto, a notificação do sistema é usada quando permitida.
      </p>
      <h3>Alertas no navegador</h3>
      <p>
        O favicon da aba ganha um selo com a contagem de sessões não vistas. O alerta sonoro é opcional e usa apenas o Web Audio API do navegador, sem baixar arquivos.
      </p>
      <div className="alert-preview">
        <img id="alert-favicon-preview" src={faviconBadgeDataUrl(2)} width={32} height={32} alt="Prévia do favicon com selo de duas sessões não vistas" />
        <span>Prévia do selo no favicon (2 sessões não vistas)</span>
      </div>
      <label className="check-row">
        <input id="alert-sound-enabled" type="checkbox" checked={soundEnabled} onChange={event => toggleSound(event.target.checked)} />
        Alerta sonoro quando uma sessão terminar ou pedir aprovação
      </label>
      <div className="catalog-search">
        <button id="test-alert-sound" type="button" className="button ghost small" disabled={!soundEnabled} onClick={testSound}>
          <Icon name="volume" />Ouvir som de teste
        </button>
      </div>
      <p id="alert-sound-status" className="provider-status" role="status">
        {soundStatus || (soundEnabled ? "Alerta sonoro ativado neste navegador." : "Alerta sonoro desativado neste navegador.")}
      </p>
      <p id="telegram-status" className={`provider-status${value.configured ? " is-ok" : ""}`} role="status">
        {value.configured ? `Telegram configurado${value.enabled ? "" : " (avisos desativados)"}` : "Sem bot Telegram configurado"}
      </p>
      <label htmlFor="telegram-token">Token do bot Telegram</label>
      <input id="telegram-token" type="password" autoComplete="new-password" maxLength={256} placeholder="Deixe em branco para manter o token salvo" value={token} onChange={event => onToken(event.target.value)} />
      <label className="check-row"><input id="clear-telegram-token" type="checkbox" checked={clearToken} onChange={event => onClear(event.target.checked)} /> Remover o token salvo do Telegram</label>
      <label htmlFor="telegram-chat-id">Chat ID ou @canal</label>
      <input id="telegram-chat-id" maxLength={64} placeholder="123456789 ou @meu_canal" value={chatId} onChange={event => onChatId(event.target.value)} />
      <label className="check-row"><input id="telegram-enabled" type="checkbox" checked={enabled} onChange={event => onEnabled(event.target.checked)} /> Enviar avisos de atenção pelo Telegram</label>
      <small>O token fica cifrado no PostgreSQL junto com as credenciais da conta e nunca é devolvido pela API. As preferências de presença valem para este navegador.</small>
      <div className="catalog-search">
        <button id="test-telegram" type="button" className="button ghost small" disabled={testing || !value.configured} onClick={() => void test()}>
          <Icon name="send" />{testing ? "Enviando teste…" : "Enviar teste"}
        </button>
      </div>
      {(status || error) && <p id="telegram-test-status" className="provider-status" role={error ? "alert" : "status"}>{error || status}</p>}
    </section>
  );
}
