import { useState, type DragEvent, type FormEvent } from "react";
import { ChevronDown, Folder, Images, Inbox, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { FOLDER_NAME_MAX } from "./account-organization";
import { ALL_FOLDERS, countLabel, draggedMedia, dragHasFiles, dragHasMedia, mediaFolderNameError, type FolderSummary } from "./media-folders";
import { MediaPreview } from "./MediaPreview";
import "./media-folders.css";

/** Two lines of folders on a computer. The rest appears on request. */
const SHORT_LIST = 8;
export type FolderTask =
  /** `move` holds the videos that go to the folder as soon as it exists. */
  | { type: "create"; move?: string[] }
  | { type: "rename"; name: string }
  | { type: "delete"; name: string };

type ShelfProps = {
  all: FolderSummary;
  none: FolderSummary;
  folders: FolderSummary[];
  open: string;
  /** Folders cannot change while files that already have a destination are being sent. */
  locked: boolean;
  onOpen: (name: string) => void;
  onTask: (task: FolderTask) => void;
  onDropMedia: (ids: string[], folder: string) => void;
  onDropFiles: (files: File[], folder: string) => void;
};

export function FolderShelf({ all, none, folders, open, locked, onOpen, onTask, onDropMedia, onDropFiles }: ShelfProps) {
  const [expanded, setExpanded] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const showNone = none.count + none.hidden > 0 || open === "";
  const room = SHORT_LIST - (showNone ? 2 : 1);
  const folded = folders.length > room && !expanded;
  // The open folder never hides behind "show all".
  const listed = folded
    ? folders.filter((folder, index) => index < room || folder.name === open)
    : folders;

  function dropTarget(name: string) {
    const accepts = (event: DragEvent) => dragHasFiles(event) || (dragHasMedia(event) && name !== open);
    return {
      onDragOver: (event: DragEvent) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(name);
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setOver(null);
      },
      onDrop: (event: DragEvent) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(null);
        if (dragHasFiles(event)) return onDropFiles(Array.from(event.dataTransfer.files), name);
        onDropMedia(draggedMedia(event), name);
      },
    };
  }

  function card(folder: FolderSummary, label: string, Icon: typeof Folder) {
    const named = Boolean(folder.name) && folder.name !== ALL_FOLDERS;
    return (
      <li
        key={folder.name || "__none__"}
        className={`ig-folder-card ${open === folder.name ? "is-open" : ""} ${over === folder.name ? "is-over" : ""}`}
        {...(folder.name === ALL_FOLDERS ? {} : dropTarget(folder.name))}
      >
        <button type="button" className="ig-folder-open" aria-pressed={open === folder.name} title={label} onClick={() => onOpen(folder.name)}>
          <span className="ig-folder-cover" aria-hidden="true">
            {named && folder.cover ? <MediaPreview url={folder.cover} label="" minimal /> : <Icon size={16} />}
          </span>
          <span className="ig-folder-text">
            <strong>{label}</strong>
            <small>{!folder.count && folder.hidden ? `${folder.hidden} oculta${folder.hidden === 1 ? "" : "s"}` : countLabel(folder.count)}</small>
          </span>
        </button>
        {named && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="ig-folder-more" aria-label={`Opções da pasta ${folder.name}`} title="Opções da pasta">
                <MoreHorizontal size={15} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {locked && <p className="max-w-52 px-2 py-1.5 text-xs text-muted-foreground">Espere os envios terminarem para mudar a pasta.</p>}
              <DropdownMenuItem disabled={locked} onSelect={() => onTask({ type: "rename", name: folder.name })}>
                <Pencil size={14} aria-hidden="true" /> Renomear
              </DropdownMenuItem>
              <DropdownMenuItem disabled={locked} className="text-destructive focus:text-destructive" onSelect={() => onTask({ type: "delete", name: folder.name })}>
                <Trash2 size={14} aria-hidden="true" /> Excluir pasta
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </li>
    );
  }

  return (
    <nav aria-label="Pastas da biblioteca" className="ig-folder-shelf">
      <ul>
        {card(all, "Todas", Images)}
        {showNone && card(none, "Sem pasta", Inbox)}
        {listed.map((folder) => card(folder, folder.name, Folder))}
      </ul>
      {folders.length > room && (
        <button type="button" className="ig-folder-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Mostrar menos" : `Ver todas as ${folders.length} pastas`}
          <ChevronDown size={13} aria-hidden="true" />
        </button>
      )}
    </nav>
  );
}

type DialogProps = {
  task: FolderTask;
  names: string[];
  busy: boolean;
  /** What deleting this folder affects. */
  impact: { media: number; captions: number; flows: string[] };
  onClose: () => void;
  onSubmit: (name: string) => void;
};

export function FolderDialog({ task, names, busy, impact, onClose, onSubmit }: DialogProps) {
  const current = task.type === "create" ? "" : task.name;
  const [name, setName] = useState(current);
  const [error, setError] = useState("");
  const close = (open: boolean) => { if (!open && !busy) onClose(); };

  if (task.type === "delete") {
    return (
      <AlertDialog open onOpenChange={close}>
        <AlertDialogContent className="w-[calc(100%_-_2rem)] max-w-md rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Excluir a pasta “{task.name}”?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p>
                  {impact.media === 0 ? "A pasta está vazia."
                    : impact.media === 1 ? "A mídia dela não é apagada: ela vai para Sem pasta."
                      : `As ${impact.media} mídias dela não são apagadas: elas vão para Sem pasta.`}
                </p>
                {impact.captions > 0 && <p>{impact.captions === 1 ? "A legenda sorteada" : `As ${impact.captions} legendas sorteadas`} desta pasta também {impact.captions === 1 ? "sai" : "saem"}.</p>}
                {impact.flows.length > 0 && (
                  <p>
                    {impact.flows.length === 1 ? `O fluxo ${impact.flows[0]} usa` : `Os fluxos ${impact.flows.join(", ")} usam`} essas legendas.
                    O que já está na fila não muda, mas nas próximas voltas os vídeos desta pasta saem com a legenda padrão.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => onSubmit("")}>{busy ? "Excluindo…" : "Excluir pasta"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  const creating = task.type === "create";
  const moving = creating ? task.move?.length ?? 0 : 0;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (name.trim() === current) return onClose();
    const problem = mediaFolderNameError(name, names, current);
    if (problem) setError(problem);
    else onSubmit(name.trim());
  }
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{creating ? "Nova pasta" : "Renomear pasta"}</DialogTitle>
          <DialogDescription className={moving ? "text-xs" : "sr-only"}>
            {moving ? `${countLabel(moving)} ${moving === 1 ? "vai" : "vão"} para ela.` : creating ? "Escolha o nome da pasta." : `Novo nome para ${current}.`}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={submit}>
          <Input
            autoFocus
            aria-label="Nome da pasta"
            aria-invalid={Boolean(error)}
            placeholder="Ex.: Ofertas, Bastidores"
            maxLength={FOLDER_NAME_MAX}
            value={name}
            onChange={(event) => { setName(event.target.value); setError(""); }}
          />
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>Cancelar</Button>
            <Button type="submit" size="sm" disabled={busy || !name.trim()}>{busy ? "Salvando…" : creating ? "Criar pasta" : "Salvar"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
