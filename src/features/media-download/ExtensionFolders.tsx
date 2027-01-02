import { useEffect, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { parseDestination, savedDestination, subscribeDestination } from "./extension";

const post = (message: object) => window.postMessage({ source: "avanca-site", ...message }, window.location.origin);

/** Mantém na extensão a lista de pastas, para a pessoa escolher a pasta antes de enviar. Sem extensão, não faz nada. */
export function ExtensionFolders({ userId }: { userId?: string }) {
  const [present, setPresent] = useState(false);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (event.data?.source === "avanca-extensao" && event.data.type === "versao") setPresent(true);
    };
    window.addEventListener("message", listen);
    post({ type: "oi" });
    return () => window.removeEventListener("message", listen);
  }, []);
  return present && userId ? <Publish key={userId} userId={userId} /> : null;
}

function Publish({ userId }: { userId: string }) {
  const folders = useQuery({
    queryKey: ["download-folders", userId], retry: 1,
    queryFn: () => import("@/features/instagram-publisher/flows-api").then(api => api.loadFlowFolders(userId)),
  });
  const saved = useSyncExternalStore(subscribeDestination, () => savedDestination(userId));
  const names = folders.data;
  useEffect(() => {
    if (names) post({ type: "pastas", names: names.filter(Boolean), ...parseDestination(saved) });
  }, [names, saved]);
  return null;
}
