import { useState } from "react";

/** Up to this many accounts the folders start open: folding would only add a click. */
const SHORT_LIST = 12;

/** Which account folders are open. Long lists start folded, one line per folder. */
export function useOpenFolders(groups: { folder: string; accounts: unknown[] }[]) {
  // "All open" or "all folded", plus the folders toggled since: folders that load later follow the same choice.
  const [choice, setChoice] = useState<{ open: boolean; except: string[] } | null>(null);
  const total = groups.reduce((sum, group) => sum + group.accounts.length, 0);
  const { open, except } = choice ?? { open: total <= SHORT_LIST, except: [] };
  const isOpen = (folder: string) => except.includes(folder) ? !open : open;
  const allOpen = groups.length > 0 && groups.every((group) => isOpen(group.folder));
  return {
    isOpen,
    toggle: (folder: string) => setChoice({ open, except: except.includes(folder) ? except.filter((item) => item !== folder) : [...except, folder] }),
    allOpen,
    toggleAll: () => setChoice({ open: !allOpen, except: [] }),
  };
}
