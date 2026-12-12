let charmPopupFilter='all',charmPopupPage=1;
async function charmPopupConfirm(title,detail,path,body){
 const box=openDialog(title,detail);box.append(button('Go back',()=>$('dialog').close()),button('Confirm '+title.toLowerCase(),async()=>{await api(path,'POST',body);$('dialog').close();await loadAnnouncements();message(title+' completed.');},'primary'));
}
async function loadAnnouncements(){
 const ticket=generation,section=heading('App Update Popups','Create and manage every app notice here. Dates are shown in your local time.');if(window.charmPopupFromBot)section.append(button('← Back to Mr. Charm',()=>{window.charmPopupFromBot=false;botTab='Dashboard';return navigate('bot');}));
 const [result,state]=await Promise.all([api('/admin/announcements'),api('/admin/announcements/control')]);if(ticket!==generation)return;
 const c=state.control,t=Math.floor(Date.now()/1000);
 const status=a=>a.status==='canceled'?(a.force_stopped?'stopped':'canceled'):a.status==='draft'?'draft':a.expires_at<=t?'expired':a.starts_at>t?'scheduled':'active';
 const controls=el('article',undefined,'announcement-card');
 controls.append(el('h2',c.paused?'All popup delivery is STOPPED':'Popup delivery is enabled'),el('p',c.paused?'Existing popups will not be offered. Allow new popups before publishing again; this never restarts canceled notices.':'Force stop all blocks delivery and cancels all running and scheduled notices. Drafts are kept.'));
 controls.append(button('Force stop ALL popups',()=>charmPopupConfirm('Stop all popups','Stop delivery, cancel running and scheduled notices, and clear any legacy update. Apps receive this on their next successful server check. An already-open or offline app cannot be remotely closed.','/admin/announcements/control',{action:'stop_all',confirmation:'stop_all',revision:c.revision}),'danger'));
 if(c.paused)controls.append(button('Allow new popups',()=>charmPopupConfirm('Allow new popups','Enable publishing new notices. Canceled and stopped notices stay stopped.','/admin/announcements/control',{action:'resume',confirmation:'resume',revision:c.revision})));
 controls.append(el('p',c.legacy_cleared?'Legacy undated notice: cleared. Its previous configuration is retained only for diagnosis.':'Legacy undated notices are disabled. Use a dated popup here.','help'));
 section.append(controls,button('Create update popup',()=>editAnnouncement(),'primary'),button('Refresh list',()=>loadAnnouncements()));
 const counts={};for(const a of result.announcements)counts[status(a)]=(counts[status(a)]||0)+1;
 section.append(el('p',`${counts.active||0} active · ${counts.scheduled||0} scheduled · ${counts.draft||0} drafts · ${counts.expired||0} expired · ${(counts.canceled||0)+(counts.stopped||0)} canceled/stopped`,'help'));
 const filter=select(section,'Show notices','popup_filter',[['all','All notices'],['active','Active'],['scheduled','Scheduled'],['draft','Drafts'],['expired','Expired'],['canceled','Canceled'],['stopped','Force stopped']],charmPopupFilter);
 filter.addEventListener('change',()=>{charmPopupFilter=filter.value;charmPopupPage=1;loadAnnouncements();});
 const list=result.announcements.filter(a=>charmPopupFilter==='all'||status(a)===charmPopupFilter),pages=Math.max(1,Math.ceil(list.length/8));charmPopupPage=Math.min(charmPopupPage,pages);
 if(!list.length)section.append(el('p','No notices in this view.','muted'));
 for(const item of list.slice((charmPopupPage-1)*8,charmPopupPage*8)){
  const s=status(item),card=el('article',undefined,'announcement-card'),report=item.report||{};
  card.append(el('h2',item.title),badge(s),el('p',item.message),el('p',`Android version code ${item.version_code} · ${item.audience} · ${date(item.starts_at)} → ${date(item.expires_at)}`,'muted'));
  card.append(el('p',s==='active'?`Stops in ${Math.ceil((item.expires_at-t)/3600)} hour(s).`:`${s==='scheduled'?'Starts':s==='expired'?'Expired':'Last changed'}: ${date(s==='scheduled'?item.starts_at:s==='expired'?item.expires_at:item.updated_at)}`,'help'));
  card.append(el('p',`${report.checked||0} sessions checked · ${report.displayed||0} displays · ${report.dismissed||0} dismissals · ${report.opened||0} link opens`,'muted'));
  card.append(el('p',`Last app check: ${report.last_check?date(report.last_check):'None recorded'} · Last recorded display: ${report.last_display?date(report.last_display):'None recorded'}`,'muted'));
  const actions=el('div',undefined,'actions');
  actions.append(button(item.status==='canceled'?'Edit as draft':'Edit popup',()=>editAnnouncement(item)),button('Preview',()=>charmPopupPreview(item)));
  if(item.status==='draft')actions.append(button('Preview & publish',()=>previewAnnouncement(item)));
  if(['active','scheduled'].includes(s))actions.append(button('Push now',()=>charmPopupConfirm('Push popup now','Offer this popup again on the next app check. Its end date stays fixed.','/admin/announcements/'+item.id+'/push',{revision:item.revision}),'primary'));
  actions.append(button('Force stop',()=>charmPopupConfirm('Force stop popup','Stop offering this notice on the next app check. Keep its history in this list.','/admin/announcements/'+item.id+'/stop',{revision:item.revision,confirmation:'stop'})));
  if(item.status!=='canceled')actions.append(button('Cancel',()=>{const box=openDialog('Cancel popup','Cancel this draft or scheduled/live notice and keep its history.');box.append(button('Confirm cancellation',async()=>{await api('/admin/announcements/'+item.id,'DELETE',{revision:item.revision});$('dialog').close();await loadAnnouncements();}));}));
  actions.append(button('Duplicate',()=>editAnnouncement({...item,id:null,status:'draft',force_stopped:false,starts_at:t,expires_at:t+7*86400})));
  if(!['active','scheduled'].includes(s))actions.append(button('Delete permanently',()=>charmPopupConfirm('Delete popup permanently','This permanently removes the notice and its delivery reports. This cannot be undone.','/admin/announcements/'+item.id+'/delete',{revision:item.revision,confirmation:'delete'}),'danger'));
  else actions.append(el('small','Stop or cancel before deleting.'));
  card.append(actions);section.append(card);
 }
 const nav=el('div',undefined,'actions'),previous=button('Previous',()=>{charmPopupPage--;loadAnnouncements();}),next=button('Next',()=>{charmPopupPage++;loadAnnouncements();});previous.disabled=charmPopupPage<=1;next.disabled=charmPopupPage>=pages;nav.append(previous,el('span',`Page ${charmPopupPage} of ${pages} · ${list.length} notices`),next);section.append(nav);
 section.append(el('p','Stopping prevents further delivery. Apps must reconnect to receive changes; an already-open native dialog may need closing or an app restart. Android version code is not the release/build label.','help'));
}
function charmPopupPreview(item){const box=openDialog('Popup preview',item.status==='canceled'?'This notice is stopped.':'Preview only; this does not publish.');box.append(el('h2',item.title),el('p',item.message),el('p',`${date(item.starts_at)} → ${date(item.expires_at)}`),el('p',item.url||'No external link'));}

async function editAnnouncement(item={}){
 const container=openDialog(item.status==='canceled'?'Edit stopped popup as a draft':item.status==='published'?'Edit active update popup':item.id?'Edit announcement draft':'Create update popup',item.status==='published'?'Review the audience and end date. Saving makes these changes available when eligible apps next check.':'Save and preview first. Saving a draft does not notify users.');
 const t=Math.floor(Date.now()/1000),localDate=n=>{const d=new Date(n*1000);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
 const selected=new Map((item.user_ids||[]).map(id=>[id,id]));
 const f=form(container,async()=>{
  const body={title:title.value,message:messageInput.value,kind:kind.value,version_code:Number(version.value),url:url.value,audience:audience.value,user_ids:[...selected.keys()],starts_at:Math.floor(new Date(start.value).getTime()/1000),expires_at:Math.floor(new Date(end.value).getTime()/1000),reminder_hours:Number(reminder.value),sound:sound.checked,...(item.id?{revision:item.revision}:{})};
  const result=await api('/admin/announcements'+(item.id?'/'+item.id+(item.status==='published'||item.status==='canceled'?'/edit':''):''),item.id?'PUT':'POST',body);
  $('dialog').close();if(result.announcement.status==='published'){await loadAnnouncements();message('Popup updated. The new revision is available at the next app check.');}else previewAnnouncement(result.announcement);
 });
 const kind=select(f,'Type','kind',[['update','App update'],['general','General announcement']],item.kind||'update');
 const title=field(f,'Title','title',item.title||'A Charming MediaLab update is available','text',{required:true,maxLength:100});
 const label=el('label','Message'),messageInput=el('textarea');messageInput.value=item.message||'';messageInput.required=true;messageInput.maxLength=3500;messageInput.rows=5;label.append(messageInput);f.append(label);messageCounter(f,messageInput,3500);
 const version=field(f,'APK Android version code (not the GitHub build number)','version',item.version_code||0,'number',{min:0,max:2100000000});
 const url=field(f,'Telegram release message or HTTPS download destination','url',item.url||'','url',{maxLength:2048});
 const audience=select(f,'Who should receive it?','audience',[['outdated','Everyone running an older version'],['all','Everyone — general announcements'],['selected','Selected accounts']],item.audience||'outdated');
 const recipientBox=el('div'),chosen=el('div',undefined,'actions'),matches=el('div',undefined,'actions');f.append(recipientBox);
 const search=field(recipientBox,'Find an account by username','recipient_search','');recipientBox.append(matches,chosen);
 const paintSelected=()=>{chosen.replaceChildren();for(const [id,name] of selected)chosen.append(button(name+' · Remove',()=>{selected.delete(id);paintSelected();}));};paintSelected();
 let searchVersion=0,searchTimer;
 search.addEventListener('input',()=>{const version=++searchVersion;clearTimeout(searchTimer);searchTimer=setTimeout(async()=>{try{const result=await api('/admin/announcements/recipients?search='+encodeURIComponent(search.value));if(version!==searchVersion||!search.isConnected)return;matches.replaceChildren();for(const user of result.users)matches.append(button(user.username+' · '+user.status,()=>{selected.set(user.id,user.username);paintSelected();}));}catch(error){if(search.isConnected)matches.replaceChildren(el('p',error.message,'error'));}},250);});
 const showRecipients=()=>{recipientBox.hidden=audience.value!=='selected';};audience.addEventListener('change',showRecipients);showRecipients();
 f.append(el('p','General announcements can reach everyone; app updates automatically stop appearing after that version is installed.','help'));
 const start=field(f,'Start (your local time)','starts_at',localDate(item.starts_at||t),'datetime-local',{required:true});
 const end=field(f,'End (your local time)','expires_at',localDate(item.expires_at||t+7*86400),'datetime-local',{required:true});
 const durations=el('div',undefined,'actions');for(const days of [1,3,7,14])durations.append(button(days+' day'+(days===1?'':'s'),()=>{end.value=localDate(Math.floor(new Date(start.value).getTime()/1000)+days*86400);}));f.append(el('p','Set duration from the start date:','help'),durations,el('p','The end date is fixed. Push does not extend it. Use the APK Android version code, not a build label such as Build 215.','help'));
 const reminder=select(f,'Remind after dismissal','reminder',[[1,'1 hour'],[6,'6 hours'],[12,'12 hours'],[24,'Tomorrow · recommended'],[48,'2 days'],[168,'7 days']],item.reminder_hours||24);
 const sound=check(f,'Play one soft chime on first display (respects the user’s sound preference)', 'sound',item.sound!==false);
 submit(f,item.status==='published'?'Save changes to active popup':'Save draft & preview');
}
function previewAnnouncement(item){
 const container=openDialog('Preview announcement','Review the audience, dates and destination before publishing.');
 const preview=el('article',undefined,'announcement-preview');preview.append(el('small','CHARMING MEDIALAB'),el('h2',item.title),el('p',item.message));
 if(item.url)preview.append(el('p','Get update in Telegram · Installation help · Remind me tomorrow','announcement-preview-actions'));
 container.append(preview,el('p',`${item.audience} · Android version ${item.version_code} · ${date(item.starts_at)} to ${date(item.expires_at)} · reminder ${item.reminder_hours} hours · chime ${item.sound?'on':'off'}`),el('p',item.url||'No external link','muted'));
 const actions=el('div',undefined,'actions');actions.append(button('Edit draft',()=>{$('dialog').close();return editAnnouncement(item);}));
 actions.append(button(item.starts_at>Date.now()/1000?'Schedule announcement':'Publish announcement',async()=>{await api('/admin/announcements/'+item.id+'/publish','POST',{revision:item.revision});await saved('Announcement published. Connected apps will receive it on their next check.');},'primary'));
 container.append(actions);
}
