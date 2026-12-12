/* Mr. Charm control center extends the existing authenticated panel. */
const BOT_LABELS={guide:'Charming MediaLab User Guide · full two-part version',rules:'Rules & Information',downloads:'Download message',whats_new:'What’s New',broadcast:'Admin Broadcast',status:'Service Status',welcome:'Member welcome',waiting:'Join-request welcome',acknowledgment:'Public acknowledgment',reminder:'Recurring announcement',about:'About Mr. Charm'};
BOT_LABELS.app_help='Sources, Real-Debrid, Xtream & Multiview Help';
let botTab='Dashboard';
let botDashboardFilter='all';
let botDeliveryStatus='all';
async function loadBot(){window.charmPopupFromBot=false;
 const section=heading('Mr. Charm Control Center','Manage your Telegram assistant, member links, support and editable content.');
 const tabs=el('div',undefined,'bot-tabs');section.append(tabs);
 for(const name of ['Dashboard','Members','Group Invites','Content','Downloads','Website','App Release','App Usage','Update Popups','AI Conversations','Support','Support Admins','Bot Settings','Audit Log'])tabs.append(button(name,()=>{botTab=name;return loadBot();},botTab===name?'primary':''));
 const box=el('div',undefined,'bot-workspace');section.append(box);
 if(botTab==='Content')return botContent(box);
 if(botTab==='Downloads')return botDownloads(box);
 if(botTab==='Website')return botWebsite(box);
 if(botTab==='App Release')return botRelease(box);
 if(botTab==='App Usage')return botUsage(box);
 if(botTab==='Bot Settings')return botSettings(box);
 if(botTab==='Members')return botMembers(box);
 if(botTab==='Group Invites')return botGroupInvites(box);
 if(botTab==='Update Popups'){botTab='Dashboard';window.charmPopupFromBot=true;return navigate('announcements');}
 if(botTab==='AI Conversations'){if(!admin.is_owner){box.append(el('p','Only the owner can configure AI.'));return;}return botAISettings(box);}
 if(botTab==='Support')return charmSupport(box);
 if(botTab==='Support Admins')return botSupportAdmins(box);
 if(botTab==='Audit Log'){const d=await api('/admin/bot/events');return botEventList(box,d.events);}
 const d=await api('/admin/bot/dashboard');
 const controls=el('div',undefined,'form-actions'),label=el('label','Show '),filter=el('select');
 filter.setAttribute('aria-label','Dashboard information');
 for(const [value,text] of [['all','All dashboard information'],['recurring','Recurring announcement'],['deliveries','Recent deliveries'],['errors','Delivery errors'],['totals','Member and support totals'],['usage','Usage counts']]){const option=el('option',text);option.value=value;filter.append(option);}
 const kinds=[...new Set(['broadcast','website',...d.jobs.map(j=>j.kind)])];
 for(const kind of kinds){const option=el('option',({'broadcast':'Broadcasts','website':'Website announcements','website_manual':'Website announcements · manual','delete':'Message cleanup'}[kind]||kind.replaceAll('_',' ')));option.value='delivery:'+kind;filter.append(option);}
 filter.value=botDashboardFilter;label.append(filter);
 const statusLabel=el('label','Delivery status '),status=el('select');status.setAttribute('aria-label','Delivery status');
 for(const value of ['all','pending','sending','sent','failed','canceled']){const option=el('option',value==='all'?'All statuses':value.charAt(0).toUpperCase()+value.slice(1));option.value=value;status.append(option);}status.value=botDeliveryStatus;statusLabel.append(status);
 controls.append(label,statusLabel,button('Refresh status',()=>loadBot()));box.append(controls);
 const sections=[];
 function group(kind){const section=el('section');sections.push([kind,section]);box.append(section);return section;}
 const stats=group('totals');stats.className='stats';
 for(const [label,n] of [['Telegram members recorded',d.members.n],['Unresolved support tickets',d.tickets.n]]){const card=el('div',undefined,'card stat');card.append(el('strong',String(n)),el('span',label));stats.append(card);}
 const recurring=group('recurring'),r=d.recurring;
 recurring.append(el('h2','Recurring announcement'));
 if(r){const card=el('div',undefined,'card');recurring.append(card);
 const time=n=>n?new Date(n*1000).toLocaleString(undefined,{timeZoneName:'short'}):'Not recorded';
 card.append(el('strong',r.enabled?'Schedule enabled':r.blocked),el('p','Last successful post: '+time(r.last_sent?.created_at)),el('p','Next scheduled post: '+(!r.enabled?'Not scheduled':r.due_now?'Due now — waiting for the next scheduler check':time(r.next_at))),el('p','Repeats every '+r.interval_hours+' hours'),el('p','Last send error: '+(r.last_error?time(r.last_error.created_at)+' — '+r.last_error.detail:'None recorded')),
 el('p',r.retention==='until_manual_deletion'?'Recurring announcements stay visible until you manually delete them. Later announcements and cleanup timers do not remove them.':'Public bot messages currently disappear after '+r.cleanup_minutes+' minutes.','help'),el('p','Status checked: '+time(r.checked_at),'help'));
 card.append(button('Push now',async()=>{
  const saved=(await api('/admin/bot/content')).content.find(c=>c.key==='reminder');
  const result=await api('/admin/bot/recurring/send','POST',{revision:saved.revision});
  await loadBot();message('Recurring announcement sent. Next scheduled: '+date(result.recurring.next_at));
 },'primary'));
 const history=el('details');history.append(el('summary','Recent announcement activity'));
 for(const event of r.history){history.append(el('p',time(event.created_at)+' · '+({'reminder_sent':'Post accepted by Telegram','reminder_send_failed':'Post failed','reminder_delete_failed':'Previous-message cleanup warning'}[event.action]||event.action)+' · '+event.detail));}card.append(history);
 }
 const deliveryCards=[];
 const deliveries=group('deliveries');deliveries.append(el('h2','Recent deliveries'),el('p','Queued broadcasts and website posts. Recurring announcements are listed separately above.','help'));
 for(const j of d.jobs){const card=el('div',undefined,'card');card.append(el('strong',j.kind+' · '+j.status),el('p',date(j.due_at)),el('p',j.error||j.body.slice(0,150)));if(j.status==='pending')card.append(button('Cancel queued message',async()=>{await api('/admin/bot/jobs/'+j.id,'DELETE');await loadBot();}));deliveries.append(card);deliveryCards.push([j,card]);}
 const noMatches=el('p','No deliveries match these filters.');deliveries.append(noMatches);
 if(!d.jobs.length)deliveries.append(el('p','No queued delivery history yet.'));
 const errors=group('errors');errors.append(el('h2','Delivery errors'));
 const failed=d.jobs.filter(j=>j.status==='failed');
 for(const j of failed)errors.append(el('p',date(j.due_at)+' · '+j.kind+' · '+j.error));
 if(r?.last_error)errors.append(el('p',date(r.last_error.created_at)+' · Recurring announcement · '+r.last_error.detail));
 if(!failed.length&&!r?.last_error)errors.append(el('p','No send errors recorded in the available history.'));
 const usage=group('usage');usage.append(el('h2','Usage counts'));for(const a of d.analytics)usage.append(el('p',a.action.replaceAll('_',' ')+': '+a.n));
 const applyFilter=()=>{botDashboardFilter=filter.value;botDeliveryStatus=status.value;
 const deliveryKind=botDashboardFilter.startsWith('delivery:')?botDashboardFilter.slice(9):null;
 for(const [kind,section] of sections)section.hidden=botDashboardFilter!=='all'&&botDashboardFilter!==kind&&!(kind==='deliveries'&&deliveryKind);
 let matches=0;for(const [job,card] of deliveryCards){card.hidden=!!(deliveryKind&&job.kind!==deliveryKind&&!(deliveryKind==='website'&&job.kind==='website_manual'))||(botDeliveryStatus!=='all'&&job.status!==botDeliveryStatus);if(!card.hidden)matches++;}noMatches.hidden=matches>0;
 statusLabel.hidden=!(botDashboardFilter==='all'||botDashboardFilter==='deliveries'||deliveryKind);
 };
 filter.addEventListener('change',applyFilter);status.addEventListener('change',applyFilter);applyFilter();

}
function botText(parent,label,value){const l=el('label',label),t=el('textarea');t.value=value||'';t.rows=16;l.append(t);parent.append(l);return t;}
async function botGroupInvites(box){
 box.append(el('h2','Personal Telegram group invites'),el('p','Create a separate link for each person, even if they do not have Telegram yet. A human admin verifies the requester and approves them. After they join, Mr. Charm records their identity, revokes the link and continues the existing app-token process.','help'));
 const card=el('div',undefined,'card');box.append(card);
 const label=field(card,'Recipient name or label','groupInviteLabel',''),recipient=field(card,'Telegram user ID (optional; leave blank if unknown)','groupInviteId','','text'),username=field(card,'Username (optional, for your records)','groupInviteUsername','');
 const minutes=field(card,'Link expires after (minutes)','groupInviteMinutes','60','number',{min:1,max:525600});
 const noExpiry=check(card,'No expiration','groupInviteNoExpiry',false);noExpiry.onchange=()=>{minutes.disabled=noExpiry.checked;};
 const approved=check(card,'I authorize an invite for this recipient','groupInviteApproved',false);
 card.append(button('Create personal invite',async()=>{
  if(!minutes.disabled&&!minutes.reportValidity())return;
  await api('/admin/bot/group-invites','POST',{recipient_label:label.value,telegram_id:recipient.value,username:username.value,approved:approved.checked,expires_at:noExpiry.checked?null:Math.floor(Date.now()/1000)+Number(minutes.value)*60});
  await loadBot();message('Invite created. Copy the link from its record and send it to the intended person.');
 },'primary'));
 const search=field(box,'Search recipient label, ID or username','groupInviteSearch',''),results=el('div');box.append(results);let page=1;
 const refresh=async()=>{
  const d=await api('/admin/bot/group-invites?'+new URLSearchParams({search:search.value,page}));results.replaceChildren();
  for(const i of d.invites){
   const item=el('div',undefined,'card');results.append(item);
   item.append(el('h3',i.recipient_label),el('p',(i.username?'@'+i.username+' · ':'')+(i.telegram_id||'Telegram identity awaits human verification')),el('p','Status: '+i.display_status+' · Human approval required'),el('p','Created: '+date(i.created_at)+' · Expires: '+(i.expires_at?date(i.expires_at):'No expiration')),el('p','Requested: '+date(i.request_at)+' · Admitted: '+date(i.used_at)+' · Join recorded: '+date(i.joined_at)),el('p','Joined by: '+(i.used_by||'Not yet')+(i.used_username?' (@'+i.used_username+')':'')),el('p','Link revoked: '+(i.revoked_at?date(i.revoked_at):'Not yet')));
   if(Number(i.requester_count)>1)item.append(el('p','Warning: '+i.requester_count+' different Telegram accounts requested this one link. Verify the intended person before approving anyone.','help'));
   if(i.last_error)item.append(el('p',i.last_error,'help'));
   if(i.invite_link){const link=field(item,'Invite link','link-'+i.id,i.invite_link);link.readOnly=true;item.append(button('Copy link',async()=>{await navigator.clipboard.writeText(i.invite_link);message('Link copied.');}));}
   if(!i.revoked_at&&i.invite_link)item.append(button('Revoke invite',async()=>{if(!confirm('Revoke only this invite for '+i.telegram_id+'? This does not remove someone already admitted.'))return;const r=await api('/admin/bot/group-invites/'+i.id,'DELETE');await refresh();message(r.invite.revoked_at?'Invite revoked.':'Invite blocked locally. Telegram revocation is pending and will retry.');},'danger'));
   item.append(button(i.display_status==='pending'?'Review and approve requester':'View join attempts',async()=>{const r=await api('/admin/bot/group-invites/'+i.id+'/attempts');const body=openDialog('Join requests for '+i.recipient_label,'Verify the requester is the intended person before approving. A forwarded link does not prove identity.');for(const a of r.attempts){body.append(el('p',date(a.requested_at)+' · '+a.telegram_id+(a.username?' (@'+a.username+')':'')+' · '+a.outcome));if(i.display_status==='pending'&&a.outcome==='waiting')body.append(button('Approve '+a.telegram_id,async()=>{if(!confirm('I have verified Telegram ID '+a.telegram_id+' is '+i.recipient_label+'. Approve admission?'))return;await api('/admin/bot/group-invites/'+i.id+'/approve','POST',{telegram_id:a.telegram_id});$('dialog').close();await refresh();},'primary'));}if(!r.attempts.length)body.append(el('p','No requests yet.'));}));
  }
  if(!d.invites.length)results.append(el('p','No matching group invites.'));
  const pager=el('div',undefined,'form-actions');if(page>1)pager.append(button('Previous',()=>{page--;return refresh();}));if(d.invites.length===50)pager.append(button('Next',()=>{page++;return refresh();}));results.append(pager);
 };
 box.insertBefore(button('Search / refresh',()=>{page=1;return refresh();}),results);await refresh();
}
async function botContent(box){
 const [d,configuration]=await Promise.all([api('/admin/bot/content'),api('/admin/bot/settings')]);
 for(const c of d.content){if(c.key==='downloads')continue;
 const card=el('details',undefined,'card bot-editor');card.append(el('summary',BOT_LABELS[c.key]));box.append(card);
 const body=el('div',undefined,'bot-editor-body');card.append(body);
 if(c.key==='reminder'){
 const s=configuration.settings,schedule=el('div',undefined,'card');body.append(schedule);
 const enabled=check(schedule,'Recurring announcement enabled','reminder_enabled',s.reminder_enabled);
 const hours=field(schedule,'Announcement interval (hours)','reminder_hours',s.reminder_hours,'number',{min:1,max:24});
 schedule.append(el('p','Choose 1–24 whole hours. Enabling the schedule starts the timer now. Push now sends the saved message immediately and restarts that timer. Earlier announcements remain until you manually delete them. Save text changes before pushing.','help'));
 schedule.append(button('Save announcement schedule',async()=>{
  if(!hours.reportValidity())return;
  await api('/admin/bot/settings','PUT',{...s,reminder_enabled:enabled.checked,reminder_hours:Number(hours.value)});
  await loadBot();message('Announcement schedule saved.');
 },'primary'));
 const recurring=(await api('/admin/bot/dashboard')).recurring;
 schedule.append(el('p','Last sent: '+date(recurring.last_sent?.created_at)+' · Next scheduled: '+date(recurring.next_at),'help'));
 schedule.append(button('Push now',async()=>{
  const result=await api('/admin/bot/recurring/send','POST',{revision:c.revision});
  await loadBot();message('Recurring announcement sent. Next scheduled: '+date(result.recurring.next_at));
 },'primary'));
}
 const on=check(body,c.key==='reminder'?'Message enabled':'Enabled','enabled',!!c.enabled),text=botText(body,'Message text',c.body);
 if(['broadcast','reminder','welcome','waiting','acknowledgment'].includes(c.key))messageCounter(body,text,3500);
 const preview=el('div',undefined,'bot-preview');preview.hidden=true;body.append(preview);
 body.append(el('p','Blank content is saved as disabled. Use {name} in welcome and acknowledgment messages.','help'));
 const actions=el('div',undefined,'form-actions');body.append(actions);
 actions.append(button('Save',async()=>{const result=await api('/admin/bot/content/'+c.key,'PUT',{body:text.value,enabled:on.checked,revision:c.revision});Object.assign(c,result.content);message('Saved. You can send it now.');},'primary'),button('Preview',()=>{preview.replaceChildren();preview.append(richPreview(text.value));preview.hidden=!preview.hidden;}),button('Clear / leave blank',()=>{text.value='';on.checked=false;message('Cleared in this editor. Press Save to apply.');}),button('History / Restore',()=>botHistory(c)));
 if(c.key==='broadcast')actions.append(button('Send to group',()=>{
 const b=openDialog('Review broadcast','This sends the saved broadcast to your configured Telegram group.');b.append(el('pre',c.body,'bot-preview'));
 b.append(button('Send saved broadcast',async()=>{await api('/admin/bot/broadcast','POST',{revision:c.revision});$('dialog').close();message('Broadcast queued. Check Dashboard for delivery.');},'primary'));
 }));
 }
}
async function botHistory(c){const d=await api('/admin/bot/content/'+c.key+'/history'),body=openDialog('Content history','Restore makes a saved older version current; it does not send messages.');if(!d.history.length)body.append(el('p','No previous saved versions yet.'));
 for(const h of d.history){const item=el('details',undefined,'card');item.append(el('summary','Revision '+h.revision+' · '+date(h.updated_at)),el('pre',h.body,'bot-preview'),button('Restore this version',async()=>{await api('/admin/bot/content/'+c.key,'PUT',{body:h.body,enabled:!!h.enabled,revision:c.revision});$('dialog').close();await loadBot();}));body.append(item);}}
async function botDownloads(box){
 const d=await api('/admin/bot/settings'),s=d.settings,codes=s.download_codes||[{label:'Primary',code:'2977459',enabled:true},{label:'Backup 1',code:'',enabled:false},{label:'Backup 2',code:'',enabled:false}];
 const card=el('div',undefined,'card');box.append(card,el('p','Only enabled codes containing a value are shown. All three may be blank.','help'));
 const inputs=codes.map((c,i)=>{const g=el('div',undefined,'form-grid');card.append(el('h2',i===0?'Primary code':'Alternative code '+i),g);const input={label:field(g,'Label','label'+i,c.label),code:field(g,'Downloader code','code'+i,c.code),enabled:check(g,'Enabled','on'+i,c.enabled)};g.append(button('Clear code',()=>{input.code.value='';input.enabled.checked=false;message('Code cleared in this form. Save downloads to apply.');}));return input;});
 const version=field(card,'App version (optional)','version',s.app_version||''),link=field(card,'Direct download link (optional)','url',s.download_url||'','url');
 card.append(button('Save downloads',async()=>{await api('/admin/bot/settings','PUT',{...s,download_codes:inputs.map(c=>({label:c.label.value,code:c.code.value,enabled:c.enabled.checked})),app_version:version.value,download_url:link.value});await loadBot();message('Download settings saved.');},'primary'));
}
async function botSettings(box){const d=await api('/admin/bot/settings'),s=d.settings,card=el('div',undefined,'card');box.append(card);
 card.append(el('p','Bot credential: '+(d.ready.token?'Saved':'Not saved')+' · Connection secret: '+(d.ready.webhook_secret?'Saved':'Not saved')));
 const community=el('div',undefined,'callout');community.append(el('h3','App Settings · Telegram room link'),el('p','Existing members can reopen the room. Other Telegram accounts must request approval. This link does not restore an app account.'));
 const communityLink=await api('/admin/bot/community-link'),linkStatus=el('p',communityLink.url||'A shared request-to-join link has not been configured.','code');community.append(linkStatus);
 if(admin.is_owner)community.append(button('Configure request-to-join link',async()=>{const result=await api('/admin/bot/community-link','POST',{});linkStatus.textContent=result.url;message('The app Settings room link is ready. New members still require approval.');}));
 card.append(community);
 const username=field(card,'Bot username','bot_username',s.bot_username),group=field(card,'Telegram group numeric ID','group_id',s.group_id);
 if(admin.is_owner){
  const finder=el('div'),status=el('p','Click Find my Telegram group after adding Mr. Charm as an administrator.','help');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const choices=el('div',undefined,'form-actions');
  finder.append(button('Find my Telegram group',async()=>{
   status.textContent='Searching Telegram for your group…';status.classList.remove('error');choices.replaceChildren();
   try{
    const r=await api('/admin/bot/discover-groups');
    if(!r.groups.length){status.textContent=r.message||'No group found yet. In Telegram, make @Mr_Charm_v2_Ai_BOT a group administrator, then send Mr Charm Help in that group and click Find my Telegram group again.';return;}
    status.textContent='Found '+r.groups.length+' group'+(r.groups.length===1?'':'s')+'. Click your Charming MediaLab group below:';
    for(const g of r.groups)choices.append(button(g.title+' ('+g.id+')',()=>{group.value=g.id;status.textContent='Selected '+g.title+'. The numeric ID is filled in. Click Save settings below.';choices.replaceChildren();}));
   }catch(e){status.textContent=e.message;status.classList.add('error');}
  }),status,choices);card.append(finder);
 }

 const switches={};for(const [key,label] of Object.entries({enabled:'Bot enabled',auto_tokens:'Assign one invitation after approval',accounts_enabled:'Account help and token creation enabled',downloads_enabled:'Downloads enabled'}))switches[key]=check(card,label,key,s[key]);
 const unlimited=check(card,'Unlimited access for new bot invitations','unlimited',s.token_days===null);
 const days=field(card,'New account duration (days)','token_days',s.token_days??90,'number',{min:1,max:3650}),connections=field(card,'Simultaneous connections','connections',s.connections,'number',{min:1,max:20}),inviteDays=field(card,'Unused invitation validity (days)','invite_days',s.invite_days,'number',{min:1,max:365});
 card.append(el('p','These access defaults apply to newly issued bot invitations. Existing account time and limits are managed under Users. Turning off token creation still allows lookup of an existing token while account help is enabled.','help'));
 card.append(button('Save settings',async()=>{await api('/admin/bot/settings','PUT',{...s,bot_username:username.value,group_id:group.value,...Object.fromEntries(Object.entries(switches).map(([k,v])=>[k,v.checked])),token_days:unlimited.checked?null:Number(days.value),connections:Number(connections.value),invite_days:Number(inviteDays.value)});await loadBot();message('Settings saved.');},'primary'),button('Check connection',async()=>{const r=await api('/admin/bot/connection');message('@'+r.username+' · '+(r.url?'Connected':'Not connected')+' · Pending: '+r.pending+(r.last_error?' · '+r.last_error:''));}));
 if(admin.is_owner)card.append(button('Connect Telegram',async()=>{await api('/admin/bot/connect','POST',{});message('Telegram connected.');}));
}
async function botMembers(box){const search=field(box,'Search Telegram name, ID, app username or token','botSearch','');const results=el('div');box.append(results);let page=1;
 const refresh=async()=>{const d=await api('/admin/bot/members?'+new URLSearchParams({search:search.value,page}));results.replaceChildren();for(const m of d.members){const card=el('div',undefined,'card');card.append(el('h2',m.name+(m.username?' (@'+m.username+')':'')),el('p','Telegram ID: '+m.telegram_id+' · '+m.status+(m.blocked?' · Bot access blocked':'')),el('p','Directory match: '+(m.directory_accounts||'None saved')),el('p','Account: '+(m.account_username||'Not registered / not linked')+' · Token: '+(m.invite_code||'Not assigned')),el('p','Requested: '+date(m.requested_at)+' · Joined: '+date(m.joined_at)),button('Manage Telegram link',()=>botManageMember(m)));results.append(card);}if(!d.members.length)results.append(el('p','No matching Telegram members.'));
 const pager=el('div',undefined,'form-actions');if(page>1)pager.append(button('Previous',()=>{page--;return refresh();}));if(d.members.length===50)pager.append(button('Next',()=>{page++;return refresh();}));results.append(pager);};
 box.insertBefore(button('Search',()=>{page=1;return refresh();}),results);await refresh();}
function botManageMember(m){const body=openDialog('Manage '+m.name,'Link only a verified Telegram identity to the correct invitation. Unlinking never creates a replacement token.');body.append(el('p','Telegram ID: '+m.telegram_id));
 const change=async(action,extra={})=>{await api('/admin/bot/members/'+m.telegram_id,'PATCH',{action,...extra});$('dialog').close();await loadBot();};
 if(m.invite_id||m.account_id)body.append(button('Unlink Telegram',()=>change('unlink')));else{const code=field(body,'Existing viewer invitation code','invite','');body.append(button('Link invitation / account',()=>change('link',{invite_code:code.value}),'primary'));}
 body.append(button(m.blocked?'Unblock bot access':'Block bot access',()=>change(m.blocked?'unblock':'block')));
 if(m.account_id)body.append(button('Manage app account',async()=>{const r=await api('/admin/users/'+m.account_id);$('dialog').close();editUser(r.user);}));
 if(admin.is_owner||permitted('can_suspend'))for(const [action,label] of [['ban_both','Ban app account and Telegram'],['unban_both','Unban app account and Telegram']])body.append(button(label,()=>{if(confirm(label+' for '+m.name+'? Unbanning allows them to request to join again; it does not restore deleted accounts or expired time.'))return change(action);},'danger'));
 body.append(button('View timeline',async()=>{const d=await api('/admin/bot/members/'+m.telegram_id+'/timeline');const t=openDialog('Member timeline','Recent bot activity for '+m.name);botEventList(t,d.events);}));}
function botEventList(box,events){for(const e of events)box.append(el('p',date(e.created_at)+' · '+e.action.replaceAll('_',' ')+(e.detail?' · '+e.detail:'')+(e.telegram_id?' · '+e.telegram_id:'')));if(!events.length)box.append(el('p','No recorded activity.'));}
async function botSupport(box){const d=await api('/admin/bot/support');for(const t of d.tickets){const card=el('div',undefined,'card');card.append(el('h2','#'+t.id+' · '+(t.name||t.telegram_id)),el('p',date(t.created_at)));let summary;try{summary=JSON.parse(t.summary);}catch{summary={details:t.summary};}for(const [k,v] of Object.entries(summary))card.append(el('p',k+': '+v));const status=select(card,'Ticket status','status', [['open','Open'],['in_progress','In progress'],['closed','Closed']],t.status);card.append(button('Save ticket status',async()=>{await api('/admin/bot/support/'+t.id,'PATCH',{status:status.value});message('Ticket saved.');}));box.append(card);}if(!d.tickets.length)box.append(el('p','No support tickets yet.'));}
async function botSupportAdmins(box){
 box.append(button('Find human Telegram admins',async()=>{await api('/admin/bot/support-admins/sync','POST',{});await loadBot();},'primary'),el('p','Choose which people appear in Contact an Admin. Every enabled current human admin gets a button. Without a public username, their button shows contact instructions. Bots are excluded.','help'));
 const d=await api('/admin/bot/support-admins');
 box.append(el('p',d.admins.filter(a=>a.enabled).length+' support admins enabled. Telegram group membership is checked when members open the list.'));
 for(const a of d.admins){
  const card=el('div',undefined,'card');card.append(el('strong',a.name),el('p','Telegram ID: '+a.telegram_id),el('p','Last username from Telegram: '+(a.username?'@'+a.username:'Not set')));
  if(a.app_username)card.append(el('p','App administrator: '+a.app_username+(a.account_contact_username?' · @'+a.account_contact_username:'')));
  const username=field(card,'Contact username (optional; @name)','contact_username',a.contact_username||'','text',{maxLength:33,autocomplete:'off'});
  card.append(el('p','Current Telegram usernames take priority. This saved username is a fallback when Telegram supplies none. It must be their real public @username.','help'));
  const on=check(card,'Shown as support admin','enabled',!!a.enabled);
  card.append(button('Save',async()=>{await api('/admin/bot/support-admins/'+a.telegram_id,'PATCH',{enabled:on.checked,contact_username:username.value});await loadBot();message('Support admin saved.');}));box.append(card);
 }
}

async function botWebsite(box){
 const d=await api('/admin/bot/website'),s=d.website;
 box.append(el('h2','Website & scheduled announcements'),el('p','The Website button appears in Mr Charm. Save changes before sending. Scheduled posts go to the configured Telegram group; private bot replies stay private.','help'));
 const card=el('div',undefined,'card');box.append(card);
 const url=field(card,'Official website URL','websiteUrl',s.url,'url');
 const text=botText(card,'Announcement message',s.message);text.rows=4;text.maxLength=3500;messageCounter(card,text,3500);
 const enabled=check(card,'Enable scheduled website announcements','websiteEnabled',s.enabled);
 const timezone=field(card,'Timezone (for example America/New_York)','websiteTimezone',s.timezone);
 const time=field(card,'Posting time in that timezone','websiteTime',s.time,'time');
 const repeatLabel=el('label','Repeat'),repeat=el('select');for(const [v,t] of [['weekly','Weekly · recommended'],['daily','Daily']]){const o=el('option',t);o.value=v;repeat.append(o);}repeat.value=s.repeat;repeatLabel.append(repeat);card.append(repeatLabel);
 const dayLabel=el('label','Day of week'),day=el('select');['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].forEach((name,i)=>{const o=el('option',name);o.value=String(i);day.append(o)});day.value=String(s.weekday);dayLabel.append(day);card.append(dayLabel);
 repeat.onchange=()=>{day.disabled=repeat.value==='daily'};repeat.onchange();
 const preview=el('pre');preview.className='website-preview';card.append(el('h3','Message preview'),preview);
 const update=()=>{preview.textContent=text.value+'\n\n🌐 '+url.value};text.oninput=update;url.oninput=update;update();
 card.append(button('Save website settings',async()=>{await api('/admin/bot/website','PUT',{revision:s.revision,url:url.value,message:text.value,enabled:enabled.checked,timezone:timezone.value,time:time.value,repeat:repeat.value,weekday:Number(day.value)});await loadBot();message('Website settings saved.');},'primary'));
 box.append(el('p','Next scheduled post: '+(s.enabled&&s.next_at?new Date(s.next_at*1000).toLocaleString('en-US',{timeZone:s.timezone})+' ('+s.timezone+')':'Schedule disabled')));
 box.append(button('Preview & send saved announcement',()=>{const body=openDialog('Send website announcement','This posts publicly in the configured Telegram group. The preview below uses the last saved settings.');body.append(el('p',s.message),el('p',s.url));const confirmSend=check(body,'I want to post this message to the group now','websiteSendConfirmed',false);const requestId=crypto.randomUUID();const send=button('Send now',async()=>{if(!confirmSend.checked){message('Confirm the group post first.');return;}send.disabled=true;try{await api('/admin/bot/website/send','POST',{confirm:true,revision:s.revision,request_id:requestId});$('dialog').close();await loadBot();message('Website announcement queued. Check delivery history for the result.');}catch(e){send.disabled=false;throw e;}},'primary');body.append(send);}));
 box.append(el('h3','Recent website deliveries'));for(const job of d.deliveries){const item=el('div',undefined,'card');item.append(el('strong',job.status),el('p',date(job.due_at)));if(job.error)item.append(el('p',job.error));if(job.status==='pending')item.append(button('Cancel queued post',async()=>{await api('/admin/bot/jobs/'+job.id,'DELETE');await loadBot();}));box.append(item);}if(!d.deliveries.length)box.append(el('p','No website announcements have been sent.'));
}

async function botRelease(box){
 const {release:r}=await api('/admin/bot/release');
 box.append(el('h2','Website app release'),el('p','Publish the website download destination and release details together. This does not send a Telegram announcement or an in-app update alert.','help'));
 const card=el('div',undefined,'card');box.append(card);
 const url=field(card,'HTTPS download URL','releaseUrl',r.download_url,'url');
 const code=field(card,'Downloader code (optional)','releaseDownloader',r.downloader_code||'');
 code.inputMode='numeric';code.maxLength=12;
 card.append(el('p','Change either field independently. Leave the code blank to hide the TV Downloader option.','help'));
 const version=field(card,'Version','releaseVersion',r.version);
 const build=field(card,'Build number','releaseBuild',r.build,'number');
 const dateInput=field(card,'Release date','releaseDate',r.release_date,'date');
 const size=field(card,'APK size in bytes','releaseSize',r.size_bytes,'number');
 const title=field(card,'Update title','releaseTitle',r.title);
 const notes=botText(card,'Release notes',r.notes);notes.maxLength=6000;
 card.append(button('Preview release',()=>{
  const data={revision:r.revision,download_url:url.value.trim(),downloader_code:code.value.trim(),version:version.value.trim(),build:Number(build.value),release_date:dateInput.value,size_bytes:Number(size.value),title:title.value.trim(),notes:notes.value.trim()};
  if(data.downloader_code&&!/^\d{1,12}$/.test(data.downloader_code)){message('Enter digits only for the Downloader code, or leave it blank.');return;}
  let link;try{link=new URL(data.download_url);}catch{message('Enter a valid HTTPS URL.');return;}
  if(link.protocol!=='https:'||link.username||link.password||!data.version||!data.title||!data.notes||!Number.isSafeInteger(data.build)||data.build<1||!Number.isSafeInteger(data.size_bytes)||data.size_bytes<1||!data.release_date){message('Complete all fields with a valid version, date, build, size and HTTPS link.');return;}
  const content=openDialog('Preview website release','Review the exact details before publishing.');
  content.append(el('h3',data.title),el('p',data.version+' · Build '+data.build),el('p',data.release_date+' · '+(data.size_bytes/1000000).toFixed(1)+' MB'),el('p',data.download_url),el('p','Downloader code: '+(data.downloader_code||'Hidden')),el('pre',data.notes));
  const publish=button('Publish website update',async()=>{publish.disabled=true;try{await api('/admin/bot/release','PUT',data);$('dialog').close();await loadBot();message('Website release published. The website refreshes the published details when opened.');}catch(error){publish.disabled=false;throw error;}},'primary');content.append(publish);
 },'primary'));
}
async function botUsage(box,period='30'){
 const {usage:u}=await api('/admin/bot/usage?period='+period);
 box.replaceChildren(el('h2','App usage'));
 const periods=el('div',undefined,'actions');for(const [value,label] of [['1','Today (UTC)'],['7','7 days'],['30','30 days'],['all','All time']])periods.append(button(label,()=>botUsage(box,value),period===value?'primary':''));box.append(periods);
 box.append(el('p','Measured activity from supported builds only. Heartbeats expire after two minutes. Watch time excludes paused playback and idle menus. Least-used rankings exclude accounts with no measured playback. App visits are returns after a two-minute gap, not password logins.','help'));
 box.append(el('p',`Online: ${u.online_users} · IPTV: ${u.iptv_users} · VOD: ${u.vod_users}`),el('p',`Active accounts: ${u.accounts.active_accounts} · Linked: ${u.accounts.linked_accounts} · Unlinked: ${u.accounts.unlinked_accounts}`),el('p','Tracking started: '+date(u.tracking_started_at)));
 box.append(el('h3','Online now'));if(!u.online.length)box.append(el('p','No recent activity reported.'));
 for(const row of u.online)box.append(el('p',row.username+' · '+row.mode.toUpperCase()+' · '+(row.playing?'Playing':'Browsing')+' · Build '+row.build));
 for(const [key,label] of [['most','Top 10 watch time'],['least','Lowest 10 watch time'],['visits','Most app visits'],['signins','Most app sign-ins']]){
  box.append(el('h3',label));if(!u[key].length)box.append(el('p','No measured playback yet.'));
  u[key].forEach((x,i)=>box.append(el('p',`${i+1}. ${x.username} · ${(x.watch_seconds/3600).toFixed(1)} h watched · IPTV ${(x.iptv_seconds/3600).toFixed(1)} h · VOD ${(x.vod_seconds/3600).toFixed(1)} h · ${x.visits} visits · ${x.signins} sign-ins`)));
 }
}

function messageCounter(parent,input,limit){input.maxLength=limit;const counter=el('p',undefined,'help');const update=()=>{counter.textContent=richPlain(input.value).length.toLocaleString()+' / '+limit.toLocaleString()+' characters';};input.addEventListener('input',update);parent.append(counter);update();}

async function botAISettings(box){
 const d=await api('/admin/bot/ai'),s=d.settings;
 box.append(el('h2','Mr. Charm AI conversations'),el('p',d.ready?'AI engine connected':'Workers AI binding is not connected'),el('p','Today: '+d.used+' of '+s.daily_limit+' AI replies reserved. Regular commands continue when AI reaches its cap.','help'));
 const enabled=check(box,'Enable AI conversations','ai_enabled',s.enabled);
 const web=check(box,'Enable paid web search','web_enabled',s.web_enabled);
 box.append(el('p','Web search is separately billed and requires owner-approved deployment configuration. Leave it off for the free-first setup. AI allowance is shared with your other Cloudflare usage; these reply limits are not a billing guarantee.','help'));
 const profanity=select(box,'Language','profanity',[['off','Sarcastic, no profanity'],['mild','Sarcastic, mild profanity'],['strong','Very sarcastic, occasional strong profanity']],s.profanity);
 const daily=field(box,'AI replies per day across the bot (maximum 20)','daily_limit',s.daily_limit,'number',{min:1,max:20,required:true});
 const perUser=field(box,'AI replies per person per day (maximum 8)','user_limit',s.user_limit,'number',{min:1,max:8,required:true});
 const retention=field(box,'Remember conversations for hours (maximum 24)','memory_hours',s.memory_hours,'number',{min:1,max:24,required:true});
 box.append(el('p','Private chat works naturally. In the group, address Mr Charm or reply to his messages. Each person’s group and private memory are separate. Say “forget my memory” to clear the current conversation. Credentials and account records are excluded from AI input.','help'));
 box.append(button('Save AI settings',async()=>{if(![daily,perUser,retention].every(x=>x.reportValidity()))return;await api('/admin/bot/ai','PUT',{revision:s.revision,enabled:enabled.checked,web_enabled:web.checked,profanity:profanity.value,daily_limit:Number(daily.value),user_limit:Number(perUser.value),memory_hours:Number(retention.value)});await loadBot();message('AI settings saved.');},'primary'));
}
let charmSupportPage=1;
async function charmSupport(box){
 const d=await api('/admin/bot/support?page='+charmSupportPage),p=d.pagination;charmSupportPage=p.page;
 box.append(el('h2','Service tickets'),el('p',p.total+' tickets · Page '+p.page+' of '+p.pages+' · 8 per page'));
 for(const t of d.tickets){
  const card=el('article',undefined,'card');card.append(el('h3','#'+t.id+' · '+(t.name||t.telegram_id)),el('p',date(t.created_at)));
  let summary;try{summary=JSON.parse(t.summary);}catch{summary={details:t.summary};}if(!summary||typeof summary!=='object')summary={details:String(summary)};
  for(const [k,v] of Object.entries(summary))card.append(el('p',k+': '+String(v)));
  const status=select(card,'Ticket status','status',[['open','Open'],['in_progress','In progress'],['closed','Resolved']],t.status);
  card.append(button('Save ticket status',async()=>{await api('/admin/bot/support/'+t.id,'PATCH',{status:status.value});await loadBot();message('Ticket saved.');}));
  if(t.status==='closed')card.append(button('Delete resolved ticket',()=>{
   const dialog=openDialog('Delete resolved ticket #'+t.id,'This permanently removes the ticket details. It cannot be undone.');
   dialog.append(button('Permanently delete this ticket',async()=>{await api('/admin/bot/support/'+t.id,'DELETE',{updated_at:t.updated_at,confirmation:'delete resolved ticket'});$('dialog').close();await loadBot();message('Resolved ticket deleted.');},'danger'));
  },'danger'));
  box.append(card);
 }
 if(!d.tickets.length)box.append(el('p','No support tickets yet.'));
 const pager=el('nav',undefined,'form-actions');pager.setAttribute('aria-label','Ticket pages');
 const previous=button('Previous page',()=>{charmSupportPage--;return loadBot();});previous.disabled=p.page<=1;
 const next=button('Next page',()=>{charmSupportPage++;return loadBot();});next.disabled=p.page>=p.pages;
 pager.append(previous,el('span','Page '+p.page+' of '+p.pages),next);box.append(pager);
}

async function botAISettings(box){
 const d=await api('/admin/bot/ai'),s=d.settings;
 box.append(el('h2','CharmingAI Hybrid V2'),el('p',(d.ready?'Ready':'Setup incomplete')+' · '+d.used+' / '+s.daily_limit+' AI requests used today.'));
 for(const p of d.providers||[])box.append(el('p',p.name+': '+(p.ready?'Ready':!p.configured?'Missing binding or API key':!p.free_tier_verified?'Free tier not verified':'External provider processing not enabled')));
 box.append(el('p','Search: '+(d.search_ready?'Ready':'Missing key or verified free tier')+'. Provider keys are managed in Cloudflare secrets. No credentials are shown here.','help'));
 const enabled=check(box,'Enable AI conversations','enabled',s.enabled),web=check(box,'Enable verified free-tier search','web_enabled',s.web_enabled);
 const profanity=select(box,'Personality','profanity',[['off','Playful, no profanity'],['mild','Sarcastic, mild profanity'],['strong','Sarcastic, strong profanity']],s.profanity);
 const daily=field(box,'AI requests per day (maximum 20)','daily_limit',s.daily_limit,'number',{min:1,max:20,required:true});
 const perUser=field(box,'AI requests per person per day (maximum 8)','user_limit',s.user_limit,'number',{min:1,max:8,required:true});
 const retention=field(box,'Opt-in memory retention in hours (maximum 24)','memory_hours',s.memory_hours,'number',{min:1,max:24,required:true});
 box.append(el('p','AI responds only to messages beginning with Mr. Charm. Existing buttons and account menus still work. Memory starts off: Mr. Charm Memory On enables it; Mr. Charm Memory Off erases it across all chats. Private and public histories stay separate. External providers process messages under their own terms.','help'));
 box.append(button('Save AI settings',async()=>{if(![daily,perUser,retention].every(x=>x.reportValidity()))return;await api('/admin/bot/ai','PUT',{revision:s.revision,enabled:enabled.checked,web_enabled:web.checked,profanity:profanity.value,daily_limit:Number(daily.value),user_limit:Number(perUser.value),memory_hours:Number(retention.value)});await loadBot();message('AI settings saved.');},'primary'));
 box.append(el('h3','AI writing assistant'));
 const kind=select(box,'Draft type','draft_kind',[['support','Support reply'],['announcement','Announcement'],['moderation','Moderation suggestion']],'support');
 const label=el('label','Facts and instructions (remove private information)'),input=el('textarea');input.maxLength=1000;input.rows=4;label.append(input);box.append(label);
 const output=el('textarea');output.readOnly=true;output.rows=8;output.setAttribute('aria-label','AI draft for review');
 box.append(button('Generate draft for review',async()=>{const r=await api('/admin/bot/ai/draft','POST',{kind:kind.value,text:input.value});output.value=r.draft;message(r.success?'Draft ready. Review before copying it into your existing workflow.':'AI is unavailable. '+r.draft);}),output,el('p','Generating a draft never sends a message, changes an account, or moderates a member. Review it and use the existing controls to take action.','help'));
 box.append(button('Show recent AI events',async()=>{const r=await api('/admin/bot/ai/logs');const pre=el('pre',r.events.map(e=>date(e.created_at)+' · '+e.kind+(e.provider?' · '+e.provider:'')).join('\n')||'No AI events yet.');box.append(pre);}));
}
