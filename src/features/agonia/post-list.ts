import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { listPostPage, type PostFilter } from "@/features/instagram-publisher/api";
import type { Post } from "@/features/instagram-publisher/model";

export type PostNames = { account: (id: string) => string | undefined; flow: (id: string) => string | undefined };

/** "@conta" and "conta" are the same search. */
export const cleanSearch = (value: string) => value.trim().replace(/^@/, "").toLowerCase();

/** What the folder and account selectors mean for the server; "*" is every folder, "" is no folder. */
export function accountScope(folder: string, account: string, ids: string[], folderOf: (id: string) => string): Pick<PostFilter, "accounts" | "except"> {
  if (account) return { accounts: [account] };
  if (folder === "*") return {};
  if (folder === "") return { except: ids.filter((id) => folderOf(id)) };
  return { accounts: ids.filter((id) => folderOf(id) === folder) };
}

/** The same rules of the server over the rows already loaded, in the same order. */
export function matchPosts(posts: Post[], filter: PostFilter, names: PostNames): Post[] {
  const accounts = filter.accounts && new Set(filter.accounts);
  const except = filter.except && new Set(filter.except);
  const at = (post: Post) => Date.parse((filter.upcoming ? post.scheduled_at : post.published_at) || post.created_at || "") || 0;
  return posts.filter((post) => {
    if (!filter.statuses.includes(post.status)) return false;
    if (accounts && !accounts.has(post.account_id)) return false;
    if (except?.has(post.account_id)) return false;
    if (filter.format && post.format !== filter.format) return false;
    if (!filter.search) return true;
    return [names.account(post.account_id), post.caption, post.flow_id && names.flow(post.flow_id), post.error_code]
      .some((text) => text?.toLowerCase().includes(filter.search!));
  }).sort((a, b) => filter.upcoming ? at(a) - at(b) : at(b) - at(a));
}

/** Waits for the person to stop typing before asking the server. */
export function useSettled<T>(value: T, delay = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/**
 * One page of a list. The rows already loaded show at once; the complete answer,
 * which also has what is further down the queue, comes from the server.
 */
export function usePostList({ userId, enabled, filter, page, onPage, size, loaded, names }: {
  userId: string | undefined;
  enabled: boolean;
  filter: PostFilter;
  page: number;
  /** Called when the list got shorter than the page that is open. */
  onPage: (page: number) => void;
  size: number;
  loaded: Post[];
  names: PostNames;
}) {
  const settled = useSettled(filter.search ?? "");
  const asked = { ...filter, search: settled || undefined };
  const typing = (filter.search ?? "") !== settled;
  const nobody = filter.accounts?.length === 0;
  const query = useQuery({
    // Same prefix as the queue: everything that refreshes it refreshes this too.
    queryKey: ["instagram-publisher", userId, "list", asked, size, page],
    queryFn: () => listPostPage(asked, page, size),
    enabled: enabled && !!userId && !nobody,
    refetchInterval: 30_000,
    // Turning a page keeps the last one on screen; another filter never does.
    placeholderData: (previous, last) => JSON.stringify(last?.queryKey.slice(3, 5)) === JSON.stringify([asked, size]) ? previous : undefined,
    retry: false,
  });
  const local = matchPosts(loaded, filter, names);
  const answer = enabled && !nobody && !typing ? query.data : undefined;
  // Old drafts are not in the queue of the server: they stay on top of the first page.
  const drafts = local.filter((post) => post.source === "draft");
  const total = answer ? answer.total + drafts.length : local.length;
  const pages = Math.max(1, Math.ceil((answer ? answer.total : local.length) / size));
  const shown = Math.min(page, pages);
  const beyond = !!answer && !query.isPlaceholderData && page > pages;
  useEffect(() => {
    if (beyond) onPage(pages);
  }, [beyond, pages, onPage]);
  return {
    posts: answer ? [...(shown === 1 ? drafts : []), ...answer.posts] : local.slice((shown - 1) * size, shown * size),
    total,
    pages,
    page: shown,
    /** The rows on screen are not yet the answer to this filter. */
    waiting: enabled && !nobody && (typing || query.isPending || query.isPlaceholderData || beyond),
    /** False while only the rows already loaded were looked at. */
    complete: !!answer || nobody,
  };
}
