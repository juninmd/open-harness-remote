import { Icon } from "../../app/Icon";

/** Shown while a prompt waits for the executor; it is sent automatically once the session runs. */
export function QueuedNotice({ text, onCancel }: { text: string; onCancel: () => void }) {
  return (
    <div id="queued-notice" className="queued-notice" role="status">
      <Icon name="clock" /><span className="queued-text">Na fila até o executor ficar pronto: {text}</span>
      <button type="button" className="button ghost small" onClick={onCancel}>Cancelar</button>
    </div>
  );
}
