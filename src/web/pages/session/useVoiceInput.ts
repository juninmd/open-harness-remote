import { useCallback, useRef, useState } from "react";
import { stopReading } from "./speech";

type SpeechResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };
type SpeechEvent = { resultIndex: number; results: ArrayLike<SpeechResult> };
type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
const speechWindow = window as Window & { SpeechRecognition?: SpeechRecognitionConstructor; webkitSpeechRecognition?: SpeechRecognitionConstructor };
const SpeechRecognitionImpl = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;

/** Browser dictation. `onText` receives each finalized phrase; interim text only shows in the status line. */
export function useVoiceInput(onText: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState("");
  const recognition = useRef<SpeechRecognitionLike | undefined>(undefined);
  const textRef = useRef(onText);
  textRef.current = onText;

  const stopVoice = useCallback(() => {
    const active = recognition.current;
    recognition.current = undefined;
    active?.stop();
  }, []);

    function stopListeningUi() {
      recognition.current = undefined;
      setListening(false);
    }

    function toggleVoice() {
      if (!SpeechRecognitionImpl) return;
      if (recognition.current) {
        recognition.current.stop();
        return;
      }
      // The mic would otherwise transcribe a reply being read aloud.
      stopReading();
      const active = new SpeechRecognitionImpl();
      active.lang = navigator.language || "pt-BR";
      active.interimResults = true;
      active.continuous = true;
      active.onresult = event => {
        let finalText = "";
        let interimText = "";
        for (let index = event.resultIndex; index < event.results.length; index++) {
          const result = event.results[index];
          if (!result) continue;
          const transcript = result[0]?.transcript ?? "";
          if (result.isFinal) finalText += transcript;
          else interimText += transcript;
        }
        if (finalText) textRef.current(finalText);
        setVoiceStatus(interimText ? `Ouvindo: ${interimText}` : "");
      };
      active.onerror = event => {
        setVoiceStatus(event.error === "not-allowed" ? "Permita o acesso ao microfone nas configurações do navegador." : `Ditado interrompido (${event.error}).`);
      };
      active.onend = () => {
        if (recognition.current !== active) return;
        stopListeningUi();
        setVoiceStatus(status => (status.startsWith("Ouvindo:") ? "" : status));
      };
      recognition.current = active;
      setListening(true);
      setVoiceStatus("Fale para inserir texto no campo da mensagem…");
      try {
        active.start();
      } catch {
        stopListeningUi();
        setVoiceStatus("Não foi possível iniciar o ditado. Verifique a permissão do microfone.");
      }
    }

  return { listening, voiceStatus, toggleVoice, stopVoice, supported: Boolean(SpeechRecognitionImpl) };
}
