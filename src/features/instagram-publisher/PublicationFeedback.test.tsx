import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ all: vi.fn(), queue: vi.fn(), play: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("./api", () => ({ listPosts: mocks.all, listQueuePosts: mocks.queue }));
vi.mock("./sound", () => ({ playConfirmation: mocks.play, unlockAudio: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
import { PublicationFeedback } from "./PublicationSound";

beforeEach(() => vi.clearAllMocks());

// It is on every page: reading the whole history here made each visit download
// the entire queue, thousands of rows for an account with a large flow.
it("confirma as publicações com a lista curta, sem baixar o histórico inteiro", async () => {
  mocks.queue.mockResolvedValueOnce([{ id: "p", status: "scheduled" }]).mockResolvedValue([{ id: "p", status: "published" }]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><PublicationFeedback /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["instagram-publisher", "u"])).toHaveLength(1));
  expect(mocks.play).not.toHaveBeenCalled();
  await act(() => client.invalidateQueries({ queryKey: ["instagram-publisher", "u"] }));
  await waitFor(() => expect(mocks.play).toHaveBeenCalledWith("published"));
  expect(mocks.all).not.toHaveBeenCalled();
  client.clear();
});
