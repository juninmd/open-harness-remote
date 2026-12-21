import { useEffect, useRef } from "react";
import { errorMessage, postJson } from "../../app/api";
import { splitModel } from "../../app/models";
import { stashTask, takeTask } from "../../app/pending-task";

/** Applies the model and sends the first prompt chosen on the create screen, once, when the executor is running. */
export function usePendingTask(id: string, running: boolean, onSent: (model: string) => void, onError: (message: string) => void) {
  const handlers = useRef({ onSent, onError });
  handlers.current = { onSent, onError };
  useEffect(() => {
    if (!running) return;
    const task = takeTask(id);
    if (!task) return;
    void (async () => {
      try {
        const target = task.model ? splitModel(task.model) : undefined;
        if (target) await postJson(`/api/sessions/${id}/model`, target);
        await postJson(`/api/sessions/${id}/prompt`, { text: task.prompt });
        handlers.current.onSent(task.model);
      } catch (failure) {
        stashTask(id, task);
        handlers.current.onError(`${errorMessage(failure, "Não foi possível enviar a tarefa.")} A tarefa foi mantida: recarregue a página para tentar de novo.`);
      }
    })();
  }, [id, running]);
}
