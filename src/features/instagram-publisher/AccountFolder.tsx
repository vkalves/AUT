import { useId, type ReactNode } from "react";
import { ChevronDown, Folder } from "lucide-react";

/** A folder of accounts in one line. The accounts show up when it is opened. */
export function AccountFolder({ label, selected, total, open, onToggle, action, children }: {
  label: string;
  selected: number;
  total: number;
  open: boolean;
  onToggle: () => void;
  action?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="ig-account-folder">
      <div className="ig-account-folder-head">
        <button type="button" className="ig-account-folder-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          <ChevronDown size={14} aria-hidden="true" />
          <Folder size={14} aria-hidden="true" />
          <span>{label}</span>
          <small className={selected ? "has-selection" : undefined}>{selected}/{total}</small>
        </button>
        {action}
      </div>
      <div id={id} hidden={!open}>{open && children}</div>
    </div>
  );
}
