import { useMemo, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Circle,
  Clapperboard,
  Image as ImageIcon,
  Images,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Smartphone,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LocalMediaPreviews } from "./LocalMediaPreviews";
import { MediaPreview } from "./MediaPreview";
import type { Format } from "./model";

type AccountOption = { id: string; username: string };
type ConnectionInfo = {
  account_id: string;
  paused: boolean;
  reconnect_required: boolean;
};

const FORMAT_OPTIONS: {
  value: Format;
  label: string;
  hint: string;
  accept: string;
  icon: typeof ImageIcon;
}[] = [
  {
    value: "Reel",
    label: "Reel",
    hint: "1 vídeo MP4 (até 100 MB).",
    accept: "video/mp4",
    icon: Clapperboard,
  },
  {
    value: "Feed",
    label: "Feed",
    hint: "1 imagem JPG/PNG (PNG é convertido para JPG).",
    accept: "image/jpeg,image/png",
    icon: ImageIcon,
  },
  {
    value: "Story",
    label: "Story",
    hint: "1 foto JPG/PNG ou vídeo MP4 (conta empresarial).",
    accept: "image/jpeg,image/png,video/mp4",
    icon: Smartphone,
  },
  {
    value: "Carrossel",
    label: "Carrossel",
    hint: "2 a 10 fotos JPG/PNG na ordem desejada.",
    accept: "image/jpeg,image/png",
    icon: Images,
  },
];

const fieldClass =
  "w-full h-10 rounded-[10px] border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function toLocalDateTimeInput(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

export function PostComposer({
  accounts,
  accountsLoading,
  connection,
  accountId,
  onAccountChange,
  format,
  onFormatChange,
  caption,
  onCaptionChange,
  media,
  onMediaChange,
  chosenFiles,
  onFilesSelected,
  time,
  onTimeChange,
  newToken,
  onNewTokenChange,
  busy,
  hasLoadError,
  isEditing,
  onReset,
  onSaveDraft,
  onSchedule,
  onTogglePause,
  onVerifyConnection,
  onReconnectToken,
}: {
  accounts: AccountOption[];
  accountsLoading: boolean;
  connection: ConnectionInfo | undefined;
  accountId: string;
  onAccountChange: (id: string) => void;
  format: Format;
  onFormatChange: (format: Format) => void;
  caption: string;
  onCaptionChange: (value: string) => void;
  media: string;
  onMediaChange: (value: string) => void;
  chosenFiles: File[];
  onFilesSelected: (files: File[]) => void;
  time: string;
  onTimeChange: (value: string) => void;
  newToken: string;
  onNewTokenChange: (value: string) => void;
  busy: boolean;
  hasLoadError: boolean;
  isEditing: boolean;
  onReset: () => void;
  onSaveDraft: () => void;
  onSchedule: () => void;
  onTogglePause: () => void;
  onVerifyConnection: () => void;
  onReconnectToken: () => void;
}) {
  const [showLinkInput, setShowLinkInput] = useState(false);

  const mediaList = useMemo(
    () =>
      media
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean),
    [media],
  );

  const activeFormat =
    FORMAT_OPTIONS.find((item) => item.value === format) ?? FORMAT_OPTIONS[0];
  const selectedAccount = accounts.find((a) => a.id === accountId);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const accountReady = Boolean(
    connection && !connection.reconnect_required && !connection.paused,
  );
  const mediaReady =
    format === "Carrossel"
      ? mediaList.length >= 2 && mediaList.length <= 10
      : mediaList.length === 1;
  const parsedTime = time ? Date.parse(time) : NaN;
  const timeReady = Number.isFinite(parsedTime) && parsedTime > Date.now();

  const applyPreset = (mode: "15m" | "1h" | "3h" | "tomorrow9") => {
    const target = new Date();
    if (mode === "15m") target.setMinutes(target.getMinutes() + 15);
    else if (mode === "1h") target.setHours(target.getHours() + 1);
    else if (mode === "3h") target.setHours(target.getHours() + 3);
    else {
      target.setDate(target.getDate() + 1);
      target.setHours(9, 0, 0, 0);
    }
    onTimeChange(toLocalDateTimeInput(target));
  };

  const removeMediaAt = (index: number) => {
    const next = mediaList.filter((_, i) => i !== index);
    onMediaChange(next.join("\n"));
  };

  return (
    <div className="grid gap-5 xl:grid-cols-12 items-start">
      {/* Left: Main Composer */}
      <section className="operation-panel xl:col-span-7 space-y-5 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
          <div>
            <h2 className="text-base font-semibold">
              {isEditing ? "Editar rascunho" : "Preparar postagem"}
            </h2>
            <p className="text-xs text-muted-foreground">
              Escolha a conta, o formato, a mídia e o horário de envio.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={onReset}
          >
            <Plus className="mr-1 h-4 w-4" />
            Nova
          </Button>
        </div>

        {/* 1. Account & Connection Status */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="ig-account">1. Conta de destino</Label>
            {connection && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                  connection.reconnect_required
                    ? "border-destructive/40 bg-destructive/10 text-destructive"
                    : connection.paused
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
                      : "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                }`}
              >
                {connection.reconnect_required
                  ? "Reconexão necessária"
                  : connection.paused
                    ? "Automação pausada"
                    : "Conta conectada"}
              </span>
            )}
          </div>
          <select
            id="ig-account"
            className={fieldClass}
            value={accountId}
            onChange={(e) => onAccountChange(e.target.value)}
          >
            <option value="">Selecione uma conta</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                @{a.username}
              </option>
            ))}
          </select>
          {!accounts.length && !accountsLoading && (
            <p className="text-xs text-muted-foreground">
              Nenhuma conta conectada ainda. Clique em “Conectar conta” acima
              para adicionar seu Instagram.
            </p>
          )}
          {connection && (
            <details className="rounded-lg border border-border/70 bg-background/40 px-3 py-2 text-xs">
              <summary className="cursor-pointer select-none font-medium text-muted-foreground hover:text-foreground">
                Gerenciar conexão da conta
              </summary>
              <div className="mt-3 space-y-3">
                <p className="text-muted-foreground">
                  Ao retomar, postagens atrasadas também entram na fila. Cancele
                  as que não deseja enviar antes de retomar.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={onTogglePause}
                  >
                    {connection.paused ? "Retomar" : "Pausar"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={onVerifyConnection}
                  >
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                    Verificar conexão
                  </Button>
                </div>
                <div className="space-y-1.5 border-t border-border/60 pt-2.5">
                  <Label htmlFor="ig-token" className="text-xs">
                    Atualizar token manualmente
                  </Label>
                  <div className="flex flex-wrap gap-2">
                    <Input
                      id="ig-token"
                      type="password"
                      autoComplete="off"
                      placeholder="Cole o novo token"
                      className="h-8 flex-1 text-xs"
                      value={newToken}
                      onChange={(e) => onNewTokenChange(e.target.value)}
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !newToken}
                      onClick={onReconnectToken}
                    >
                      Atualizar conexão
                    </Button>
                  </div>
                </div>
              </div>
            </details>
          )}
        </div>

        {/* 2. Format Segmented Control */}
        <div className="space-y-2">
          <Label>2. Formato</Label>
          <div
            role="radiogroup"
            aria-label="Formato da postagem"
            className="grid grid-cols-2 gap-2 sm:grid-cols-4"
          >
            {FORMAT_OPTIONS.map((option) => {
              const Icon = option.icon;
              const active = format === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => onFormatChange(option.value)}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-xs font-medium transition-colors ${
                    active
                      ? "border-primary bg-primary/15 text-foreground"
                      : "border-border bg-background/40 text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">{activeFormat.hint}</p>
        </div>

        {/* 3. Media Upload */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="ig-upload">3. Mídia</Label>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground underline hover:text-foreground"
              onClick={() => setShowLinkInput((prev) => !prev)}
            >
              <Link2 className="h-3 w-3" aria-hidden="true" />
              {showLinkInput ? "Ocultar links HTTPS" : "Usar link HTTPS"}
            </button>
          </div>
          <label
            htmlFor="ig-upload"
            className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-background/40 px-4 py-5 text-center transition-colors hover:border-primary/60 hover:bg-background/70"
          >
            <Upload className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            <span className="text-xs font-medium text-foreground">
              {busy ? "Enviando arquivo…" : "Clique para enviar fotos ou vídeos"}
            </span>
            <span className="text-[11px] text-muted-foreground">
              JPG, PNG ou MP4 até 100 MB · metadados removidos automaticamente
            </span>
            <Input
              id="ig-upload"
              type="file"
              accept={activeFormat.accept}
              multiple={format === "Carrossel"}
              disabled={busy}
              className="sr-only"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length) onFilesSelected(files);
              }}
            />
          </label>
          <LocalMediaPreviews files={chosenFiles} />
          {mediaList.length > 0 && (
            <div className="space-y-1.5">
              {mediaList.map((url, index) => (
                <div
                  key={`${url}-${index}`}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/50 px-2.5 py-1.5 text-xs"
                >
                  <span className="truncate text-muted-foreground">
                    Mídia {index + 1} · {url.replace(/^storage:\/\//, "")}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remover mídia ${index + 1}`}
                    disabled={busy}
                    onClick={() => removeMediaAt(index)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {showLinkInput && (
            <div className="space-y-1.5">
              <Label htmlFor="ig-media" className="text-xs">
                Links HTTPS diretos (um por linha)
              </Label>
              <Textarea
                id="ig-media"
                rows={3}
                placeholder="https://… (um link por linha)"
                value={media}
                onChange={(e) => onMediaChange(e.target.value)}
              />
            </div>
          )}
        </div>

        {/* 4. Caption */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="ig-caption">4. Legenda</Label>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {caption.length}/2.200
            </span>
          </div>
          {format === "Story" ? (
            <p className="rounded-lg border border-border/60 bg-background/40 px-3 py-2 text-xs text-muted-foreground">
              Stories são publicados sem legenda no Instagram.
            </p>
          ) : (
            <Textarea
              id="ig-caption"
              rows={4}
              maxLength={2200}
              placeholder="Escreva a legenda da publicação…"
              value={caption}
              onChange={(e) => onCaptionChange(e.target.value)}
            />
          )}
        </div>

        {/* 5. Schedule Date & Quick Presets */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="ig-time">5. Data e horário de publicação</Label>
            <span className="text-[11px] text-muted-foreground">
              Fuso: {timeZone}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["15m", "+15 min"],
                ["1h", "+1 hora"],
                ["3h", "+3 horas"],
                ["tomorrow9", "Amanhã 09:00"],
              ] as const
            ).map(([preset, label]) => (
              <Button
                key={preset}
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                disabled={busy}
                onClick={() => applyPreset(preset)}
              >
                {label}
              </Button>
            ))}
          </div>
          <Input
            id="ig-time"
            type="datetime-local"
            value={time}
            onChange={(e) => onTimeChange(e.target.value)}
          />
        </div>
      </section>

      {/* Right: Live Preview + Readiness Checklist + Actions */}
      <aside className="operation-panel xl:col-span-5 space-y-4 rounded-2xl p-5 xl:sticky xl:top-4">
        <div>
          <h3 className="text-sm font-semibold">Resumo e prévia</h3>
          <p className="text-xs text-muted-foreground">
            Confira se tudo está pronto antes de enviar para a fila automática.
          </p>
        </div>

        {/* Media Preview */}
        {mediaList.length > 0 ? (
          <section
            aria-label="Prévia da postagem"
            className="flex flex-wrap gap-2.5 rounded-xl border border-border/70 bg-background/40 p-3"
          >
            {mediaList.map((url, index) => (
              <MediaPreview
                key={`${url}-${index}`}
                url={url}
                label={`Mídia ${index + 1} da postagem`}
              />
            ))}
          </section>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-xl border border-border/60 bg-background/30 px-4 py-8 text-center">
            <ImageIcon
              className="mb-2 h-6 w-6 text-muted-foreground/60"
              aria-hidden="true"
            />
            <p className="text-xs text-muted-foreground">
              A prévia da mídia aparecerá aqui assim que você enviar um arquivo.
            </p>
          </div>
        )}

        {/* Checklist */}
        <ul className="space-y-2 rounded-xl border border-border/70 bg-background/40 p-3 text-xs">
          <li className="flex items-center gap-2">
            {accountReady ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <span>
              Conta:{" "}
              <strong>
                {selectedAccount ? `@${selectedAccount.username}` : "Não selecionada"}
              </strong>
              {connection?.paused
                ? " (pausada)"
                : connection?.reconnect_required
                  ? " (reconexão necessária)"
                  : ""}
            </span>
          </li>
          <li className="flex items-center gap-2">
            {mediaReady ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <span>
              Mídia:{" "}
              <strong>
                {mediaList.length > 0
                  ? `${mediaList.length} arquivo(s) · ${format}`
                  : format === "Carrossel"
                    ? "Envie de 2 a 10 fotos"
                    : "Nenhuma mídia enviada"}
              </strong>
            </span>
          </li>
          <li className="flex items-center gap-2">
            {timeReady ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            ) : (
              <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
            <span>
              Horário:{" "}
              <strong>
                {time && Number.isFinite(parsedTime)
                  ? new Date(parsedTime).toLocaleString("pt-BR", {
                      dateStyle: "short",
                      timeStyle: "short",
                    })
                  : "Escolha data e hora futuras"}
              </strong>
            </span>
          </li>
        </ul>

        {connection && (connection.paused || connection.reconnect_required) && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {connection.reconnect_required
                ? "Reconecte esta conta antes de agendar."
                : "Esta conta está pausada. Retome a conexão para agendar."}
            </span>
          </div>
        )}

        <div className="flex flex-col gap-2 pt-1">
          <Button
            type="button"
            className="w-full"
            disabled={busy || hasLoadError || !accountReady}
            onClick={onSchedule}
          >
            {busy ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <CalendarClock className="mr-2 h-4 w-4" />
            )}
            Agendar postagem
          </Button>
          <Button
            type="button"
            className="w-full"
            variant="outline"
            disabled={busy || hasLoadError || !accountId}
            onClick={onSaveDraft}
          >
            Salvar rascunho
          </Button>
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          A publicação ocorre automaticamente mesmo com o navegador fechado. A
          fila é verificada a cada minuto.
        </p>
      </aside>
    </div>
  );
}
