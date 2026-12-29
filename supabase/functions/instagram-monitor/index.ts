import {
  connectionSiteOrigin,
  integrationOrigins,
} from "../_shared/integration-origins.ts";
import { requireApprovedAccount } from "../_shared/account-approval.ts";
import { createBackendClient } from "../_shared/aws-backend.ts";
import { createMonitorRepository } from "./repository.ts";
import { monitorHandler } from "./handler.ts";
import { createPhoneAlerts } from "./phone-alerts.ts";
const db = createBackendClient();
requireApprovedAccount(db);
const site = connectionSiteOrigin(Deno.env.get("AVANCA_SITE_ORIGIN"));

Deno.serve(
  monitorHandler(
    createMonitorRepository(db),
    integrationOrigins(
      Deno.env.get("AVANCA_EXTRA_ORIGINS"),
      site,
    ),
    createPhoneAlerts(db, site),
  ),
);
