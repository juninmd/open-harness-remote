import { useState } from "react";
import { Badge, Button, Dialog } from "@juninmd/sonido";
import { Icon } from "../../app/Icon";
import { Link } from "../../app/navigation";
import { PERMISSION_MODES, permissionModeMeta, type PermissionMode } from "../../app/permission-modes";

type Props = {
  value: PermissionMode;
  autoModel?: string;
  saving?: boolean;
  onSelect: (mode: PermissionMode) => void | Promise<void>;
};

/** Composer chip that shows the active permission mode and lets the user switch between Assisted, Auto and YOLO. */
export function PermissionChip({ value, autoModel, saving = false, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [confirmYolo, setConfirmYolo] = useState(false);
  const current = permissionModeMeta(value);

  function close() {
    setConfirmYolo(false);
    setOpen(false);
  }

  function pick(mode: PermissionMode) {
    if (mode === "full" && value !== "full") {
      setConfirmYolo(true);
      return;
    }
    setConfirmYolo(false);
    setOpen(false);
    if (mode !== value) void onSelect(mode);
  }

  function applyYolo() {
    setConfirmYolo(false);
    setOpen(false);
    void onSelect("full");
  }

  return (
    <>
      <button
        id="permission-picker"
        type="button"
        className={`model-pill permission-pill tone-${current.tone}`}
        aria-haspopup="dialog"
        aria-label={`Modo de permissão: ${current.label}`}
        title={`Permissão: ${current.label}`}
        disabled={saving}
        onClick={() => { setConfirmYolo(false); setOpen(true); }}
      >
        <Icon name={current.icon} className="icon tiny" />
        <span>{current.shortLabel}</span>
        <Icon name="chevron-down" className="icon tiny" />
      </button>
      <Dialog
        open={open}
        onOpenChange={next => { if (!next) close(); else setOpen(true); }}
        title="Modo de permissão do agente"
        className="picker-dialog permission-dialog"
      >
        <div className="permission-dialog-body">
          <ul id="permission-sheet" className="permission-list" role="list">
            {PERMISSION_MODES.map(option => {
              const active = option.value === value;
              return (
                <li key={option.value} className="permission-item">
                  <button
                    type="button"
                    className={`permission-option tone-${option.tone}${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    disabled={saving}
                    onClick={() => pick(option.value)}
                  >
                    <span className="permission-option-icon" aria-hidden="true">
                      <Icon name={option.icon} />
                    </span>
                    <span className="permission-option-copy">
                      <span className="permission-option-head">
                        <strong>{option.label}</strong>
                        {option.badge && (
                          <Badge tone={option.tone === "danger" ? "danger" : option.tone === "auto" ? "info" : "neutral"} appearance="soft">
                            {option.badge}
                          </Badge>
                        )}
                      </span>
                      <small>{option.description}</small>
                    </span>
                    {active && <Icon name="check" className="icon tiny permission-option-check" />}
                  </button>
                </li>
              );
            })}
          </ul>

          {confirmYolo && (
            <div id="permission-yolo-confirm" className="permission-yolo-warning" role="alert">
              <p>
                <strong>Ativar modo Acesso total (YOLO)?</strong> O agente poderá executar comandos e editar arquivos sem pedir confirmação nas próximas sessões.
              </p>
              <div className="permission-yolo-actions">
                <Button type="button" size="sm" variant="secondary" onClick={() => setConfirmYolo(false)}>Cancelar</Button>
                <Button type="button" size="sm" variant="danger" onClick={applyYolo}>Confirmar YOLO</Button>
              </div>
            </div>
          )}

          <p className="permission-footnote">
            O modo <strong>Automático</strong> atua imediatamente nos pedidos pendentes desta sessão
            {autoModel ? ` (classificador: ${autoModel})` : " (usa o modelo padrão da conta ou apenas fast-path seguro)"}.
            Os demais modos valem para sessões novas ou retomadas.{" "}
            <Link href="/settings#workspace-settings" onClick={close}>Configurar classificador e regras avançadas</Link>.
          </p>
        </div>
      </Dialog>
    </>
  );
}
