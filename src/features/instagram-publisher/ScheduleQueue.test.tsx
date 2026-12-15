import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ScheduleQueue } from "./ScheduleQueue";
import { PostComposer } from "./PostComposer";
import type { Post } from "./model";

const accounts = [
  { id: "acc-1", username: "alfa" },
  { id: "acc-2", username: "beta" },
];

const samplePosts: Post[] = [
  {
    id: "p-sched-1",
    user_id: "u1",
    account_id: "acc-1",
    caption: "Reel agendado do fluxo",
    format: "Reel",
    media_urls: ["storage://u1/a.mp4"],
    scheduled_at: new Date(Date.now() + 3600_000).toISOString(),
    status: "scheduled",
    flow_id: "flow-1",
    source: "job",
    created_at: "2026-12-13T10:00:00Z",
    updated_at: "2026-12-13T10:00:00Z",
  },
  {
    id: "p-pub-1",
    user_id: "u1",
    account_id: "acc-2",
    caption: "Post manual publicado",
    format: "Feed",
    media_urls: ["storage://u1/b.jpg"],
    scheduled_at: new Date(Date.now() - 3600_000).toISOString(),
    published_at: new Date(Date.now() - 3500_000).toISOString(),
    status: "published",
    media_id: "178999",
    source: "job",
    created_at: "2026-12-13T09:00:00Z",
    updated_at: "2026-12-13T09:00:00Z",
  },
  {
    id: "p-fail-1",
    user_id: "u1",
    account_id: "acc-1",
    caption: "Falha no vídeo",
    format: "Reel",
    media_urls: ["storage://u1/c.mp4"],
    scheduled_at: new Date(Date.now() - 7200_000).toISOString(),
    status: "failed",
    error_code: "meta_9007",
    source: "job",
    created_at: "2026-12-13T08:00:00Z",
    updated_at: "2026-12-13T08:00:00Z",
  },
  {
    id: "p-draft-1",
    user_id: "u1",
    account_id: "acc-2",
    caption: "Rascunho de story",
    format: "Story",
    media_urls: [],
    scheduled_at: null,
    status: "draft",
    source: "draft",
    created_at: "2026-12-13T07:00:00Z",
    updated_at: "2026-12-13T07:00:00Z",
  },
];

describe("ScheduleQueue", () => {
  it("shows the retry time without marking a deferred flow as a permanent failure", () => {
    const retry = new Date(Date.now() + 900_000);
    render(<ScheduleQueue posts={[{ ...samplePosts[0], error_code: "publishing_quota_wait",
      scheduled_at: new Date(Date.now() - 600_000).toISOString(), next_attempt_at: retry.toISOString() }]}
      accounts={accounts} loading={false} fetching={false} busy={false}
      onRefresh={vi.fn()} onNewPost={vi.fn()} onEdit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText(/Limite temporário da Meta/)).toHaveTextContent(
      retry.toLocaleString("pt-BR", {dateStyle:"short", timeStyle:"short"}));
    expect(screen.queryByText("Na fila de envio")).not.toBeInTheDocument();
    expect(screen.queryByText(/Revise a mídia/)).not.toBeInTheDocument();
  });
  it("shows KPI counts, defaults to active queue, and switches cleanly between status tabs and filters", () => {
    const onCancel = vi.fn();
    const onEdit = vi.fn();
    render(
      <ScheduleQueue
        posts={samplePosts}
        accounts={accounts}
        loading={false}
        fetching={false}
        busy={false}
        onRefresh={vi.fn()}
        onNewPost={vi.fn()}
        onEdit={onEdit}
        onCancel={onCancel}
      />,
    );

    // Defaults to "Na fila" tab showing only the scheduled post
    expect(screen.getByText("Reel agendado do fluxo")).toBeInTheDocument();
    expect(screen.queryByText("Post manual publicado")).not.toBeInTheDocument();
    expect(screen.getByText("Fluxo")).toBeInTheDocument();

    // Cancel scheduled job
    fireEvent.click(screen.getByRole("button", { name: "Cancelar agendamento" }));
    expect(onCancel).toHaveBeenCalledWith(samplePosts[0]);

    // Switch to "Com erro" tab
    fireEvent.click(screen.getByRole("tab", { name: /Com erro/ }));
    expect(screen.getByText("Falha no vídeo")).toBeInTheDocument();
    expect(screen.getByText("(meta_9007)")).toBeInTheDocument();

    // Switch to "Rascunhos" tab and edit
    fireEvent.click(screen.getByRole("tab", { name: /Rascunhos/ }));
    expect(screen.getByText("Rascunho de story")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Editar" }));
    expect(onEdit).toHaveBeenCalledWith(samplePosts[3]);

    // Switch to "Todos" and filter by account + search
    fireEvent.click(screen.getByRole("tab", { name: /Todos/ }));
    expect(screen.getByText("Post manual publicado")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filtrar por conta"), {
      target: { value: "acc-2" },
    });
    expect(screen.queryByText("Reel agendado do fluxo")).not.toBeInTheDocument();
    expect(screen.getByText("Post manual publicado")).toBeInTheDocument();
  });

  it("displays participating shared-flow publications even when the user has no own posts", () => {
    render(
      <ScheduleQueue
        posts={[]}
        sharedProgress={[
          {
            flow_id: "shared-flow-1",
            flow_name: "Campanha Compartilhada",
            state: "active",
            account_id: "acc-1",
            username: "alfa",
            counts: { scheduled: 1, published: 1 },
            next_at: new Date(Date.now() + 1800_000).toISOString(),
            recent: [
              {
                id: "sh-1",
                status: "scheduled",
                format: "Reel",
                scheduled_at: new Date(Date.now() + 1800_000).toISOString(),
                published_at: null,
              },
              {
                id: "sh-2",
                status: "published",
                format: "Reel",
                scheduled_at: new Date(Date.now() - 3600_000).toISOString(),
                published_at: new Date(Date.now() - 3500_000).toISOString(),
              },
            ],
          },
        ]}
        accounts={accounts}
        loading={false}
        fetching={false}
        busy={false}
        onRefresh={vi.fn()}
        onNewPost={vi.fn()}
        onEdit={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    expect(screen.getByText("Campanha Compartilhada")).toBeInTheDocument();
    expect(screen.getByText("Fluxo compartilhado")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Cancelar agendamento" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Publicados/ }));
    expect(screen.getByText("Campanha Compartilhada")).toBeInTheDocument();
  });
});

describe("PostComposer", () => {
  it("supports segmented format switching, quick schedule presets, and disables schedule when account is paused", () => {
    const onFormatChange = vi.fn();
    const onTimeChange = vi.fn();
    const onSchedule = vi.fn();
    const onSaveDraft = vi.fn();

    render(
      <PostComposer
        accounts={accounts}
        accountsLoading={false}
        connection={{
          account_id: "acc-1",
          paused: true,
          reconnect_required: false,
        }}
        accountId="acc-1"
        onAccountChange={vi.fn()}
        format="Reel"
        onFormatChange={onFormatChange}
        caption="Minha legenda"
        onCaptionChange={vi.fn()}
        media=""
        onMediaChange={vi.fn()}
        chosenFiles={[]}
        onFilesSelected={vi.fn()}
        time=""
        onTimeChange={onTimeChange}
        newToken=""
        onNewTokenChange={vi.fn()}
        busy={false}
        hasLoadError={false}
        isEditing={false}
        onReset={vi.fn()}
        onSaveDraft={onSaveDraft}
        onSchedule={onSchedule}
        onTogglePause={vi.fn()}
        onVerifyConnection={vi.fn()}
        onReconnectToken={vi.fn()}
      />,
    );

    // Format radio buttons work
    fireEvent.click(screen.getByRole("radio", { name: "Story" }));
    expect(onFormatChange).toHaveBeenCalledWith("Story");

    // Quick schedule preset fills datetime-local value
    fireEvent.click(screen.getByRole("button", { name: "+1 hora" }));
    expect(onTimeChange).toHaveBeenCalledWith(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    );

    // Paused account disables Agendar postagem but still allows Salvar rascunho
    expect(
      screen.getByRole("button", { name: "Agendar postagem" }),
    ).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    expect(onSaveDraft).toHaveBeenCalledTimes(1);
  });
});
