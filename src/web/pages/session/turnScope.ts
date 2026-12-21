export interface TurnScope {
  id: string;
  label: string;
}

export type TurnLike = {
  id: string;
  started_at?: string | null;
  startedAt?: string | null;
  checkpoint?: string | null;
  rewound_at?: string | null;
  rewoundAt?: string | null;
};

/** Turns that can be compared: they have a checkpoint and were not undone; oldest first. */
export function turnScopes(turns: readonly TurnLike[], time: (iso: string) => string): TurnScope[] {
  return turns
    .filter(turn => turn.checkpoint && !(turn.rewound_at ?? turn.rewoundAt))
    .sort((a, b) => ((a.started_at ?? a.startedAt) ?? "").localeCompare((b.started_at ?? b.startedAt) ?? ""))
    .map((turn, index) => {
      const started = turn.started_at ?? turn.startedAt;
      return { id: turn.id, label: `Turno ${index + 1}${started ? ` · ${time(started)}` : ""}` };
    });
}
