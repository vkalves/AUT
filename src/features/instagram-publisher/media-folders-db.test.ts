// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Media folders on the same schema as production.
const root = new URL("../../../", import.meta.url);
const [owner, other] = ["1", "2"].map((end) => `10000000-0000-4000-8000-00000000000${end}`);
const flow = "30000000-0000-4000-8000-000000000001";
const db = new PGlite();
const replace = async (from: string, to: string, user = owner) =>
  (await db.query<{ result: { folders: string[]; folder_captions: Record<string, string[]>; moved: number } }>(
    "select ig_replace_media_folder($1,$2,$3) result", [user, from, to])).rows[0].result;
const folders = async (user = owner) =>
  (await db.query<{ folder: string }>("select folder from ig_flow_library where user_id=$1 order by url", [user])).rows.map((row) => row.folder);
const flowCaptions = async () =>
  (await db.query<{ captions: unknown }>("select settings->'folderCaptions' captions from ig_flows where id=$1", [flow])).rows[0].captions;

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const migrations = new URL("supabase/migrations/", root);
  for (const name of readdirSync(migrations).filter((file) => file.endsWith(".sql")).sort())
    await db.exec(readFileSync(new URL(name, migrations), "utf8"));
  // Every deploy replays the migrations.
  await db.exec(readFileSync(new URL("20261229000001_media_folders.sql", migrations), "utf8"));
  for (const id of [owner, other]) await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@test`]);
}, 60_000);
beforeEach(async () => {
  await db.exec("delete from ig_flows; delete from ig_flow_library; delete from ig_flow_preferences;");
  for (const user of [owner, other]) for (const [index, folder] of ["Ofertas", "Ofertas", "Praia", "", "Da Ana"].entries())
    await db.query("insert into ig_flow_library(user_id,url,kind,folder) values($1,$2,'posts',$3)", [user, `storage://${user}/${index}.mp4`, folder]);
  // "Da Ana" came with an imported video and was never saved in the list.
  await db.query(
    "insert into ig_flow_preferences(user_id,folders,captions,folder_captions) values($1,array['Ofertas','Praia'],array['Geral'],$2)",
    [owner, JSON.stringify({ Ofertas: ["Só hoje", "Corre"], Praia: ["Sol"] })]);
  await db.query("insert into ig_flows(id,user_id,name,state,settings) values($1,$2,'Loop','active',$3)",
    [flow, owner, JSON.stringify({ repeat: "loop", mediaIds: ["x"], folderCaptions: { Ofertas: ["Só hoje"], "": ["Sem"] } })]);
});
afterAll(() => db.close());

describe("ig_replace_media_folder", () => {
  it("renames the videos, the list, the captions and the running flow together", async () => {
    expect(await replace("Ofertas", " Promoções ")).toEqual({
      folders: ["Promoções", "Praia"], folder_captions: { Promoções: ["Só hoje", "Corre"], Praia: ["Sol"] }, moved: 2,
    });
    expect(await folders()).toEqual(["Promoções", "Promoções", "Praia", "", "Da Ana"]);
    expect(await flowCaptions()).toEqual({ Promoções: ["Só hoje"], "": ["Sem"] });
    expect((await db.query("select settings->'mediaIds' ids,settings->>'repeat' repeat from ig_flows")).rows).toEqual([{ ids: ["x"], repeat: "loop" }]);
    expect((await db.query("select captions from ig_flow_preferences where user_id=$1", [owner])).rows).toEqual([{ captions: ["Geral"] }]);
  });
  it("never touches another person's library", async () => {
    await replace("Ofertas", "Promoções");
    expect(await folders(other)).toEqual(["Ofertas", "Ofertas", "Praia", "", "Da Ana"]);
  });
  it("removes the folder and keeps its videos without one", async () => {
    expect(await replace("Ofertas", "")).toEqual({ folders: ["Praia"], folder_captions: { Praia: ["Sol"] }, moved: 2 });
    expect(await folders()).toEqual(["", "", "Praia", "", "Da Ana"]);
    // What the running flow already drew from stays as it was.
    expect(await flowCaptions()).toEqual({ Ofertas: ["Só hoje"], "": ["Sem"] });
  });
  it("adopts a folder that only existed on imported videos, even without saved preferences", async () => {
    expect((await replace("Da Ana", "Ana")).folders).toEqual(["Ofertas", "Praia", "Ana"]);
    expect(await replace("Da Ana", "Ana", other)).toEqual({ folders: ["Ana"], folder_captions: {}, moved: 1 });
  });
  it("refuses a name already used, in the list or only on videos, and changes nothing", async () => {
    await expect(replace("Ofertas", "PRAIA")).rejects.toThrow("folder_exists");
    await expect(replace("Ofertas", "da ana")).rejects.toThrow("folder_exists");
    for (const [from, to] of [["Ofertas", "*"], ["Ofertas", "a".repeat(81)], ["", "Nova"]])
      await expect(replace(from, to)).rejects.toThrow("invalid_folder");
    expect(await folders()).toEqual(["Ofertas", "Ofertas", "Praia", "", "Da Ana"]);
    // Changing only upper and lower case is the same folder, not a repeated one.
    expect((await replace("Ofertas", "OFERTAS")).folders).toEqual(["OFERTAS", "Praia"]);
  });
  it("is closed to the browser: only the publisher, which checks the person, can call it", async () => {
    const { rows } = await db.query<{ role: string; allowed: boolean }>(
      `select role,has_function_privilege(role,'public.ig_replace_media_folder(uuid,text,text)','execute') allowed
       from unnest(array['anon','authenticated','service_role']) role`);
    expect(rows.map((row) => row.allowed)).toEqual([false, false, true]);
  });
});
