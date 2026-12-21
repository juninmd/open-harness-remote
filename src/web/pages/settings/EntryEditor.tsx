import { objectValue } from "./helpers";

export type Entry = {
  key: number;
  name: string;
  description: string;
  /** Command template. */
  body: string;
  /** Unknown properties preserved across edits. */
  extras: Record<string, unknown>;
  fresh?: boolean;
};

let nextKey = 1;

export function entriesFrom(value: unknown): Entry[] {
  return Object.entries(objectValue(value)).map(([name, raw]) => {
    const base = { ...objectValue(raw) };
    return {
      key: nextKey++,
      name,
      description: typeof base.description === "string" ? base.description : "",
      body: typeof base.template === "string" ? base.template : "",
      extras: base,
    };
  });
}

export function newEntry(existing: Entry[]): Entry {
  const names = new Set(existing.map(entry => entry.name.trim()));
  let suffix = existing.length + 1;
  while (names.has(`command-${suffix}`)) suffix++;
  return { key: nextKey++, name: `command-${suffix}`, description: "", body: "", extras: {}, fresh: true };
}

export function collectEntries(entries: Entry[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const entry of entries) {
    const name = entry.name.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw new Error("Informe um ID válido para o comando.");
    if (result[name]) throw new Error(`O ID “${name}” está duplicado.`);
    const description = entry.description.trim();
    const base = { ...entry.extras };
    if (description) base.description = description;
    else delete base.description;
    const body = entry.body.trim();
    if (!body) throw new Error(`O comando /${name} precisa de um template.`);
    base.template = body;
    result[name] = base;
  }
  return result;
}

export function EntryList({ entries, onChange }: { entries: Entry[]; onChange: (entries: Entry[]) => void }) {
  const patch = (key: number, change: Partial<Entry>) => onChange(entries.map(entry => (entry.key === key ? { ...entry, ...change, fresh: false } : entry)));
  return (
    <div className="editor-list">
      {entries.map(entry => (
        <article className="editor-entry" key={entry.key}>
          <div className="quota-header">
            <span />
            <button type="button" className="quiet editor-remove" onClick={() => onChange(entries.filter(item => item.key !== entry.key))}>Remover</button>
          </div>
          <div className="editor-grid">
            <label className="editor-field">
              Nome do comando
              <input className="editor-name" autoFocus={entry.fresh} aria-label="Nome do comando" value={entry.name} onChange={event => patch(entry.key, { name: event.target.value })} />
            </label>
            <label className="editor-field">
              Descrição
              <input aria-label="Descrição" value={entry.description} onChange={event => patch(entry.key, { description: event.target.value })} />
            </label>
            <label className="editor-field">
              Template do prompt (use $ARGUMENTS)
              <textarea rows={3} aria-label="Template do prompt (use $ARGUMENTS)" value={entry.body} onChange={event => patch(entry.key, { body: event.target.value })} />
            </label>
          </div>
        </article>
      ))}
    </div>
  );
}
