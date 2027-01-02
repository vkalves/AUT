import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { loadFlowFolders } from "@/features/instagram-publisher/flows-api";
import { parseDestination, savedDestination, subscribeDestination, writeDestination, type Destination } from "./extension";

/** Categoria e pasta do Modo Fluxo que valem para a fila, a extensão e a tela Minerar. */
export function DestinationPicker({ userId }: { userId: string }) {
  // A extensão também muda a pasta, com esta tela aberta.
  const destination = parseDestination(useSyncExternalStore(subscribeDestination, () => savedDestination(userId)));
  const folders = useQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId), retry: 1,
  });
  const change = (next: Destination) => writeDestination(userId, next);
  const names = folders.data?.filter(Boolean) ?? [];
  const select = "mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm";
  return (
    <div className="grid grid-cols-2 gap-3 text-xs">
      <label className="min-w-0">Categoria<span className="sr-only"> dos envios</span>
        <select className={select} value={destination.kind}
          onChange={event => change({ ...destination, kind: event.target.value === "stories" ? "stories" : "posts" })}>
          <option value="posts">Posts e Reels</option><option value="stories">Stories</option>
        </select>
      </label>
      <label className="min-w-0">Pasta<span className="sr-only"> dos envios</span>
        <select className={select} disabled={folders.isPending}
          value={names.includes(destination.folder) ? destination.folder : ""}
          onChange={event => change({ ...destination, folder: event.target.value })}>
          <option value="">Sem pasta</option>
          {names.map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
    </div>
  );
}
