import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ scan: vi.fn(), remove: vi.fn() }));
vi.mock("./duplicate-media", () => ({ scanDuplicateMedia: mocks.scan }));
vi.mock("./flows-api", () => ({
  deleteMediaBatch: async (items: { id: string; url: string }[], userId: string, onProgress?: (completed: number) => void) => {
    const deleted: string[] = []; const failures: { id: string; message: string }[] = [];
    for (const [index, item] of items.entries()) {
      try { await mocks.remove(item.id, item.url, userId); deleted.push(item.id); }
      catch (error) { failures.push({ id: item.id, message: (error as Error).message }); }
      onProgress?.(index + 1);
    }
    return { deleted, failures };
  },
}));
vi.mock("./MediaPreview", () => ({ MediaPreview: ({ url, label }: { url: string; label: string }) => <img src={url} alt={label} /> }));
import { DuplicateMediaDialog } from "./DuplicateMediaDialog";
beforeEach(() => {
  vi.clearAllMocks(); mocks.remove.mockReset().mockResolvedValue(undefined);
  mocks.scan.mockResolvedValue({ total: 4, groups: 1, protected: 1, failures: [], duplicates: [{ id: "b", url: "storage://user/b.jpg", kind: "posts", folder: "Viagens", caption: "Praia" }, { id: "c", url: "storage://user/c.jpg", kind: "stories", folder: "", caption: "" }] });
});
describe("duplicate cleanup dialog", () => {
  it("requires analysis and explicit deletion, reports failures and refreshes only removed IDs", async () => {
    mocks.remove.mockRejectedValueOnce(new Error("Esta mídia passou a ser usada em um fluxo."));
    const onDeleted = vi.fn();
    render(<DuplicateMediaDialog userId="user" onClose={vi.fn()} onDeleted={onDeleted} />);
    expect(screen.queryByRole("button", { name: /Excluir/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Analisar biblioteca" }));
    const remove = await screen.findByRole("button", { name: "Excluir 2 cópia(s) repetida(s)" });
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(remove);
    await screen.findByText("1 arquivo(s) repetido(s) removido(s).");
    expect(mocks.remove).toHaveBeenCalledWith("b", "storage://user/b.jpg", "user");
    expect(onDeleted).toHaveBeenCalledWith(["c"]);
    expect(screen.getByRole("alert")).toHaveTextContent("passou a ser usada em um fluxo");
  });
  it("does not offer deletion when there are no safe duplicates", async () => {
    mocks.scan.mockResolvedValue({ total: 2, groups: 1, protected: 1, duplicates: [], failures: [] });
    render(<DuplicateMediaDialog userId="user" onClose={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analisar biblioteca" }));
    await waitFor(() => expect(screen.getByText(/0 cópia\(s\) repetida\(s\) podem/)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Excluir/ })).not.toBeInTheDocument();
  });
  it("leaves visual matches unselected and shows the copy that stays", async () => {
    const item = (id: string, caption: string) => ({ id, url: `storage://user/${id}.mp4`, kind: "posts", folder: "Viagens", caption });
    mocks.scan.mockResolvedValue({
      total: 4, groups: 2, protected: 0, failures: [],
      duplicates: [item("b", "Cópia exata"), item("d", "Parecido")], visualDuplicateIds: ["d"],
      keepers: { b: item("a", "Original"), d: item("c", "Outro") },
    });
    render(<DuplicateMediaDialog userId="user" onClose={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /visualmente iguais/i }));
    fireEvent.click(screen.getByRole("button", { name: "Analisar biblioteca" }));
    await screen.findByRole("button", { name: "Excluir 1 cópia(s) repetida(s)" });
    expect(screen.getByRole("checkbox", { name: /Excluir .*Cópia exata/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Excluir .*Parecido/ })).not.toBeChecked();
    expect(screen.getByRole("img", { name: "Apagar: Parecido" })).toHaveAttribute("src", "storage://user/d.mp4");
    expect(screen.getByRole("img", { name: "Manter: Outro" })).toHaveAttribute("src", "storage://user/c.mp4");
    fireEvent.click(screen.getByRole("button", { name: "Excluir 1 cópia(s) repetida(s)" }));
    await screen.findByText("1 arquivo(s) repetido(s) removido(s).");
    expect(mocks.remove.mock.calls.map((call) => call[0])).toEqual(["b"]);
  });
  it("deletes a visual match only after it is ticked", async () => {
    mocks.scan.mockResolvedValue({ total: 2, groups: 1, protected: 0, failures: [], visualDuplicateIds: ["d"], duplicates: [{ id: "d", url: "storage://user/d.mp4", kind: "posts", folder: "", caption: "Parecido" }] });
    render(<DuplicateMediaDialog userId="user" onClose={vi.fn()} onDeleted={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Analisar biblioteca" }));
    expect(await screen.findByRole("button", { name: "Excluir 0 cópia(s) repetida(s)" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Marcar todas as visualmente iguais (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "Excluir 1 cópia(s) repetida(s)" }));
    await screen.findByText("1 arquivo(s) repetido(s) removido(s).");
    expect(mocks.remove).toHaveBeenCalledWith("d", "storage://user/d.mp4", "user");
  });
});
