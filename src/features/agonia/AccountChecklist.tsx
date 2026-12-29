import { Folder } from "lucide-react";
import type { PublisherAccount } from "@/features/instagram-publisher/api";

interface Group { folder: string; label: string; accounts: PublisherAccount[] }

/** The accounts that will receive the post. A disconnected one is shown but cannot be chosen. */
export function AccountChecklist({ groups, selected, disconnected, note, onChange }: {
  groups: Group[];
  selected: string[];
  disconnected: Set<string>;
  note?: (id: string) => string | undefined;
  onChange: (ids: string[]) => void;
}) {
  if (!groups.some((group) => group.accounts.length)) return <div className="empty">Nenhuma conta conectada.</div>;
  return (
    <div className="account-folders">
      {groups.map((group) => {
        const ids = group.accounts.map((account) => account.id).filter((id) => !disconnected.has(id));
        const chosen = ids.filter((id) => selected.includes(id)).length;
        const all = ids.length > 0 && chosen === ids.length;
        return (
          <div key={group.folder || "__no_folder__"} className="account-folder">
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/10">
              <span className="flex items-center gap-1.5 text-xs font-medium text-white/90">
                <Folder size={13} className="text-emerald-400" />
                {group.label}{" "}
                <small className="text-muted-foreground">({chosen}/{group.accounts.length})</small>
              </span>
              <button
                type="button"
                className="link text-xs"
                aria-label={`${all ? "Desmarcar pasta" : "Selecionar pasta"} ${group.label}`}
                onClick={() => onChange(all ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])])}
              >
                {all ? "Desmarcar" : "Selecionar"}
              </button>
            </div>
            <div className="account-folder-list">
              {group.accounts.map((account) => {
                const off = disconnected.has(account.id);
                const text = off ? "Desconectada" : note?.(account.id);
                return (
                  <label key={account.id} className="account-option">
                    <input
                      type="checkbox"
                      disabled={off}
                      checked={!off && selected.includes(account.id)}
                      onChange={(event) => onChange(event.target.checked
                        ? [...selected, account.id] : selected.filter((id) => id !== account.id))}
                    />
                    <span>
                      <strong>@{account.username}</strong>
                      {text && <small>{text}</small>}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
