async function loadAppSettings() {
 const ticket=generation,section=heading('App controls','Owner controls for RC.7 and newer. These settings do not change account session limits.');
 const data=await api('/admin/app-settings');if(ticket!==generation)return;
 const settings=data.settings;
 const f=form(section,async()=>{
  await api('/admin/app-settings','PUT',{revision:settings.revision,multiview_max:Number(cap.value),provider_limits:Object.fromEntries(Object.entries(limits).map(([id,input])=>[id,Number(input.value)])),update:{version_code:Number(version.value),message:note.value,url:url.value,required:required.checked,mode:mode.value},support:{whatsapp_url:whatsapp.value,telegram_url:telegramLink.value}});
  await loadAppSettings();message('App controls saved. Connected RC.7 apps refresh settings with their account check (normally within five minutes).');
 });
 const cap=select(f,'Maximum multiview panes','multiview_max',[[0,'Disabled'],[1,'1'],[2,'2'],[3,'3'],[4,'4']],settings.multiview_max);
 f.append(el('p','One app session can play several channels. Every pane uses a provider connection. Limits below apply within one device; your provider enforces the total across devices. Separate playlists using the same provider account must share its overall allowance.','help'));
 const limits={};
 for(const [id,label] of [['primary','Charming MediaLab'],['secondary','Charming MediaLab 2'],['tertiary','Charming MediaLab 3'],['quaternary','Charming MediaLab 4']]) limits[id]=select(f,label+' provider pane limit',id,[[0,'Unknown / no extra app cap'],[1,'1'],[2,'2'],[3,'3'],[4,'4']],settings.provider_limits[id]);
 f.append(el('h2','Required update'),el('p','Tick Required to make everyone update. Apps older than this Android version code show no channels and keep showing this message until they update. The normal update notice stays in App Update Popups.','help'));
 const version=field(f,'Required Android version code','version',settings.update.required?settings.update.version_code:0,'number',{min:0,max:2100000000});
 const note=field(f,'Message','required_update_message',settings.update.required?settings.update.message:'','text',{maxLength:500});
 const url=field(f,'HTTPS download or release page','update_url',settings.update.required?settings.update.url:'','url',{maxLength:2048});
 const required=check(f,'Required: apps older than this version must update','required',settings.update.required===true);
 const mode=select(f,'How strict','update_mode',[['soft','Soft: old apps keep running with no channels and keep showing this notice (Video OnDemand still works there)'],['strict','Strict: old apps sign customers out at their next account check (within about 5 minutes, even mid-show) and cannot sign in until they update; the sign-in screen shows this message']],settings.update.mode||'soft');
 f.append(el('h2','Customer support links'),el('p','Shown in the app (Pay for a plan), on invoices and in renewal reminders. Leave empty to hide.','help'));
 const whatsapp=field(f,'WhatsApp link (https://wa.me/...)','whatsapp_url',settings.support?.whatsapp_url||'','url',{maxLength:300});
 const telegramLink=field(f,'Telegram link (https://t.me/...)','telegram_url',settings.support?.telegram_url||'','url',{maxLength:300});
 f.append(el('h2','App update popups'),el('p','Create, edit, start and push update notices in their dedicated tab. Each notice has a fixed expiration.','help'),button('Open App Update Popups',()=>navigate('announcements')));
 submit(f,'Save app controls');
 section.append(el('h2','Account service errors'),el('p','Caught internal errors for the last seven days. Counts contain no user identities or request addresses. Database failures may prevent counts from being stored; consult Cloudflare Worker metrics and logs as well.','help'));
 if(!data.errors.length)section.append(el('p','No recorded internal errors in the last seven days.'));
 for(const row of data.errors)section.append(el('p',new Date(row.day*86400000).toISOString().slice(0,10)+': '+row.count+' · last '+date(row.last_at)));
 section.append(button('Refresh',()=>loadAppSettings()));
}
