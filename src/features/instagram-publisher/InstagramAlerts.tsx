import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Bell } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { monitorRequest, healthLabels } from './monitor';
import { playConfirmation } from './sound';
import './milestone-toast.css';

function previousNotifications(userId?: string) {
  try {
    const ids = JSON.parse(localStorage.getItem(`avanca:notifications-shown:${userId}`) || '[]');
    return new Set<string>(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []);
  } catch {
    return new Set<string>();
  }
}

function MilestoneToast(
  { names, onDismiss }: { names: string[]; onDismiss: () => void },
) {
  return (
    <div className="milestone-toast" role="status">
      <span className="milestone-toast-icon" aria-hidden="true">🎉</span>
      <div className="milestone-toast-body">
        <p className="milestone-toast-kicker">Meta batida</p>
        <strong className="milestone-toast-title">
          {names.length === 1
            ? `${names[0]} alcançou 200 seguidores!`
            : `${names.length} contas alcançaram 200 seguidores!`}
        </strong>
        <p className="milestone-toast-text">
          {names.length === 1
            ? 'Parabéns! O aviso fica em Metas alcançadas até você marcar como lido.'
            : `${names.slice(0, 5).join(', ')}${
              names.length > 5 ? ` e mais ${names.length - 5}` : ''
            } chegaram a 200 seguidores.`}
        </p>
        <div className="milestone-toast-actions">
          <Link to="/avanca/alertas" onClick={onDismiss}>Ver metas</Link>
          <button type="button" onClick={onDismiss}>Fechar</button>
        </div>
      </div>
    </div>
  );
}

export function useInstagramMonitor() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['instagram-monitor', user?.id],
    queryFn: () => monitorRequest(),
    enabled: !!user,
    refetchInterval: 15_000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    retry: 1,
  });
}

export function InstagramAlerts() {
  const { user } = useAuth();
  const monitor = useInstagramMonitor();
  const shown = useRef(previousNotifications(user?.id));
  const currentUser = useRef(user?.id);

  useEffect(() => {
    if (currentUser.current !== user?.id) {
      shown.current = previousNotifications(user?.id);
      currentUser.current = user?.id;
    }
    const alerts = monitor.data?.alerts.filter(a => !a.read_at && !a.resolved_at) ?? [];
    const fresh = alerts.filter(a => !shown.current.has(a.id));
    for (const a of fresh) shown.current.add(a.id);
    if (fresh.length) {
      try {
        localStorage.setItem(
          `avanca:notifications-shown:${user?.id}`,
          JSON.stringify([...shown.current].slice(-1000)),
        );
      } catch {
        /* The current session still deduplicates notifications. */
      }
      // Milestones are celebrated in their own toast; health problems keep the
      // amber warning. Mixing both would make good news look like an outage.
      const milestones = fresh.filter(a => a.state === 'followers');
      const health = fresh.filter(a => a.state !== 'followers');
      if (milestones.length) {
        playConfirmation('milestone');
        const names = milestones.map(a =>
          a.username ? `@${a.username.replace(/^@/, '')}` : 'Uma conta'
        );
        toast.custom((id) => (
          <MilestoneToast
            names={names}
            onDismiss={() => toast.dismiss(id)}
          />
        ), {
          id: `instagram-milestone-${milestones[0].id}`,
          duration: 15_000,
        });
      }
      if (!health.length) return;
      playConfirmation('alert');
      const namedItems = health
        .filter(a => a.username)
        .map(a => `@${a.username?.replace(/^@/, '')} (${healthLabels[a.state]})`);
      const title =
        health.length === 1
          ? health[0].username
            ? `@${health[0].username.replace(/^@/, '')}: ${healthLabels[health[0].state]}`
            : `Instagram: ${healthLabels[health[0].state]}`
          : `${health.length} novas notificações do Instagram`;
      const description = health.length === 1
        ? 'Abra o sino ou Alertas de contas para ver o diagnóstico da conta.'
        : namedItems.length > 0
          ? `${namedItems.slice(0, 6).join(', ')}${namedItems.length > 6 ? ` e mais ${namedItems.length - 6} conta(s)` : ''}.`
          : 'Abra o sino para ver as contas afetadas.';
      toast.warning(title, {
        id: `instagram-health-alerts-${health[0].id}`,
        description,
        duration: 10_000,
      });
    }
  }, [monitor.data, user?.id]);

  const unread = monitor.data?.alerts.filter(a => !a.read_at && !a.resolved_at) ?? [];
  const count = unread.length;
  const healthUnread = unread.filter(a => a.state !== 'followers').length;
  const milestoneUnread = count - healthUnread;

  return (
    <Link
      to="/avanca/alertas"
      className="shell-icon-button relative"
      aria-label={
        monitor.isError
          ? 'Notificações do Instagram: monitoramento indisponível'
          : count === 0
          ? 'Notificações do Instagram: nenhum alerta não lido'
          : healthUnread > 0
          ? `Notificações do Instagram: ${healthUnread} alerta(s) de saúde${
            milestoneUnread > 0 ? ` e ${milestoneUnread} meta(s)` : ''
          } não lidos`
          : `Notificações do Instagram: ${milestoneUnread} meta(s) de seguidores não lida(s)`
      }
      title={
        milestoneUnread > 0 && healthUnread === 0
          ? 'Metas de seguidores alcançadas'
          : 'Notificações do Instagram'
      }
    >
      <Bell className="h-4 w-4" />
      {(count > 0 || monitor.isError) && (
        <span
          className={`-right-0.5 -top-0.5 absolute flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold text-white ${
            monitor.isError || healthUnread > 0 ? 'bg-destructive' : 'bg-emerald-500'
          }`}
        >
          {monitor.isError ? '!' : count}
        </span>
      )}
    </Link>
  );
}
