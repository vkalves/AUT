import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useOpenFolders } from "./use-open-folders";

const group = (folder: string, size: number) => ({ folder, accounts: Array(size).fill(0) });

it("starts folded only when the list is long", () => {
  expect(renderHook(() => useOpenFolders([group("A", 12)])).result.current.isOpen("A")).toBe(true);
  expect(renderHook(() => useOpenFolders([group("A", 13)])).result.current.isOpen("A")).toBe(false);
});

it("opens and folds every folder, including the ones that load later", () => {
  const { result, rerender } = renderHook(({ groups }) => useOpenFolders(groups), { initialProps: { groups: [group("", 109)] } });
  act(() => result.current.toggleAll());
  rerender({ groups: [group("A", 88), group("", 21)] });
  expect(result.current.allOpen).toBe(true);
  act(() => result.current.toggle("A"));
  expect([result.current.isOpen("A"), result.current.isOpen(""), result.current.allOpen]).toEqual([false, true, false]);
  act(() => result.current.toggleAll());
  expect(result.current.allOpen).toBe(true);
  act(() => result.current.toggleAll());
  expect([result.current.isOpen("A"), result.current.isOpen("")]).toEqual([false, false]);
});
