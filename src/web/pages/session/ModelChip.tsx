import { useEffect, useRef, useState } from "react";
import { Spinner } from "@juninmd/sonido";
import { Icon } from "../../app/Icon";
import { groupByFavorites } from "../../app/favorites";
import { filterModels, useModelOptions } from "../../app/models";
import { PickerDialog } from "../../app/PickerDialog";
import { PICKER_EMPTY, PICKER_ITEM, PICKER_ROW } from "../../app/ui";
import { useFavoriteModels } from "../../app/useFavoriteModels";

/** "provider/some-model" → "some-model": the chip stays short on a phone. */
export const shortModel = (value: string) => value.slice(value.lastIndexOf("/") + 1) || value;

const STAR = "grid w-12 flex-none cursor-pointer place-items-center rounded-(--radius) border border-line bg-surface-2";

/** Composer chip that opens a searchable list with the models configured in Providers. */
export function ModelChip({ value, onSelect }: { value: string; onSelect: (model: string) => void }) {
  const [open, setOpen] = useState(false);
  const [requested, setRequested] = useState(false);
  const models = useModelOptions(requested);
  const { favorites, toggle } = useFavoriteModels();
  const toggled = useRef<string | undefined>(undefined);
  // Starring moves a row between groups; keep the keyboard where the user was.
  useEffect(() => {
    if (!toggled.current) return;
    document.querySelector<HTMLElement>(`#model-sheet [data-model="${CSS.escape(toggled.current)}"] [data-star]`)?.focus();
    toggled.current = undefined;
  }, [favorites]);
  const options = [...new Set([...models.values, ...(value ? [value] : [])])];
  const current = value || models.defaultModel;

  return (
    <>
      <button id="model-picker" type="button" className="model-pill" aria-haspopup="dialog" onClick={() => { setRequested(true); setOpen(true); }}>
        <span className="model-pill-label">{value ? shortModel(value) : models.defaultModel ? shortModel(models.defaultModel) : "Modelo padrão"}</span><Icon name="chevron-down" className="icon tiny" />
      </button>
      <PickerDialog open={open} onOpenChange={setOpen} title="Selecionar modelo" label="Buscar modelo" placeholder="Buscar modelo" searchId="model-search" listId="model-sheet"
        onSubmit={query => { const [only, ...rest] = filterModels(options, query); if (only && !rest.length) { onSelect(only); setOpen(false); } }}>
        {query => {
          const shown = filterModels(options, query);
          if (!models.loaded) return <li className={PICKER_EMPTY}><Spinner size={16} label="Carregando modelos" /> Carregando modelos…</li>;
          if (!options.length) return <li className={PICKER_EMPTY}>Nenhum modelo configurado em Providers.</li>;
          if (!shown.length) return <li className={PICKER_EMPTY}>Nenhum modelo corresponde a “{query}”.</li>;
          const { starred, rest } = groupByFavorites(shown, favorites);
          const row = (option: string) => (
            <li key={option} className={PICKER_ITEM} data-model={option}>
              <button type="button" className={PICKER_ROW} aria-pressed={option === current} onClick={() => { onSelect(option); setOpen(false); }}>
                <span><strong>{shortModel(option)}</strong><small>{option}</small></span>
                {option === current && <Icon name="check" />}
              </button>
              <button type="button" data-star className={`${STAR} ${starred.includes(option) ? "border-warn/45 text-warn [&_.icon]:fill-current" : "text-fg-faint hover:border-line-strong hover:text-fg"}`} aria-pressed={starred.includes(option)}
                aria-label={`Favoritar ${option}`} onClick={() => { toggled.current = option; toggle(option); }}>
                <Icon name="star" />
              </button>
            </li>
          );
          const headed = (text: string) => <li key={`group:${text}`} className="px-1 pt-[0.45rem] pb-[0.1rem] text-caption font-semibold text-fg-faint">{text}</li>;
          return [
            ...(starred.length ? [headed("Favoritos"), ...starred.map(row)] : []),
            ...(starred.length && rest.length ? [headed("Todos os modelos")] : []),
            ...rest.map(row),
          ];
        }}
      </PickerDialog>
    </>
  );
}
