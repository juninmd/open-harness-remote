import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Dialog } from "@juninmd/sonido";

export type PrRequest = { title: string; body: string; note?: string; resolve: (value?: { title: string; body: string }) => void };

/** Modal for the "Criar PR/MR" action; resolves the pending request with the input or undefined on cancel. */
export function PrDialog({ request }: { request: PrRequest | undefined }) {
  const titleInput = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const current = useRef(request);
  current.current = request;

  useEffect(() => {
    if (!request) return;
    setTitle(request.title);
    setBody(request.body);
    titleInput.current?.focus();
  }, [request]);

  function finish(value?: { title: string; body: string }) {
    current.current?.resolve(value);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = title.trim();
    if (value) finish({ title: value, body });
  }

  return (
    <Dialog
      open={Boolean(request)}
      onOpenChange={open => { if (!open) finish(); }}
      title="Criar pull request"
      description="A branch da sessão será enviada e um PR/MR será aberto no repositório."
      className="pr-dialog"
      footer={<>
        <Button id="pr-cancel" variant="ghost" onClick={() => finish()}>Cancelar</Button>
        <Button id="pr-submit" type="submit" form="pr-form" variant="primary">Enviar branch e criar</Button>
      </>}
    >
      <form id="pr-form" onSubmit={submit}>
        {request?.note && <p id="pr-note" className="muted" role="note">{request.note}</p>}
        <label htmlFor="pr-title">Título</label>
        <input id="pr-title" ref={titleInput} required maxLength={256} autoComplete="off" value={title} onChange={event => setTitle(event.target.value)} />
        <label htmlFor="pr-body">Descrição</label>
        <textarea id="pr-body" rows={6} maxLength={8000} value={body} onChange={event => setBody(event.target.value)} />
      </form>
    </Dialog>
  );
}
