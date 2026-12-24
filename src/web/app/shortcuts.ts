export type ShortcutGroup = {
  title: string;
  items: { label: string; keys: string[]; hint?: string }[];
};

/** Keyboard help shown by `?`, Cmd/Ctrl+/ and the command palette. */
export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: "Geral",
    items: [
      { label: "Paleta de comandos", hint: "Busca sessões e ações", keys: ["Ctrl/⌘", "K"] },
      { label: "Mostrar atalhos", hint: "Ou aperte ? fora de campos de texto", keys: ["Ctrl/⌘", "/"] },
      { label: "Fechar paleta ou diálogo", keys: ["Esc"] },
    ],
  },
  {
    title: "Conversa",
    items: [
      { label: "Enviar mensagem", keys: ["Enter"] },
      { label: "Nova linha", keys: ["Shift", "Enter"] },
      { label: "Histórico de prompts", keys: ["↑", "↓"] },
      { label: "Guardar rascunho no stash", keys: ["Alt", "S"] },
      { label: "Editar a última mensagem da fila", keys: ["Alt", "↑"] },
      { label: "Parar e enviar a fila agora", keys: ["Ctrl/⌘", "Shift", "Enter"] },
      { label: "Buscar na conversa", keys: ["Ctrl/⌘", "F"] },
    ],
  },
  {
    title: "Revisão do diff",
    items: [
      { label: "Próximo / anterior arquivo", keys: ["j", "k"] },
      { label: "Marcar visto e avançar", keys: ["v"] },
      { label: "Próximo não visto", keys: ["u"] },
      { label: "Comentar na linha alterada", keys: ["c"] },
      { label: "Buscar no diff", keys: ["Ctrl/⌘", "F"] },
    ],
  },
];
