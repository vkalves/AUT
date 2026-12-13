import { useSearchParams } from "react-router-dom";
import {
  HotfyDashboard,
  type InstagramView,
} from "@/features/instagram-publisher/HotfyDashboard";
import { useInstagramMonitor } from "@/features/instagram-publisher/InstagramAlerts";
import { monitorRequest } from "@/features/instagram-publisher/monitor";
import "@/features/instagram-publisher/hotfy-dashboard.css";
import { ConnectAccount } from "@/features/instagram-publisher/ConnectAccount";
import { PostComposer } from "@/features/instagram-publisher/PostComposer";
import { ScheduleQueue } from "@/features/instagram-publisher/ScheduleQueue";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import {
  listAccounts,
  listPosts,
  listQueuePosts,
  savePost,
  cancelPost,
  connections,
  publisherRequest,
  uploadMedia,
} from "@/features/instagram-publisher/api";
import type { Format, Post } from "@/features/instagram-publisher/model";
import { Button } from "@/components/ui/button";
const Flows = lazy(() => import("@/features/instagram-publisher/Flows"));
const InstagramAnalytics = lazy(() =>
  import("@/features/instagram-publisher/InstagramAnalytics").then(
    (module) => ({ default: module.InstagramAnalytics }),
  ),
);
import {
  playConfirmation,
  unlockAudio,
} from "@/features/instagram-publisher/sound";

export default function InstagramPublisher() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const views: InstagramView[] = [
    "flows",
    "dashboard",
    "compose",
    "queue",
    "accounts",
    "alerts",
    "analytics",
  ];
  const view =
    views.includes(params.get("view") as InstagramView) &&
    params.get("view") !== "dashboard"
      ? (params.get("view") as InstagramView)
      : "flows";
  const monitor = useInstagramMonitor();
  const [reading, setReading] = useState(false);
  function go(next: InstagramView, nextFormat?: "Reel" | "Story") {
    setParams({ view: next });
    if (nextFormat) setFormat(nextFormat);
  }
  async function markRead(alertId: string) {
    setReading(true);
    try {
      await monitorRequest("read", alertId);
      await monitor.refetch();
    } catch {
      toast.error("Não foi possível marcar o alerta.");
    } finally {
      setReading(false);
    }
  }
  const accountsQuery = useQuery({
    queryKey: ["instagram-publisher-accounts", user?.id],
    queryFn: () => listAccounts(user!.id),
    enabled: !!user,
  });
  const accounts = useMemo(
    () => accountsQuery.data ?? [],
    [accountsQuery.data],
  );
  const cache = useQueryClient();
  const key = ["instagram-publisher", user?.id];
  const queueKey = ["instagram-publisher-queue", user?.id];
  const query = useQuery({
    queryKey: key,
    queryFn: () => listPosts(user!.id),
    enabled: !!user && view !== "queue",
    refetchInterval: 30000,
  });
  const queueQuery = useQuery({
    queryKey: queueKey,
    queryFn: () => listQueuePosts(user!.id),
    enabled: !!user && view === "queue",
    refetchInterval: 30000,
  });
  const [id, setId] = useState<string>(() => crypto.randomUUID());
  const [accountId, setAccountId] = useState("");
  const [caption, setCaption] = useState("");
  const [format, setFormat] = useState<Format>(() =>
    params.get("format") === "Reel"
      ? "Reel"
      : params.get("format") === "Story"
        ? "Story"
        : "Feed",
  );
  const [media, setMedia] = useState("");
  const [chosenFiles, setChosenFiles] = useState<File[]>([]);
  const [time, setTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [newToken, setNewToken] = useState("");
  const linkQuery = useQuery({
    queryKey: ["ig-connections", user?.id],
    queryFn: connections,
    enabled: !!user,
    refetchInterval: 30000,
  });
  const sharedProgressQuery = useQuery({
    queryKey: ["ig-shared-flow-progress", user?.id],
    queryFn: () =>
      publisherRequest<
        {
          flow_id: string;
          flow_name: string;
          state: string;
          account_id: string;
          username: string;
          counts: Record<string, number>;
          next_at: string | null;
          recent: {
            id: string;
            status: string;
            format: string;
            scheduled_at: string;
            published_at: string | null;
          }[];
        }[]
      >("shared_flow_progress"),
    enabled: !!user && view === "queue",
    refetchInterval: 30000,
  });
  const connection = linkQuery.data?.find((c) => c.account_id === accountId);
  useEffect(() => {
    if (!accountId && accounts.length) setAccountId(accounts[0].id);
  }, [accounts, accountId]);
  function reset() {
    setId(crypto.randomUUID());
    setIsEditing(false);
    setCaption("");
    setMedia("");
    setChosenFiles([]);
    setTime("");
  }
  async function perform(run: () => Promise<void>) {
    setBusy(true);
    try {
      await run();
      await Promise.all([
        cache.invalidateQueries({ queryKey: key }),
        cache.invalidateQueries({ queryKey: queueKey }),
        cache.invalidateQueries({ queryKey: ["ig-connections", user?.id] }),
      ]);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Não foi possível concluir.",
      );
    } finally {
      setBusy(false);
    }
  }
  function save(queue: boolean) {
    unlockAudio();
    if (!user) return;
    void perform(async () => {
      await savePost({
        id,
        user_id: user.id,
        account_id: accountId,
        caption: format === "Story" ? "" : caption,
        format,
        media_urls: media
          .split("\n")
          .map((v) => v.trim())
          .filter(Boolean),
        scheduled_at: time ? new Date(time).toISOString() : null,
        status: queue ? "scheduled" : "draft",
      });
      reset();
      if (queue) playConfirmation("scheduled");
      toast.success(
        queue
          ? "Postagem agendada. O envio ocorrerá automaticamente no horário escolhido."
          : "Rascunho salvo.",
      );
    });
  }
  function edit(post: Post) {
    setId(post.id);
    setIsEditing(true);
    setAccountId(post.account_id);
    setCaption(post.caption);
    setFormat(post.format);
    setMedia(post.media_urls.join("\n"));
    const date = post.scheduled_at ? new Date(post.scheduled_at) : null;
    setTime(
      date
        ? new Date(date.getTime() - date.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16)
        : "",
    );
    go("compose");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  const connectControl = (
    <ConnectAccount
      onConnected={async (connectedId) => {
        await Promise.all([
          cache.invalidateQueries({
            queryKey: ["instagram-publisher-accounts", user?.id],
          }),
          cache.invalidateQueries({
            queryKey: ["ig-connections", user?.id],
          }),
        ]);
        setAccountId(connectedId);
      }}
    />
  );
  return (
    <div className="ig-hotfy">
      <header className="page-header">
        <div>
          <h1 className="page-title">Instagram</h1>
          <p className="page-subtitle">
            Fluxos automáticos, contas conectadas e fila de publicação.
          </p>
        </div>
        <div className="page-actions">{connectControl}</div>
      </header>
      <nav className="ig-tabs" aria-label="Seções do Instagram">
        {(
          [
            ["flows", "Fluxos"],
            ["accounts", "Contas"],
            ["compose", "Nova publicação"],
            ["queue", "Agendamentos"],
            ["alerts", "Alertas"],
            ["analytics", "Métricas"],
          ] as const
        ).map(([target, label]) => (
          <button
            type="button"
            key={target}
            aria-current={view === target ? "page" : undefined}
            onClick={() => go(target)}
          >
            {label}
          </button>
        ))}
      </nav>
      {view === "analytics" && (
        <Suspense fallback={<p role="status">Carregando Métricas…</p>}>
          <InstagramAnalytics />
        </Suspense>
      )}
      {view === "flows" && (
        <Suspense fallback={<p role="status">Carregando Fluxos…</p>}>
          <Flows
            accounts={accounts}
            connections={linkQuery.data ?? []}
            posts={query.data ?? []}
            onCreated={() => cache.invalidateQueries({ queryKey: key })}
          />
        </Suspense>
      )}
      {(view === "dashboard" || view === "accounts" || view === "alerts") && (
        <HotfyDashboard
          accounts={accounts}
          connections={linkQuery.data ?? []}
          posts={query.data ?? []}
          monitor={monitor.data}
          loading={accountsQuery.isLoading || query.isLoading}
          failed={accountsQuery.isError || query.isError}
          monitorFailed={monitor.isError}
          view={view}
          go={go}
          connect={connectControl}
          markRead={markRead}
          reading={reading}
        />
      )}
      {monitor.isError && (
        <p className="ig-monitor-status error" role="status">
          Não foi possível atualizar o monitoramento.{" "}
          <button
            type="button"
            className="ml-2 underline"
            onClick={() => {
              void monitor.refetch();
              void accountsQuery.refetch();
              void query.refetch();
            }}
          >
            Atualizar dados
          </button>
        </p>
      )}
      {accountsQuery.isError && (
        <p role="alert">
          Não foi possível carregar as contas.{" "}
          <Button variant="outline" onClick={() => accountsQuery.refetch()}>
            Tentar novamente
          </Button>
        </p>
      )}
      {view !== "queue" && query.isError && (
        <div role="alert" className="text-destructive">
          {query.error.message}{" "}
          <Button variant="outline" onClick={() => query.refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {view === "queue" && queueQuery.isError && (
        <div role="alert" className="text-destructive">
          {queueQuery.error.message}{" "}
          <Button variant="outline" onClick={() => queueQuery.refetch()}>
            Tentar novamente
          </Button>
        </div>
      )}
      {view === "compose" && (
        <PostComposer
          accounts={accounts}
          accountsLoading={accountsQuery.isLoading}
          connection={connection}
          accountId={accountId}
          onAccountChange={setAccountId}
          format={format}
          onFormatChange={setFormat}
          caption={caption}
          onCaptionChange={setCaption}
          media={media}
          onMediaChange={setMedia}
          chosenFiles={chosenFiles}
          onFilesSelected={(files) => {
            unlockAudio();
            if (!user) return;
            setChosenFiles(files);
            void perform(async () => {
              if (
                files.length +
                  (media.trim() ? media.trim().split("\n").length : 0) >
                (format === "Carrossel" ? 10 : 1)
              ) {
                throw new Error(
                  "Quantidade de mídias excedida para o formato.",
                );
              }
              const urls = await uploadMedia(files, user.id);
              if (files.some((file) => file.type === "video/mp4")) {
                playConfirmation("uploaded");
              }
              setMedia((prev) => [prev, ...urls].filter(Boolean).join("\n"));
              setChosenFiles([]);
            });
          }}
          time={time}
          onTimeChange={setTime}
          newToken={newToken}
          onNewTokenChange={setNewToken}
          busy={busy}
          hasLoadError={query.isError}
          isEditing={isEditing}
          onReset={reset}
          onSaveDraft={() => save(false)}
          onSchedule={() => save(true)}
          onTogglePause={() => {
            if (!connection) return;
            void perform(async () => {
              await publisherRequest("pause", {
                account_id: accountId,
                paused: !connection.paused,
              });
            });
          }}
          onVerifyConnection={() =>
            void perform(async () => {
              const data = await publisherRequest<{ username: string }>(
                "verify",
                { account_id: accountId },
              );
              toast.success("Acesso confirmado: @" + data.username);
            })
          }
          onReconnectToken={() =>
            void perform(async () => {
              await publisherRequest("reconnect", {
                account_id: accountId,
                token: newToken,
              });
              setNewToken("");
              toast.success("Conexão atualizada");
            })
          }
        />
      )}
      {view === "queue" && (
        <ScheduleQueue
          posts={queueQuery.data ?? []}
          sharedProgress={sharedProgressQuery.data ?? []}
          accounts={accounts}
          loading={queueQuery.isLoading}
          fetching={queueQuery.isFetching || sharedProgressQuery.isFetching}
          busy={busy}
          onRefresh={() => {
            void queueQuery.refetch();
            void sharedProgressQuery.refetch();
            void accountsQuery.refetch();
          }}
          onNewPost={() => {
            reset();
            go("compose");
          }}
          onEdit={edit}
          onCancel={(post) =>
            void perform(async () => {
              await cancelPost(post, user!.id);
              if (id === post.id) reset();
            })
          }
        />
      )}
    </div>
  );
}
