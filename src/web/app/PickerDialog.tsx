import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, SearchField } from "@juninmd/sonido";

/** Searchable list in a Sonido dialog: the body mounts only while open, so the query resets on every opening. */
export function PickerDialog({ open, onOpenChange, title, label, placeholder, searchId, listId, onSubmit, children, footer }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  label: string;
  placeholder?: string;
  searchId: string;
  listId: string;
  /** Enter in the search box: the parent decides what a single match means. */
  onSubmit?: (query: string) => void;
  children: (query: string) => ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} className="picker-dialog" footer={open ? footer : undefined}>
      {open && <PickerBody label={label} placeholder={placeholder} searchId={searchId} listId={listId} onSubmit={onSubmit}>{children}</PickerBody>}
    </Dialog>
  );
}

function PickerBody({ label, placeholder, searchId, listId, onSubmit, children }: {
  label: string; placeholder?: string; searchId: string; listId: string; onSubmit?: (query: string) => void; children: (query: string) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const list = useRef<HTMLUListElement>(null);
  // A phone keyboard would cover half the list, so only desktop pointers focus the search box on open.
  const [autoFocus] = useState(() => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches);
  useEffect(() => { list.current?.scrollTo?.({ top: 0 }); }, [query]);
  return (
    <div className="grid gap-[0.6rem]">
      <SearchField
        id={searchId}
        label={label}
        placeholder={placeholder}
        autoComplete="off"
        autoFocus={autoFocus}
        value={query}
        onChange={setQuery}
        onArrowDown={() => list.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus()}
        onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); onSubmit?.(query); } }}
      />
      <ul id={listId} ref={list} className="m-0 grid max-h-[min(24rem,55dvh)] list-none gap-[0.35rem] overflow-y-auto p-0">{children(query)}</ul>
    </div>
  );
}
