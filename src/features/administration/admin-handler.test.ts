// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createAdminHandler } from "../../../supabase/functions/app-admin/handler";
const actor="00000000-0000-4000-8000-000000000001", target="00000000-0000-4000-8000-000000000002";
function setup(admin=false) {
  const db={auth:{getUser:vi.fn().mockResolvedValue({data:{user:{id:actor}},error:null})},rpc:vi.fn(async (name:string) => ({data:name==="avanca_user_access"?{is_admin:admin,connected_accounts:2,max_accounts:3,connection_allowed:true}:{ok:true},error:null}))};
  return {db,handler:createAdminHandler(db)};
}
function request(body:unknown,token="Bearer valid-token") {return new Request("https://example.test",{method:"POST",headers:{authorization:token,"content-type":"application/json"},body:JSON.stringify(body)});}
describe("administration API authentication and authorization",()=>{
  it("rejects absent or invalid authentication before reading permissions",async()=>{
    const {db,handler}=setup();expect((await handler(request({action:"users"},""))).status).toBe(401);
    db.auth.getUser.mockResolvedValue({data:{user:null},error:new Error("expired")});
    expect((await handler(request({action:"users"}))).status).toBe(401);expect(db.rpc).not.toHaveBeenCalled();
  });
  it("allows an ordinary user to see only their own access, ignoring a supplied actor",async()=>{
    const {db,handler}=setup();const response=await handler(request({action:"access",user_id:target,p_actor:target}));
    expect(response.status).toBe(200);expect(db.rpc).toHaveBeenCalledExactlyOnceWith("avanca_user_access",{p_user:actor});
  });
  it("rejects directory reads and edits by non-admins even with spoofed admin fields",async()=>{
    const {db,handler}=setup();
    for(const action of ["users","update_access","update_storage_limit","pending_accounts","approve_account","suspend_account"]) expect((await handler(request({action,is_admin:true,p_actor:target,user_id:target,connection_allowed:true,max_accounts:999}))).status).toBe(403);
    expect(db.rpc.mock.calls.every(([name])=>name==="avanca_user_access")).toBe(true);
  });
  it("uses the verified administrator as the audit actor when saving a target",async()=>{
    const {db,handler}=setup(true);
    const response=await handler(request({action:"update_access",p_actor:target,user_id:target,connection_allowed:false,max_accounts:2}));
    expect(response.status).toBe(200);expect(db.rpc).toHaveBeenLastCalledWith("avanca_admin_update_access",{p_actor:actor,p_target:target,p_allowed:false,p_max:2});
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
  it("reviews accounts using the verified actor and validates decisions before writing",async()=>{
    const {db,handler}=setup(true);
    for (const status of ["pending", "admin", null, true]) {
      expect((await handler(request({action:"approve_account",user_id:target,status}))).status).toBe(400);
    }
    expect((await handler(request({action:"approve_account",user_id:"bad-id",status:"approved"}))).status).toBe(400);
    expect(db.rpc.mock.calls.every(([name])=>name==="avanca_user_access")).toBe(true);
    expect((await handler(request({action:"approve_account",user_id:target,status:"approved",p_actor:target}))).status).toBe(200);
    expect(db.rpc).toHaveBeenLastCalledWith("avanca_admin_review_account",{p_actor:actor,p_target:target,p_status:"approved"});
  });
  it("suspends using the verified actor and says why it was refused",async()=>{
    const {db,handler}=setup(true);
    for(const body of [{user_id:"bad-id",suspended:true},{user_id:target},{user_id:target,suspended:"yes"}])
      expect((await handler(request({action:"suspend_account",...body}))).status).toBe(400);
    expect(db.rpc.mock.calls.every(([name])=>name==="avanca_user_access")).toBe(true);
    db.rpc.mockImplementation(async name=>({data:name==="avanca_user_access"?{is_admin:true} as never:{flows:2,posts:1} as never,error:null}));
    const response=await handler(request({action:"suspend_account",user_id:target,suspended:true,p_actor:target}));
    expect(await response.json()).toEqual({ok:true,flows:2,posts:1});
    expect(db.rpc).toHaveBeenLastCalledWith("avanca_admin_suspend_account",{p_actor:actor,p_target:target,p_suspend:true});
    for(const message of ["account_not_pending","cannot_suspend_admin"]){
      db.rpc.mockImplementation(async name=>({data:name==="avanca_user_access"?{is_admin:true} as never:null as never,error:name==="avanca_user_access"?null:{message} as never}));
      const refused=await handler(request({action:"suspend_account",user_id:target,suspended:true}));
      expect(refused.status).toBe(409);expect(await refused.json()).toEqual({error:message});
    }
  });
  it("paginates the pending queue and reports a decision already made",async()=>{
    const {db,handler}=setup(true);
    expect((await handler(request({action:"pending_accounts",page:0}))).status).toBe(400);
    expect((await handler(request({action:"pending_accounts",page:2}))).status).toBe(200);
    expect(db.rpc).toHaveBeenLastCalledWith("avanca_admin_pending_accounts",{p_actor:actor,p_page:2});
    db.rpc.mockImplementation(async name => ({data:name==="avanca_user_access"?{is_admin:true,connected_accounts:2,max_accounts:3,connection_allowed:true}:{ok:false},error:name==="avanca_admin_review_account"?{message:"account_not_pending"}:null}));
    expect((await handler(request({action:"approve_account",user_id:target,status:"rejected"}))).status).toBe(409);
  });
  it("rejects invalid limits before modifying the database",async()=>{
    const {db,handler}=setup(true);
    for(const max_accounts of [-1,1.5,"3",10001]) expect((await handler(request({action:"update_access",user_id:target,connection_allowed:true,max_accounts}))).status).toBe(400);
    expect(db.rpc.mock.calls.every(([name])=>name==="avanca_user_access")).toBe(true);
  });
  it("validates storage quotas and takes the audit actor from the session",async()=>{
    const {db,handler}=setup(true);
    for(const limit_bytes of [-1,1.5,"3",null,10737418240001]) expect((await handler(request({action:"update_storage_limit",user_id:target,limit_bytes}))).status).toBe(400);
    expect(db.rpc.mock.calls.every(([name])=>name==="avanca_user_access")).toBe(true);
    expect((await handler(request({action:"update_storage_limit",user_id:target,limit_bytes:2*1024**3,p_actor:target}))).status).toBe(200);
    expect(db.rpc).toHaveBeenLastCalledWith("avanca_admin_update_storage",{p_actor:actor,p_target:target,p_bytes:2*1024**3});
  });
  it("does not return stale usage if inventory refresh fails",async()=>{
    const {db}=setup(true);const refresh=vi.fn().mockRejectedValue(new Error("AWS unavailable"));
    const response=await createAdminHandler(db,refresh)(request({action:"users"}));
    expect(response.status).toBe(500);expect(refresh).toHaveBeenCalledExactlyOnceWith([]);
  });
  it("handles malformed bodies and server failures without leaking internals",async()=>{
    const {db,handler}=setup(true);
    expect((await handler(request(null))).status).toBe(400);
    db.rpc.mockRejectedValue(new Error("private database detail"));const response=await handler(request({action:"users"}));
    expect(response.status).toBe(500);expect(await response.json()).toEqual({error:"request_failed"});
  });
});
