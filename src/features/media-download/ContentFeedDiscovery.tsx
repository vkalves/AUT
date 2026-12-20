import { useEffect, useRef, useState } from "react";
import { Copy, ExternalLink, Plus, RefreshCw, Rss, Trash2, Video } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  fetchAllFeeds,
  loadSavedFeeds,
  normalizeFeedUrl,
  saveSavedFeeds,
  type ContentFeedSource,
  type FeedEntry,
} from "./content-feeds";

export function ContentFeedDiscovery({
  userId,
  onPickTikTokUrl,
}: {
  userId: string;
  onPickTikTokUrl: (url: string) => void;
}) {
  const [feeds, setFeeds] = useState<ContentFeedSource[]>(() => loadSavedFeeds(userId));
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [entries, setEntries] = useState<FeedEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setFeeds(loadSavedFeeds(userId));
    setEntries([]);
    setError("");
  }, [userId]);

  useEffect(() => () => controllerRef.current?.abort(), []);

  async function refreshFeeds(targetFeeds: ContentFeedSource[] = feeds) {
    if (!targetFeeds.length) {
      setEntries([]);
      setError("");
      return;
    }
    controllerRef.current?.abort();
    const active = new AbortController();
    controllerRef.current = active;
    setLoading(true);
    setError("");
    try {
      const result = await fetchAllFeeds(targetFeeds, active.signal);
      if (active.signal.aborted) return;
      setEntries(result.entries);
      if (result.errors.length) {
        setError(result.errors[0]);
      }
    } catch (err) {
      if (!active.signal.aborted) {
        setError(err instanceof Error ? err.message : "Não foi possível atualizar os feeds.");
      }
    } finally {
      if (controllerRef.current === active) {
        controllerRef.current = null;
        setLoading(false);
      }
    }
  }

  function handleAddFeed(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    try {
      const normalized = normalizeFeedUrl(url);
      if (feeds.some((item) => item.url === normalized)) {
        setError("Este feed já está salvo.");
        return;
      }
      const cleanLabel = label.trim() || new URL(normalized).hostname.replace(/^www\./, "");
      const next: ContentFeedSource[] = [
        ...feeds,
        { id: crypto.randomUUID?.() || String(Date.now()), label: cleanLabel.slice(0, 50), url: normalized },
      ];
      setFeeds(next);
      saveSavedFeeds(userId, next);
      setLabel("");
      setUrl("");
      toast.success(`Feed "${cleanLabel}" adicionado.`);
      void refreshFeeds(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "URL de feed inválida.");
    }
  }

  function handleRemoveFeed(id: string) {
    const next = feeds.filter((item) => item.id !== id);
    setFeeds(next);
    saveSavedFeeds(userId, next);
    if (!next.length) {
      setEntries([]);
    }
  }

  async function copyTitle(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Título copiado para a área de transferência.");
    } catch {
      toast.error("Não foi possível copiar.");
    }
  }

  return (
    <section
      aria-label="Descoberta de conteúdo via RSS e RSSHub"
      className="space-y-4 rounded-xl border bg-card p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Rss className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            Descoberta de conteúdo (RSS / RSSHub)
          </h2>
          <p className="text-xs text-muted-foreground">
            Monitore fontes RSS, canais do YouTube ou rotas do RSSHub para encontrar ideias e links sem sair da Avança.
          </p>
        </div>
        {feeds.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => void refreshFeeds()}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            {loading ? "Atualizando…" : "Atualizar feeds"}
          </Button>
        )}
      </div>

      <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]" onSubmit={handleAddFeed}>
        <Input
          aria-label="Nome da fonte RSS"
          placeholder="Nome (ex.: Nicho Fitness)"
          value={label}
          maxLength={50}
          onChange={(e) => setLabel(e.target.value)}
        />
        <Input
          aria-label="URL do feed RSS ou RSSHub"
          placeholder="https://rsshub.app/... ou feed RSS/Atom"
          inputMode="url"
          value={url}
          maxLength={2048}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={!url.trim()}>
          <Plus className="mr-1.5 h-4 w-4" />
          Adicionar fonte
        </Button>
      </form>

      {feeds.length > 0 && (
        <ul aria-label="Fontes salvas" className="flex flex-wrap gap-2">
          {feeds.map((source) => (
            <li
              key={source.id}
              className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary/50 px-3 py-1 text-xs"
            >
              <span className="font-medium">{source.label}</span>
              <button
                type="button"
                aria-label={`Remover fonte ${source.label}`}
                className="text-muted-foreground hover:text-destructive"
                onClick={() => handleRemoveFeed(source.id)}
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {entries.length > 0 && (
        <ul aria-label="Conteúdos descobertos" className="max-h-80 space-y-2 overflow-y-auto pr-1">
          {entries.slice(0, 30).map((entry) => (
            <li
              key={entry.id}
              className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background/60 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-0.5">
                <p className="truncate font-medium text-foreground">{entry.title}</p>
                <p className="text-xs text-muted-foreground">
                  {entry.sourceLabel}
                  {entry.publishedAt ? ` · ${entry.publishedAt}` : ""}
                </p>
                {entry.summary && (
                  <p className="line-clamp-2 text-xs text-muted-foreground">{entry.summary}</p>
                )}
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {entry.isTikTok && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => onPickTikTokUrl(entry.link)}
                  >
                    <Video className="mr-1 h-3.5 w-3.5" />
                    Usar no TikWM
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyTitle(entry.title)}
                >
                  <Copy className="mr-1 h-3.5 w-3.5" />
                  Copiar título
                </Button>
                {entry.link && (
                  <Button asChild size="sm" variant="outline">
                    <a href={entry.link} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="mr-1 h-3.5 w-3.5" />
                      Abrir
                    </a>
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
