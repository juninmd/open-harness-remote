/** Shared reachability flag updated by the fetch wrapper, so offline and server outages read differently. */
let connected = true;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function markConnected(): void {
  if (connected) return;
  connected = true;
  emit();
}

export function markDisconnected(): void {
  if (!connected) return;
  connected = false;
  emit();
}

export function isServerConnected(): boolean {
  return connected;
}

/** Test helper: returns the store to the optimistic startup state. */
export function resetConnectionState(): void {
  connected = true;
  emit();
}

export function subscribeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const OFFLINE_NOTICE = "Sem internet neste aparelho. A sessão continua no servidor e volta quando a rede voltar.";
export const SERVER_UNREACHABLE_NOTICE = "Conexão perdida com o servidor. Reconectando… a sessão continua no servidor.";

export function connectionMessage(input: { online: boolean; connected: boolean; late?: boolean }): string | null {
  if (input.online && input.connected) return null;
  if (!input.online) return OFFLINE_NOTICE;
  return input.late ? SERVER_UNREACHABLE_NOTICE : null;
}
