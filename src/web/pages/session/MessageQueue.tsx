import { useState } from "react";
import { Icon } from "../../app/Icon";
import { move, removeAt, toFront, type QueuedMessage } from "./messageQueueState";

const VISIBLE_LIMIT = 3;
const keepFocus = (event: { preventDefault(): void }) => event.preventDefault();

export function MessageQueue({
  queue,
  working,
  onChange,
  onEdit,
  onSendNow,
  editingId = null,
  onCancelEdit,
}: {
  queue: QueuedMessage[];
  working: boolean;
  onChange: (change: (current: QueuedMessage[]) => QueuedMessage[]) => void;
  onEdit: (message: QueuedMessage) => void;
  onSendNow: (id: string) => void;
  editingId?: string | null;
  onCancelEdit?: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  if (!queue.length) return null;

  const collapsible = queue.length > VISIBLE_LIMIT;
  const visible = collapsible && !showAll ? queue.slice(0, VISIBLE_LIMIT) : queue;

  return (
    <section id="message-queue" className="message-queue" aria-label="Mensagens na fila">
      <h3 className="queue-title">Na fila ({queue.length})</h3>
      <ol className="queue-list">
        {visible.map((message, index) => {
          const isEditing = editingId !== null && editingId === message.id;
          return (
            <li key={message.id} aria-current={isEditing ? "true" : undefined} className={`queue-card${isEditing ? " is-editing" : ""}`}>
              <span className="queue-text" title={message.text}>{message.text}</span>
              {isEditing ? (
                <>
                  <span className="queue-editing-badge">Editando no composer</span>
                  {onCancelEdit && (
                    <button type="button" className="button ghost small" onPointerDown={keepFocus} onClick={onCancelEdit}>Cancelar</button>
                  )}
                </>
              ) : (
                <>
                  <button type="button" aria-label="Subir na fila" disabled={index === 0} onPointerDown={keepFocus} onClick={() => onChange(q => move(q, message.id, -1))}>↑</button>
                  <button type="button" aria-label="Descer na fila" disabled={index === queue.length - 1} onPointerDown={keepFocus} onClick={() => onChange(q => move(q, message.id, 1))}>↓</button>
                  <button type="button" onPointerDown={keepFocus} onClick={() => { if (collapsible) setShowAll(true); onEdit(message); }}>Editar</button>
                  {working && (
                    <button type="button" title="Para o turno atual e envia esta mensagem agora" onPointerDown={keepFocus} onClick={() => { onChange(q => toFront(q, message.id)); onSendNow(message.id); }}>
                      Parar e enviar
                    </button>
                  )}
                  <button type="button" aria-label={`Apagar da fila: ${message.text.slice(0, 30)}`} onPointerDown={keepFocus} onClick={() => onChange(q => removeAt(q, message.id))}>
                    <Icon name="x" />
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ol>
      {collapsible && (
        <button type="button" className="queue-toggle" aria-expanded={showAll} onPointerDown={keepFocus} onClick={() => setShowAll(current => !current)}>
          {showAll ? "Mostrar menos" : `Mostrar todas (${queue.length})`}
        </button>
      )}
    </section>
  );
}
