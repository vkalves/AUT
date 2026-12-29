import { Link } from "react-router-dom";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import type { CheckResult } from "./account-check";

/** Which accounts have a problem, grouped by what is wrong. */
export function AccountCheck({ result, onClose }: { result: CheckResult; onClose: () => void }) {
  const reasons = new Map<string, string[]>();
  for (const { reason, username } of result.problems) reasons.set(reason, [...(reasons.get(reason) ?? []), `@${username}`]);
  const bad = result.problems.length, good = result.total - bad;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{bad === 1 ? "1 conta com problema" : `${bad} contas com problema`}</DialogTitle>
          <DialogDescription>{good === 0 ? "Veja o que fazer em cada uma." : good === 1 ? "A outra está funcionando." : `As outras ${good} estão funcionando.`}</DialogDescription>
        </DialogHeader>
        <div className="account-check">
          {[...reasons].sort((a, b) => b[1].length - a[1].length).map(([reason, names]) => (
            <section key={reason}>
              <h3>{reason} <span>{names.length}</span></h3>
              <p>{names.sort((a, b) => a.localeCompare(b)).join(", ")}</p>
            </section>
          ))}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>Fechar</Button>
          {result.problems.some((problem) => problem.reconnect) && <Button asChild><Link to="/avanca/conectar" onClick={onClose}>Reconectar contas</Link></Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
