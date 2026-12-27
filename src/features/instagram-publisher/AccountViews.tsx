import { InstagramAnalytics } from "./InstagramAnalytics";
import "./hotfy-dashboard.css";

export default function AccountViews() {
  return (
    <div className="space-y-3">
      <header className="topbar">
        <h1 className="page-title">Métricas</h1>
      </header>
      <InstagramAnalytics />
    </div>
  );
}
