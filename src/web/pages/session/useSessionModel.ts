import { useCallback, useEffect, useState } from "react";
import { errorMessage, postJson } from "../../app/api";
import { recallChoice, rememberChoice } from "../../app/last-choice";
import { splitModel } from "../../app/models";

/**
 * The model shown on the composer chip. While the executor is still starting the choice is only
 * remembered (and sent with the queued prompt, defaulting to the last model used); once running
 * it is applied to the conversation.
 */
export function useSessionModel(id: string, running: boolean, current: string | null, onError: (message: string) => void) {
  const [chosen, setChosen] = useState("");
  // Once the conversation reports its real model it wins (the Inspector or another tab may have changed it);
  // until then a choice made while the executor was starting must survive the switch to running.
  useEffect(() => { if (running && current) setChosen(""); }, [running, current]);
  const choose = useCallback(async (value: string) => {
    const target = splitModel(value);
    if (!target) return;
    const previous = chosen;
    setChosen(value);
    rememberChoice("model", value);
    if (!running) return;
    try { await postJson(`/api/sessions/${id}/model`, target); onError(""); }
    catch (failure) { setChosen(previous); onError(errorMessage(failure, "Não foi possível trocar o modelo.")); }
  }, [id, running, chosen, onError]);
  // Running: what the conversation really uses. Starting: the model that will be applied with the queued prompt.
  return { model: chosen || (running ? current : recallChoice("model")) || "", choose };
}
