import { playAlertSound, useAlertSoundEnabled } from "./browser-alerts";
import { Icon } from "./Icon";

/** Quick sidebar toggle for the optional browser chime; the preference lives in localStorage. */
export function SoundToggle() {
  const [enabled, setEnabled] = useAlertSoundEnabled();
  const toggle = () => {
    const next = !enabled;
    setEnabled(next);
    if (next) playAlertSound("finished", { force: true });
  };
  const label = enabled ? "Alerta sonoro ativo" : "Ativar alerta sonoro";
  return (
    <div className="sidebar-push">
      <button
        id="sidebar-alert-sound"
        type="button"
        className="sidebar-item"
        aria-label={label}
        aria-pressed={enabled}
        title={enabled ? "Desligar som de alerta neste navegador" : "Tocar um som quando uma sessão terminar ou pedir aprovação"}
        onClick={toggle}
      >
        <Icon name="volume" />
        <span>{label}</span>
      </button>
    </div>
  );
}
