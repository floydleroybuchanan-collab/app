"use strict";
const API = document.querySelector('meta[name="api"]').content;
const $ = id => document.getElementById(id);
const FLAGS = {
  can_manage_announcements:'Create, schedule and cancel app announcements',
  can_approve_payments:"Check payment proofs and approve or reject customer payments (also in Mr. Charm)",
  can_manage_bot:'Manage Mr. Charm content, settings and all Telegram member links (global access)',
  can_create_invites:"Create invitation codes",can_manage_all:"Access every administrator's viewer accounts (otherwise own accounts only)",
  can_change_time:"Change account timers",can_change_sessions:"Change simultaneous session allowance",
  can_suspend:"Disable / re-enable viewer accounts",can_delete_users:"Permanently delete / expire viewer accounts",
  can_reset_password:"Reset viewer passwords",can_force_logout:"Revoke viewer sessions",
  can_revoke_invites:"Revoke unused codes",can_delete_invites:"Delete invitation history",can_view_audit:"View activity logs within permitted account scope",
};
const LIMITS = {
  max_duration_days:["Maximum days remaining / new account duration",1,3650,90],
  max_sessions:["Maximum simultaneous viewer sessions",1,20,2],
  max_accounts_total:["Lifetime direct account creation budget",0,1000000,0],
  max_open_accounts:["Maximum open direct accounts",0,1000000,0],
  max_pending_invites:["Maximum outstanding invitation codes",0,1000,0],
  max_invite_valid_days:["Maximum unused-code validity (days)",1,365,7],
};
let token = sessionStorage.getItem("charm_admin_token") || localStorage.getItem("charm_admin_token") || "";
let admin=null,creators=[],view="dashboard",generation=0,listState={},paidPlans=false;
// With paid plans on, the plan decides what an account gets and for how long.
const PLANS_NOTE="Paid plans are on: what an account can watch, and until when, comes from its plan (Plans & Lines, owner). Account end dates and invitation day counts are no longer used; new accounts start on the free plan.";
const permitted = key => !!admin?.is_owner || admin?.permissions?.[key]===1;
function el(tag,text,className) { const n=document.createElement(tag); if(text!==undefined){if(window.CharmRich.isRich(text)){try{n.append(richPreview(text));}catch{n.textContent=String(text).split('[[CHARM_RICH_V1]]').join('').replace(/<[^>]*>/g,' ');}}else n.textContent=text;} if(className)n.className=className; return n; }
function button(text,action,className) { const b=el("button",text,className); b.type="button"; b.addEventListener("click",()=>run(action,b)); return b; }
function message(text,error=false) { const target=$("dialog").open?$("dialogError"):$("notice"); target.textContent=text; target.classList.toggle("error",error); }
async function run(action,button) { if(button)button.disabled=true; try{await action();}catch(e){message(e.message,true);}finally{if(button)button.disabled=false;} }
function clearSession() { token="";admin=null;sessionStorage.removeItem("charm_admin_token");localStorage.removeItem("charm_admin_token");$("dialog").close();$("dialogBody").replaceChildren();$("content").replaceChildren();$("app").hidden=true;$("login").hidden=false;generation++; }
async function api(path,method="GET",body) {
  const response=await fetch(API+path,{method,headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  let data;try{data=await response.json();}catch{throw new Error("The account service is temporarily unavailable.");}
  if(response.status===401 && path!=="/auth/login")clearSession();
  if(!response.ok||data.success!==true)throw new Error(data.error||"Request failed. Please try again.");
  return data;
}
const date = n => n==null?"—":new Date(Number(n)*1000).toLocaleString();
function remaining(n) { if(n==null)return "Unlimited";const seconds=Number(n)-Date.now()/1000;return seconds<=0?"Expired":Math.ceil(seconds/86400)+" days remaining"; }
function badge(text) { return el("span",text,"badge "+text); }
function cell(main,sub) { const n=el("div",main);if(sub)n.append(el("small",sub));return n; }
function heading(title,description) { const section=$("content");section.replaceChildren(el("h1",title),el("p",description,"muted"));return section; }
function field(parent,label,name,value="",type="text",extra={}) {
  const wrapper=el("label",label), input=el("input");input.name=name;input.type=type;input.value=value??"";
  Object.assign(input,extra);wrapper.append(input);parent.append(wrapper);return input;
}
function select(parent,label,name,options,value) {
  const wrapper=el("label",label),input=el("select");input.name=name;
  for(const [v,t] of options){const option=el("option",t);option.value=v;input.append(option);}
  if(value!==undefined)input.value=String(value);wrapper.append(input);parent.append(wrapper);return input;
}
function check(parent,label,name,value=false) { const w=el("label",undefined,"check"),input=el("input");input.type="checkbox";input.name=name;input.checked=!!value;w.append(input,document.createTextNode(label));parent.append(w);return input; }
function form(parent,onSubmit) { const f=el("form");f.addEventListener("submit",e=>{e.preventDefault();run(()=>onSubmit(f),f.querySelector('[type="submit"]'));});parent.append(f);return f; }
function submit(parent,text) { const row=el("div",undefined,"form-actions"),b=el("button",text,"primary");b.type="submit";row.append(b);parent.append(row);return row; }
function openDialog(title,description) { const body=$("dialogBody");body.replaceChildren(el("h2",title),el("p",description,"muted"));$("dialogError").textContent="";$("dialog").showModal();return body; }
async function saved(text) { $("dialog").close();message(text);await loadView(); }
async function copy(text) { try{await navigator.clipboard.writeText(text);message("Invitation code copied.");}catch{message("Copy is unavailable here. Select the displayed code and copy it manually.");} }


async function loadAiApprovals(){
  if(!admin?.is_owner){await navigate("dashboard");return;}
  const section=heading("AI action approvals","Review sensitive requests prepared in your private Mr. Charm chat. Approval requires your current owner password; approval does not execute the action until you return to Mr. Charm and confirm.");
  const data=await api("/admin/bot-ai-approvals"),items=data.approvals||[];
  if(!items.length){section.append(el("p","No AI action requests have been recorded.","muted"));return;}
  for(const item of items){
    const card=el("div",undefined,"card announcement-card"),title=el("h2",item.action.replaceAll("_"," ")+" · "+item.status);
    card.append(title,el("p","Target: "+(item.target_id||item.target_type)),el("p","Requested: "+date(item.created_at)+" · Expires: "+date(item.expires_at)),el("pre",JSON.stringify(item.payload||{},null,2),"help"));
    if(item.status==="pending"){
      const actions=el("div",undefined,"actions");
      const review=decision=>{const body=openDialog((decision==="approve"?"Approve":"Reject")+" AI action","Your password is verified by the existing owner-authentication system and is never sent to Telegram or the AI provider.");const f=form(body,async()=>{const result=await api("/admin/bot-ai-approvals/"+item.id+"/"+decision,"POST",{owner_password:f.elements.owner_password.value,revision:Number(item.revision)});await saved(result.message);});field(f,"Your current owner password","owner_password","","password",{required:true,autocomplete:"current-password"});submit(f,decision==="approve"?"Approve request":"Reject request");};
      actions.append(button("Approve",()=>review("approve"),"primary"),button("Reject",()=>review("reject"),"danger"));card.append(actions);
    }
    section.append(card);
  }
}

async function openApp() {
  const data=await api("/admin/me");admin=data.admin;paidPlans=data.paid_plans===true;
  // Retain existing logins on upgrade, then keep this panel session in this tab.
  sessionStorage.setItem("charm_admin_token",token);localStorage.removeItem("charm_admin_token");
  $("identity").textContent=admin.username+(admin.is_owner?" · Owner":" · Administrator");
  $("adminsTab").hidden=!admin.is_owner;
  $("aiApprovalsTab").hidden=!admin.is_owner;
  $("appSettingsTab").hidden=!admin.is_owner;
  $("plansTab").hidden=!admin.is_owner;
  document.querySelectorAll("[data-permission]").forEach(n=>n.hidden=!permitted(n.dataset.permission));
  creators=(await api("/admin/creators")).creators;
  $("login").hidden=true;$("app").hidden=false;
  // Links in payment alerts open straight on Payment proofs.
  await navigate(location.hash==="#payments"&&permitted("can_approve_payments")?"payments":"dashboard");
}
async function navigate(next) {
  view=next;listState={page:1,page_size:25,search:"",status:"all",creator:"",sort:"newest"};
  $("notice").textContent="";
  document.querySelectorAll("[data-view]").forEach(n=>n.setAttribute("aria-current",n.dataset.view===view?"page":"false"));
  await loadView();
}
async function loadView() {
  const ticket=++generation;
  if(view==='ai-approvals'){await loadAiApprovals();return;}
  if(view==='app-settings'){await loadAppSettings();return;}
  if(view==='plans'){await loadPlans();return;}
  if(view==='payments'){await loadPayments();return;}
  if(view==='announcements'){await loadAnnouncements();return;}
  if(view==="bot"){await loadBot();return;}
  if(view==="create"){createInvitation();return;}
  if(view==="dashboard"){
    const section=heading("Overview","Viewer accounts and invitations within your permitted scope.");
    const data=await api("/admin/dashboard");if(ticket!==generation)return;
    const stats=el("div",undefined,"stats");
    for(const [key,label] of Object.entries({total_users:"Current viewer accounts",active_users:"Active",disabled_users:"Disabled",retained_expired_users:"Expired · recoverable for 30 days",expiring_soon:"Expiring within 14 days",active_sessions:"Active viewer sessions",unused_invites:"Unused valid codes",expired_users:"Expired · permanently deleted",canceled_users:"Canceled · tracked",deleted_users:"Admin-deleted · tracked"})){
      const tile=el("div",undefined,"card stat");tile.append(el("strong",String(data.dashboard[key]||0)),el("span",label));stats.append(tile);
    }
    section.append(stats,button('View expired accounts',async()=>{await navigate('users');listState.status='expired';await loadView();}),el("p","Expired viewer accounts can be reactivated within 30 days of expiration. After that, personal data is permanently deleted and only anonymous totals remain. Previously deleted accounts cannot be recovered.","help"));
    if(!admin.is_owner){
      const box=el("div",undefined,"card");box.append(el("h2","Your owner-assigned limits"));
      for(const [key,[label]] of Object.entries(LIMITS))box.append(el("p",label+": "+admin.permissions[key]));
      box.append(el("p","Unused valid codes reserve account capacity. Deleting a used code or account does not restore a lifetime creation credit. Contact the owner for a larger budget.","help"));section.append(box);
    }
    return;
  }
  const titles={users:["Users","Manage viewer access, remaining time and the administrator responsible for each account."],invites:["Invitations","Each code is redeemable once. Created and expiration times include the exact time of day."],admins:["Administrators","Only your owner login can create administrators, change their privileges, or disable their access."],activity:["Activity","A scoped record of administrative actions. Deleted viewer identities are not retained."]};
  const section=heading(...titles[view]),toolbar=el("div",undefined,"toolbar");section.append(toolbar);
  if(view==="admins")toolbar.append(button("Add administrator",()=>editAdmin(),"primary"));
  if(view!=="activity"){
    const search=field(toolbar,["invites","users"].includes(view)?"Search account, token or Telegram":"Search","search",listState.search,"search");search.parentElement.classList.add("search");
    let debounce;search.addEventListener("input",()=>{clearTimeout(debounce);debounce=setTimeout(()=>{listState.search=search.value;listState.page=1;run(()=>loadView());},400);});
    const statuses=view==="users"?["all","active","disabled","expired","unlimited","expiring7","expiring14","expiring30"]:view==="admins"?["all","enabled","disabled"]:["all","unused","used","disabled","expired"];
    const status=select(toolbar,"Status","status",statuses.map(x=>[x,({expiring7:"Expiring in 7 days",expiring14:"Expiring in 14 days",expiring30:"Expiring in 30 days"})[x]||x]),listState.status);
    status.addEventListener("change",()=>{listState.status=status.value;listState.page=1;run(()=>loadView());});
  }
  const sorts=view==="users"?["newest","oldest","alphabetical","alphabetical_desc","expires_soon","most_time","last_login"]:view==="invites"?["newest","oldest","expires_soon","duration","creator"]:view==="admins"?["newest","oldest","alphabetical","accounts_created","last_login"]:["newest","oldest"];
  const sort=select(toolbar,"Sort by","sort",sorts.map(x=>[x,x.replaceAll("_"," ")]),listState.sort);
  sort.addEventListener("change",()=>{listState.sort=sort.value;listState.page=1;run(()=>loadView());});
  if(["users","invites"].includes(view)&&(admin.is_owner||permitted("can_manage_all"))){
    const options=[["","All administrators"],...creators.map(c=>[c.id,c.username]),...(view==="users"?[["unattributed","Unknown historical creator"]]:[])];
    const creator=select(toolbar,"Created by","creator",options,listState.creator);creator.addEventListener("change",()=>{listState.creator=creator.value;listState.page=1;run(()=>loadView());});
  }
  const size=select(toolbar,"Per page","page_size",[[25,"25"],[50,"50"],[100,"100"]],listState.page_size);
  size.addEventListener("change",()=>{listState.page_size=Number(size.value);listState.page=1;run(()=>loadView());});
  toolbar.append(button("Refresh",()=>loadView()));
  if(view==='users'){
    toolbar.append(button('Expired Accounts',async()=>{listState.status='expired';listState.page=1;await loadView();}));
    if(listState.status==='expired')section.append(el('p','Expired Accounts — Reactivate within 30 days of expiration to keep the same account. The deletion deadline is shown for each account.','help'));
  }
  const loading=el("p","Loading…","muted");section.append(loading);
  const data=await api("/admin/"+view+"?"+new URLSearchParams(listState));if(ticket!==generation)return;
  loading.remove();const rows=data[view],pagination=data.pagination;
  listState.page=pagination.page;
  const columns={
    users:["Account","Status",paidPlans?"Plan":"Account time","Sessions","Created by","Created / sign-in / activity",""],
    invites:["Code","Status","Used by","Account allowance","Created by","Created","Code expires / redeemed",""],
    admins:["Administrator","Access","Accounts created / active","Ended accounts","Invites / referrals","Last login",""],
    activity:["When","Administrator","Action","Viewer"],
  };
  const wrap=el("div",undefined,"table-wrap"),table=el("table"),head=el("thead"),tr=el("tr");
  columns[view].forEach(text=>tr.append(el("th",text)));head.append(tr);table.append(head);const body=el("tbody");table.append(body);wrap.append(table);section.append(wrap);
  for(const row of rows){
    const tr=el("tr"),values=view==="users"?userRow(row):view==="invites"?inviteRow(row):view==="admins"?adminRow(row):[date(row.created_at),row.admin_name||"—",row.action.replaceAll("_"," "),row.account_name||"—"];
    values.forEach(value=>{const td=el("td");td.append(value instanceof Node?value:document.createTextNode(String(value)));tr.append(td);});body.append(tr);
  }
  if(!rows.length)section.append(el("div","No matching records.","empty"));
  const pager=el("div",undefined,"pagination");
  const prev=button("← Previous",()=>{listState.page--;return loadView();}),next=button("Next →",()=>{listState.page++;return loadView();});
  prev.disabled=pagination.page<=1;next.disabled=pagination.page>=pagination.pages;
  pager.append(prev,el("span","Page "+pagination.page+" of "+pagination.pages+" · "+pagination.total+" records"),next);section.append(pager);
  if(view==="admins")section.append(el("p","Created/active/ended counts refer to direct admin-invite accounts. Referrals are shown separately. Deleted viewers leave anonymous totals only. Historical creator attribution is recovered only where the original invitation record still exists.","help"));
}
const PLAN_STATUS={free:"Free",trial:"Free trial",active:"Paid",legacy:"Unlimited (full access)"};
function planText(p){return (p.status==="active"?p.name+" · Paid":PLAN_STATUS[p.status]||p.status)+(p.paid_until?" · ends "+new Date(p.paid_until*1000).toLocaleDateString():"");}
function userRow(u) {
  const actions=el("div",undefined,"actions");actions.append(button("Manage",()=>editUser(u)));if(permitted("can_view_audit"))actions.append(button("View Activity",()=>userActivityView(u)));if(permitted("can_manage_bot"))actions.append(button("Telegram",()=>editTelegramContact(u,"users")));
  return [cell(u.username,u.email+(u.telegram_contact_username?" · Saved Telegram: @"+u.telegram_contact_username:"")+(u.telegram_id?" · Telegram: "+(u.telegram_username?"@"+u.telegram_username:u.telegram_name)+" · "+u.telegram_id:"")),badge(u.status),(u.plan?cell(u.plan.status==="active"?u.plan.name:PLAN_STATUS[u.plan.status]||u.plan.status,u.plan.paid_until?remaining(u.plan.paid_until)+" · "+date(u.plan.paid_until):"No end date"):cell(remaining(u.expires_at),u.status==='expired'?'Deletes after: '+date(Number(u.expires_at)+30*86400):date(u.expires_at))),String(u.active_sessions)+" / "+u.max_sessions,
    cell(u.created_by_admin_name||"Unknown historical creator",u.origin==="bot_telegram"?"Telegram bot onboarding":u.origin==="referral"?"Via family / friend":u.origin==="admin_invite"?"Direct admin invite":"No surviving attribution"),cell(date(u.created_at),"Last sign-in: "+date(u.last_login_at)+" · Last active: "+date(u.last_active_at)),actions];
}
function inviteRow(i) {
  const actions=el("div",undefined,"actions");actions.append(button("Copy",()=>copy(i.invite_code)),button("Manage",()=>editInvite(i)));
  const usedBy=i.redeemed_by_username?cell(i.redeemed_by_username,i.redeemed_user_status==="disabled"?"Banned":i.redeemed_user_status):cell(i.redeemed_at?"Account no longer available":"Not used");
  return [cell(i.invite_code,i.telegram_id?"Telegram: "+(i.telegram_username?"@"+i.telegram_username:i.telegram_name)+" · "+i.telegram_id:"Manual / Admin"),badge(i.status),usedBy,cell(i.account_duration_days==null?"Unlimited":i.account_duration_days+" days",i.max_sessions+" simultaneous sessions"),i.created_by_admin_name||"—",date(i.created_at),cell(date(i.expires_at),"Redeemed: "+date(i.redeemed_at)),actions];
}
function editInvite(i) {
  const body=openDialog("Manage invitation","Revoking an unused token stops registration. A redeemed token cannot be reused; manage its account to stop access.");
  body.append(el("p",i.invite_code,"code"),el("p","Status: "+i.status),el("p","Created: "+date(i.created_at)),el("p","Redeemed: "+date(i.redeemed_at)),el("p","Used by: "+(i.redeemed_by_username||(i.redeemed_at?"Account no longer available":"Not used"))));
  const actions=el("div",undefined,"form-actions");body.append(actions);
  if(permitted("can_revoke_invites")&&i.status==="unused")actions.append(button("Revoke token",async()=>{
    if(!confirm("Revoke this unused invitation token? It will no longer create an account."))return;
    const result=await api("/admin/invites/"+i.id+"/revoke","POST",{});await saved(result.message);
  },"danger"));
  if(i.redeemed_by_username&&i.redeemed_user_role==="user")actions.append(button("Manage account",async()=>{
    const result=await api("/admin/users/"+encodeURIComponent(i.redeemed_by_user_id));
    $("dialog").close();editUser(result.user);
  },"primary"));
  else if(i.redeemed_user_role==="admin")body.append(el("p","This user is now an administrator. The owner can manage their access under Admins.","help"));
  if(permitted("can_delete_invites"))actions.append(button("Delete invitation history",async()=>{
    if(!confirm("Delete this invitation record? This does not cancel the account and cannot be undone."))return;
    const result=await api("/admin/invites/"+i.id,"DELETE");await saved(result.message);
  },"danger"));
}
function adminRow(a) {
  const actions=el("div",undefined,"actions");actions.append(button("Telegram",()=>editTelegramContact(a,"admins")));if(!a.is_owner)actions.append(button("Permissions",()=>editAdmin(a)),button("Viewing access",()=>editViewing(a)),button("Reset password",()=>resetAdmin(a)));
  return [cell(a.username,a.email+(a.telegram_contact_username?" · Saved contact: @"+a.telegram_contact_username:"")+(a.telegram_contact_id?" · ID "+a.telegram_contact_id:"")),cell(a.is_owner?"Owner":a.enabled?"Panel enabled":"Panel disabled",a.is_owner?"Owner TV access":a.viewer_access?"TV: "+remaining(a.expires_at):"TV: not enabled"),cell(a.accounts_created+" created",a.active_accounts+" active · "+a.disabled_accounts+" disabled"),
    cell(a.accounts_expired+" expired",a.accounts_canceled+" canceled · "+a.accounts_deleted+" deleted"),
    cell(a.pending_invites+" pending · "+a.invites_created+" codes ever",a.referred_accounts+" current referred accounts"),date(a.last_login_at),actions];
}
function createInvitation() {
  const section=heading("Create invitation","Admin-issued access begins when the code is redeemed.");
  if(paidPlans)section.append(el("p",PLANS_NOTE,"callout"));
  if(!permitted("can_create_invites")){section.append(el("p","The owner has not granted invitation creation."));return;}
  const card=el("div",undefined,"card");section.append(card);
  const f=form(card,async()=>{
    const result=await api("/admin/invites","POST",{account_duration_days:unlimited.checked?null:Number(days.value),max_sessions:Number(sessions.value),invite_expires_days:Number(valid.value)});
    const body=openDialog("Invitation ready","Share this code privately with its intended recipient.");
    body.append(el("p",result.invite.invite_code,"code"),el("p","Code expires: "+date(result.invite.expires_at)),el("p","Account: "+(result.invite.account_duration_days==null?"Unlimited · family invites disabled":result.invite.account_duration_days+" days after redemption")));
    body.append(button("Copy invitation code",()=>copy(result.invite.invite_code),"primary"));
  });
  const grid=el("div",undefined,"form-grid");f.append(grid);
  const days=field(grid,"Account duration (days)","days",30,"number",{min:1,max:admin.is_owner?3650:admin.permissions.max_duration_days,required:true});
  if(!admin.is_owner)days.value=Math.min(30,admin.permissions.max_duration_days);
  const sessions=field(grid,"Simultaneous sessions","sessions",1,"number",{min:1,max:admin.is_owner?20:admin.permissions.max_sessions,required:true});
  const valid=field(grid,"Unused code expires after (days)","valid",Math.min(7,admin.is_owner?365:admin.permissions.max_invite_valid_days),"number",{min:1,max:admin.is_owner?365:admin.permissions.max_invite_valid_days,required:true});
  const unlimited=check(f,"Unlimited viewer access · owner only","unlimited");unlimited.parentElement.hidden=!admin.is_owner;
  unlimited.addEventListener("change",()=>{days.disabled=unlimited.checked;});
  f.append(el("p","Unlimited viewer accounts cannot generate family-and-friend invites. Timed users' family invites inherit their remaining expiration date, never a fresh plan duration.","help"));submit(f,"Generate invitation");
}
function editUser(u) {
  const body=openDialog("Manage "+u.username,"Viewer account controls. Changes affect only this account; deleted personal information cannot be restored.");
  body.append(el("p","Last sign-in: "+date(u.last_login_at)));
  if(permitted("can_view_audit"))body.append(button("View Activity",()=>userActivityView(u),"primary"));
  if(u.status==='expired'){
    body.append(el('p','Expired: '+date(u.expires_at)+' · Permanent deletion after: '+date(Number(u.expires_at)+30*86400),'help'));
    if(permitted('can_change_time')&&permitted('can_suspend'))body.append(button('Reactivate / Add Time',()=>{
      $('dialog').close();const target=openDialog('Reactivate '+u.username,'Keep this account’s username, password, Telegram link and saved data. The new access period starts now; the user must sign in again.');
      const rf=form(target,async()=>{const result=await api('/admin/users/'+u.id,'PATCH',{status:'active',extend_days:Number(days.value)});await saved(result.message);});
      const days=field(rf,'New access period (days)','extend_days',Math.min(30,admin.is_owner?3650:admin.permissions.max_duration_days),'number',{required:true,min:1,max:admin.is_owner?3650:admin.permissions.max_duration_days});submit(rf,'Reactivate account');
    },'primary'));
  }
  if(paidPlans)body.append(el("p",PLANS_NOTE,"callout"));
  if(u.plan)body.append(el("p","Plan: "+planText(u.plan)));
  if(u.telegram_id)body.append(el("p","Telegram: "+(u.telegram_username?"@"+u.telegram_username:u.telegram_name)+" · ID "+u.telegram_id+" · "+u.telegram_status));
  const f=form(body,async()=>{
    const changes={};
    if(status&&!status.disabled&&status.value!==u.status)changes.status=status.value;
    if(sessions&&!sessions.disabled&&Number(sessions.value)!==u.max_sessions)changes.max_sessions=Number(sessions.value);
    if(unlimited?.checked && u.expires_at!==null)changes.expires_at=null;
    else if(extend&&!extend.disabled&&extend.value)changes.extend_days=Number(extend.value);
    else if(expiry&&!expiry.disabled&&expiry.value!==initialDate)changes.expires_at=expiry.value?Math.floor(new Date(expiry.value).getTime()/1000):null;
    if(!Object.keys(changes).length){message("No account changes selected.");return;}
    const deleting=changes.status==="expired"||(changes.expires_at!=null&&changes.expires_at<=Date.now()/1000);
    if(deleting&&!confirm("Expire "+u.username+"? Access stops and the account is retained for 30 days after expiration, then permanently deleted."))return;
    const result=await api("/admin/users/"+u.id+(deleting?"?confirm_expire=yes":""),"PATCH",changes);await saved(result.message);
  });
  const grid=el("div",undefined,"form-grid");f.append(grid);
  const status=select(grid,"Status","status",[["active","Active"],["disabled","Banned (disabled)"],...(permitted("can_delete_users")||u.status==='expired'?[["expired","Expired · retain for 30 days"]]:[])],u.status);status.disabled=!permitted("can_suspend")&&!permitted("can_delete_users");
  const sessions=field(grid,"Simultaneous sessions","sessions",u.max_sessions,"number",{min:1,max:admin.is_owner?20:admin.permissions.max_sessions,required:true,disabled:!permitted("can_change_sessions")});
  const timeAllowed=permitted("can_change_time")&&(admin.is_owner||u.expires_at!==null);
  const initialDate=u.expires_at===null?"":new Date(u.expires_at*1000-new Date(u.expires_at*1000).getTimezoneOffset()*60000).toISOString().slice(0,16);
  const expiry=field(grid,"Expiration date (your local time)","expires",initialDate,"datetime-local",{disabled:!timeAllowed});
  const extend=field(grid,"Or add days (leave blank for no extension)","extend","","number",{min:1,max:admin.is_owner?3650:admin.permissions.max_duration_days,disabled:!timeAllowed});
  const unlimited=admin.is_owner?check(f,"Unlimited viewer access · family invites disabled","unlimited",u.expires_at===null):null;
  function toggleTime(){expiry.disabled=!timeAllowed||!!unlimited?.checked;extend.disabled=expiry.disabled;expiry.required=timeAllowed&&!unlimited?.checked&&!extend.value;}
  unlimited?.addEventListener("change",toggleTime);extend.addEventListener("input",toggleTime);toggleTime();
  f.append(el("p","Current access: "+remaining(u.expires_at)+". Use either an expiration date or an extension. Delegated administrators cannot exceed their maximum resulting days remaining.","help"));
  submit(f,"Save account changes");
  const actions=el("div",undefined,"form-actions");body.append(actions);
  if(permitted("can_suspend"))actions.append(button(u.status==="disabled"?"Unban account":"Ban account",async()=>{
    const banning=u.status!=="disabled";
    if(!confirm((banning?"Ban ":"Unban ")+u.username+(banning?"? All current sessions will be revoked and login blocked.":"? They can sign in again while their account time remains valid.")))return;
    await api("/admin/users/"+u.id,"PATCH",{status:banning?"disabled":"active"});
    await saved(banning?"Account banned and all sessions revoked.":"Account unbanned. The user can sign in again.");
  },u.status==="disabled"?"primary":"danger"));
  if(admin.is_owner)actions.append(button("Give this user admin access",()=>{$("dialog").close();editAdmin(undefined,u.username);}));
  if(permitted("can_force_logout"))actions.append(button("Sign out all sessions",async()=>{if(confirm("Sign out every session for "+u.username+"?")){await api("/admin/users/"+u.id+"/logout","POST",{});await saved("All sessions revoked.");}}));
  if(permitted("can_reset_password"))actions.append(button("Verified account recovery",()=>{
    $("dialog").close();const target=openDialog("Verified account recovery",u.username+' · For legacy accounts or lost Telegram access. The user chooses their own new password in the app.');
    const rf=form(target,async()=>{const result=await api('/admin/users/'+u.id+'/recovery','POST',{ownership_verified:verified.checked,reason:reason.value,admin_password:password.value});password.value='';rf.replaceChildren(el('p','Give this code privately to the verified owner. It can start one recovery request and expires in one hour.'),el('p',result.recovery.code,'code'),el('p','In the app: Forgot Password → Lost Telegram / legacy account help.'));});
    const reason=field(rf,'How did you verify account ownership?','reason','','text',{required:true,minLength:15,maxLength:500});
    const verified=check(rf,'I verified this person owns the existing account.','ownership_verified');
    const password=field(rf,'Your administrator password','password','','password',{required:true,autocomplete:'current-password'});
    submit(rf,'Issue one-time recovery code');
  }));
  if(permitted("can_delete_users"))actions.append(button("Delete account",()=>{$("dialog").close();const target=openDialog("Permanently delete account","This removes "+u.username+"'s personal information and releases their inviter's eligible slot. This cannot be undone.");
    const df=form(target,async()=>{await api("/admin/users/"+u.id,"DELETE",{confirmation:confirmation.value});await saved("Account and personal data deleted.");});const confirmation=field(df,"Type "+u.username+" to confirm","confirmation","","text",{required:true});submit(df,"Permanently delete");},"danger"));
}
function editAdmin(existing,existingUsername="") {
  if(!admin.is_owner)return;
  const body=openDialog(existing?"Permissions · "+existing.username:"Add administrator","Only the owner can manage this area. An existing user can use one login for TV and this panel. Staff cannot add administrators or grant unlimited viewer access.");
  const f=form(body,async()=>{
    const permissions=Object.fromEntries(Object.keys(FLAGS).map(key=>[key,f.elements[key].checked?1:0]));
    for(const key of Object.keys(LIMITS))permissions[key]=Number(f.elements[key].value);
    permissions.enabled=f.elements.enabled.checked?1:0;
    const payload={permissions,owner_password:f.elements.owner_password.value};
    if(!existing){
      if(f.elements.account_mode.value==="existing")payload.existing_username=f.elements.existing_username.value;
      else Object.assign(payload,{username:f.elements.username.value,email:f.elements.email.value,password:f.elements.password.value,viewing_days:Number(f.elements.viewing_days.value)});
    }
    const result=await api("/admin/admins"+(existing?"/"+existing.id:""),existing?"PATCH":"POST",payload);
    creators=(await api("/admin/creators")).creators;await saved(result.message);
  });
  if(!existing){
    const mode=select(f,"Account to use","account_mode",[["existing","Use existing user"],["new","Create new shared login"]],"existing");
    const existingField=field(f,"Existing Charming MediaLab username","existing_username",existingUsername,"text",{required:true,autocomplete:"off"});
    const grid=el("div",undefined,"form-grid");f.append(grid);
    field(grid,"New username","username","","text",{required:true,minLength:3,maxLength:32,pattern:"[a-zA-Z0-9._-]{3,32}",autocomplete:"off"});
    field(grid,"Email","email","","email",{required:true,autocomplete:"off"});
    field(grid,"Initial password for app and panel (12+ characters)","password","","password",{required:true,minLength:12,maxLength:256,autocomplete:"new-password"});
    field(grid,"Initial TV access (days)","viewing_days",30,"number",{required:true,min:1,max:3650});
    const help=el("p","An existing user's username, email, password, remaining TV time and settings are preserved. Existing sessions are signed out once when admin access is granted. Deleted accounts cannot be restored through this option.","help");f.append(help);
    const toggle=()=>{const reuse=mode.value==="existing";existingField.parentElement.hidden=!reuse;existingField.disabled=!reuse;grid.hidden=reuse;grid.querySelectorAll("input").forEach(input=>input.disabled=reuse);};
    mode.addEventListener("change",toggle);toggle();
  }
  check(f,"Panel access enabled","enabled",existing?existing.enabled:1);
  f.append(el("h3","Privileges"));for(const [key,label] of Object.entries(FLAGS))check(f,label,key,existing?.permissions[key]||false);
  f.append(el("h3","Budgets and limits"),el("p","A zero account/code budget permits no creation. Valid unused codes reserve capacity. Open accounts include disabled accounts until expired/deleted. The lifetime budget is spent only when a code is redeemed; deleting history never restores it. Family referrals are tracked separately from direct admin creation.","help"));
  const grid=el("div",undefined,"form-grid");f.append(grid);
  for(const [key,[label,min,max,fallback]] of Object.entries(LIMITS))field(grid,label,key,existing?.permissions[key]??fallback,"number",{min,max,required:true});
  field(f,"Your current owner password to authorize these changes","owner_password","","password",{required:true,autocomplete:"current-password"});
  f.append(el("p","Changing permissions or disabling access revokes this administrator's current sessions. Existing viewer accounts and their expiration dates are unchanged.","help"));submit(f,existing?"Save permissions":"Create administrator");
}
async function editTelegramContact(person,kind){
  const path='/admin/'+kind+'/'+encodeURIComponent(person.id)+'/telegram',data=await api(path);
  const body=openDialog('Telegram contact · '+person.username,'Contact details and verified account access are shown separately below.');
  body.append(el('p','App login: '+person.username+' · Email: '+person.email));
  if(data.linked)body.append(el('p','Verified bot link: '+data.linked.name+' · ID '+data.linked.telegram_id+(data.linked.username?' · @'+data.linked.username:'')));
  if(!data.linked)body.append(el('p','Not verified: saving a contact below does not link app access, password recovery or bot account commands. In the Charming MediaLab Android app, open Settings → Account → Link Telegram / Account Recovery to verify the link.','help'));
  const instructions=el('section',undefined,'card');instructions.append(el('h3','How to verify an existing account'));for(const step of data.link_instructions||[])instructions.append(el('p',step));body.append(instructions);
  const f=form(body,async()=>{await api(path,'PUT',{username:username.value,telegram_id:telegramId.value,...(ownerPassword?{owner_password:ownerPassword.value}:{})});await saved('Telegram contact saved.');});
  const username=field(f,'Telegram username (optional; @name)','telegram_username',data.contact.username,'text',{maxLength:33,autocomplete:'off'});
  const telegramId=field(f,'Recorded Telegram ID (optional)','telegram_id',data.contact.telegram_id||'','text',{inputMode:'numeric',pattern:'[1-9][0-9]{4,19}'});
  const matches=el('div',undefined,'card');f.append(matches);
  const showMatches=list=>{matches.replaceChildren();for(const m of list){const row=el('p',m.name+(m.username?' · @'+m.username:' · no public username')+' · ID '+m.telegram_id);row.append(button('Use this ID',()=>{telegramId.value=m.telegram_id;}));matches.append(row);}if(!list.length)matches.append(el('p','No matching recorded member. You can save the username now and add their ID after Mr. Charm sees them.','help'));};
  showMatches(data.matches);
  f.append(button('Find recorded member by username',async()=>{const result=await api(path+'?username='+encodeURIComponent(username.value));showMatches(result.matches);}));
  if(data.support_members?.length){const chosen=select(f,'Or choose a known support admin','support_person',[['','Select a person'],...data.support_members.map(m=>[m.telegram_id,m.name+(m.username?' (@'+m.username+')':'')])],'');chosen.addEventListener('change',()=>{if(chosen.value)telegramId.value=chosen.value;});}
  f.append(el('p','The ID keeps this contact identifiable if their username changes. Contact details help identify records; they do not change verified account links, tokens, passwords or admin permissions. Clear both fields to remove the saved contact.','help'));
  const ownerPassword=kind==='admins'?field(f,'Your owner password','owner_password','','password',{required:true,autocomplete:'current-password'}):null;
  submit(f,'Save Telegram contact');
}
function editViewing(a) {
  if(!admin.is_owner)return;
  const body=openDialog("Viewing access · "+a.username,"Use this same administrator username and password in Charming MediaLab. No invitation or second account is needed. Expired TV time stops viewing, but panel access remains.");
  const f=form(body,async()=>{
    const expiryValue=unlimited.checked?null:Math.floor(new Date(expiry.value).getTime()/1000);
    await api("/admin/admins/"+a.id+"/viewing","PATCH",{owner_password:ownerPassword.value,viewer_access:enabled.checked?1:0,expires_at:expiryValue,max_sessions:Number(sessions.value)});
    await saved("Viewing access saved. The administrator can sign in to the app with their existing login. Panel permissions are unchanged.");
  });
  const enabled=check(f,"Enable TV access with this login","viewer_access",a.viewer_access);
  const initial=a.expires_at==null?Date.now()+30*86400000:a.expires_at*1000;
  const expiry=field(f,"TV expiration (your local time)","expires_at",new Date(initial-new Date(initial).getTimezoneOffset()*60000).toISOString().slice(0,16),"datetime-local",{required:true});
  const unlimited=check(f,"Unlimited TV access · owner grant only; family invites disabled","unlimited",!!a.viewer_access&&a.expires_at==null);
  unlimited.addEventListener("change",()=>{expiry.disabled=unlimited.checked;expiry.required=!unlimited.checked;});expiry.disabled=unlimited.checked;expiry.required=!unlimited.checked;
  const sessions=field(f,"Simultaneous sessions","max_sessions",a.viewer_max_sessions||2,"number",{min:1,max:20,required:true});
  const ownerPassword=field(f,"Your owner password","owner_password","","password",{required:true,autocomplete:"current-password"});
  f.append(el("p","This does not recreate data from a previously deleted viewer account. Viewing changes sign out current sessions; sign in again with the same credentials.","help"));
  submit(f,"Save viewing access");
}
function resetAdmin(a) {
  const body=openDialog("Reset administrator password",a.username+" will be signed out. Your owner password is required.");
  const f=form(body,async()=>{await api("/admin/admins/"+a.id+"/password","POST",{owner_password:ownerPassword.value,new_password:password.value});await saved("Administrator password changed; sessions revoked.");});
  const password=field(f,"New administrator password","new_password","","password",{required:true,minLength:12,maxLength:256,autocomplete:"new-password"});
  const ownerPassword=field(f,"Your owner password","owner_password","","password",{required:true,autocomplete:"current-password"});submit(f,"Reset administrator password");
}
$("closeDialog").addEventListener("click",()=>$("dialog").close());
$("nav").addEventListener("click",e=>{const item=e.target.closest("[data-view]");if(item)run(()=>navigate(item.dataset.view));});
$("logout").addEventListener("click",()=>run(async()=>{try{await api("/auth/logout","POST",{});}finally{clearSession();}}));
$("loginForm").addEventListener("submit",e=>{e.preventDefault();const f=e.target;run(async()=>{try{
  $("loginError").textContent="";const data=await api("/auth/login","POST",{login:f.elements.login.value,password:f.elements.password.value});
  if(data.user.role!=="admin")throw new Error("This login is not an administrator account.");
  token=data.token;await openApp();f.elements.password.value="";
}catch(error){clearSession();$("loginError").textContent=error.message;}},f.querySelector("button"));});
if(token)run(async()=>{try{await openApp();}catch(error){clearSession();$("loginError").textContent=error.message;}});

function activityDuration(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  if (seconds < 60) return seconds + " sec";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + " hr " + minutes % 60 + " min";
}
function activityTable(parent, columns, rows) {
  const wrap = el("div", undefined, "table-wrap"), table = el("table"), head = el("thead"), header = el("tr"), body = el("tbody");
  for (const name of columns) header.append(el("th", name));
  head.append(header);table.append(head,body);wrap.append(table);parent.append(wrap);
  for (const values of rows) {
    const row = el("tr");for (const value of values) row.append(el("td", String(value)));body.append(row);
  }
  if (!rows.length) parent.append(el("p", "No records for this selection.", "empty"));
}
async function userActivityView(user) {
  const body = openDialog("App activity · " + user.username, "Sign-ins, saved sessions and recorded Charming MediaLab usage for this account.");
  const controls = el("div", undefined, "toolbar"), result = el("div");body.append(controls,result);
  const period = select(controls, "Time range", "activity_period", [["1","Today (UTC)"],["7","7 days"],["30","30 days"],["all","All recorded history"]], "30");
  const category = select(controls, "Events", "activity_category", [["all","All account events"],["logins","Sign-ins and sign-outs"]], "all");
  let page = 1, requestSequence = 0;
  const names = { login:"Successful sign-in",login_failed:"Failed sign-in",account_registered:"Account created and signed in",logout:"Signed out",sign_out_all:"Signed out all sessions",force_logout:"Administrator signed out all sessions",session_created:"Historical session created",session_limit_replaced:"Previous session revoked at login limit",password_changed:"Password changed",password_reset_by_admin:"Administrator reset password",password_reset_telegram_approved:"Telegram-approved password reset" };
  async function load() {
    const sequence = ++requestSequence;
    result.setAttribute("aria-busy", "true");
    try {
      const query = new URLSearchParams({period:period.value,category:category.value,page:String(page)});
      const {activity:a} = await api("/admin/users/" + encodeURIComponent(user.id) + "/activity?" + query);
      if (sequence !== requestSequence || !result.isConnected || !$("dialog").open) return;
      page = a.pagination.page;result.replaceChildren();
      const summary = a.summary, stats = el("div", undefined, "stats");
      for (const [label,value] of [["Last sign-in",date(summary.last_sign_in_at)],["Last active",date(summary.last_active_at)],["App presence",summary.online?"Recently active":"No recent app heartbeat"],["Valid sessions",String(summary.active_sessions)]]) {
        const card = el("div", undefined, "card stat");card.append(el("strong",value),el("span",label));stats.append(card);
      }
      result.append(stats);
      if (summary.last_sign_in_recovered) result.append(el("p", "Last sign-in was recovered from an existing session's creation time.", "help"));
      result.append(el("p", "Last active is the most recent authenticated server contact. Reopening a saved session does not count as a new password sign-in. Times use your local timezone; usage days and date filters use UTC.", "help"));
      result.append(el("h3", "Activity timeline"));
      activityTable(result,["Date / time","Event","Recorded by"],a.events.map(e=>[date(e.created_at),names[e.action]||e.action.replaceAll("_"," "),e.source==="session_record"?"Recovered session record":e.admin_name||"Account service"]));
      const pager = el("div",undefined,"pagination"),previous=button("← Previous",()=>{page--;return load();}),next=button("Next →",()=>{page++;return load();});
      previous.disabled=page<=1;next.disabled=page>=a.pagination.pages;
      pager.append(previous,el("span","Page "+page+" of "+a.pagination.pages+" · "+a.pagination.total+" events"),next);result.append(pager);
      result.append(el("p", "Historical session records confirm a session was created; they are not newly recorded login events. Earlier failed attempts and exact historical sign-out times cannot be reconstructed if they were never logged.", "help"));
      result.append(el("h3", "Stored sessions"),el("p", "Latest 50 sessions, across all dates. Active means the login remains valid; it does not mean the user is watching now.", "help"));
      activityTable(result,["Created","Last contact","Expires","Status"],a.sessions.map(s=>[date(s.created_at),date(s.last_activity_at),date(s.expires_at),s.state]));
      if(a.sessions_truncated)result.append(el("p","Showing the latest 50 of "+summary.stored_sessions+" stored sessions.","help"));
      result.append(el("h3", "Usage in selected range"),el("p","Live TV: "+activityDuration(a.usage.iptv_seconds)+" · VOD: "+activityDuration(a.usage.vod_seconds)+" · Foreground: "+activityDuration(a.usage.foreground_seconds)+" · App visits: "+a.usage.visits));
      result.append(el("p","Usage tracking started: "+date(a.usage_tracking_started_at)+". Durations are recorded heartbeat estimates. Visits are returns after a gap, not password logins. Showing up to 90 daily records.","help"));
      activityTable(result,["Day (UTC)","Live TV","VOD","Foreground","Visits"],a.days.map(d=>[new Date(Number(d.day)*1000).toISOString().slice(0,10),activityDuration(d.iptv_seconds),activityDuration(d.vod_seconds),activityDuration(d.foreground_seconds),d.visits]));
    } finally { if(sequence===requestSequence)result.removeAttribute("aria-busy"); }
  }
  for(const input of [period,category])input.addEventListener("change",()=>{page=1;run(load);});
  controls.append(button("Refresh",load),button("Back to account",()=>editUser(user)));
  result.append(el("p","Loading account activity…","muted"));
  await load();
}
