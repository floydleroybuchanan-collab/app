/** Charming Media's WhatsApp Business chat link; the owner can replace it in App controls. */
export const DEFAULT_WHATSAPP_URL = "https://wa.me/message/STCRVBTJ5BA6E1";

export type AppPolicy = { multiview_max: number; provider_limits: Record<string,number>; update: { version_code:number; message:string; url:string; required:boolean }; support: { whatsapp_url:string; telegram_url:string } };
const DEFAULT: AppPolicy = {multiview_max:4,provider_limits:{},update:{version_code:0,message:"",url:"",required:false},support:{whatsapp_url:"",telegram_url:""}};
/** A support link the owner set: HTTPS on WhatsApp's or Telegram's own address only. */
export function supportLink(value: unknown, hosts: string[]): string {
  if (typeof value !== "string" || value.length > 300) return "";
  try { const url=new URL(value.trim()); return url.protocol==="https:"&&!url.username&&!url.password&&hosts.includes(url.hostname)?url.toString():""; } catch { return ""; }
}
let current=DEFAULT;
const listeners=new Set<()=>void>();
export const getAppPolicy=()=>current;
export function subscribeAppPolicy(listener:()=>void) { listeners.add(listener); return ()=>{listeners.delete(listener);}; }
export function configureAppPolicy(raw?: Partial<AppPolicy> | null) {
  const cap=raw?.multiview_max;
  const limits: Record<string,number>={};
  for(const id of ["primary","secondary","tertiary","quaternary"]) {
    const n=raw?.provider_limits?.[id];
    if(typeof n==="number"&&Number.isInteger(n)&&n>0&&n<=4) limits[`charm-${id}`]=n;
  }
  const update=raw?.update;
  let validUrl=false;
  try { const url=new URL(update?.url||""); validUrl=url.protocol==="https:"&&!url.username&&!url.password&&!url.hash; } catch {}
  // A policy document that simply does not mention multiview keeps the default
  // allowance. Only an explicitly supplied, invalid value disables it; treating
  // an absent key as 0 silently switched multiview off for everyone.
  const multiviewMax=raw==null||cap==null?DEFAULT.multiview_max
    :typeof cap==="number"&&Number.isInteger(cap)?Math.max(0,Math.min(4,cap)):0;
  current={multiview_max:multiviewMax,provider_limits:limits,
    update:validUrl&&update&&Number.isInteger(update.version_code)&&typeof update.message==="string"?{version_code:update.version_code,message:update.message.slice(0,500),url:update.url,required:update.required===true}:DEFAULT.update,
    support:{whatsapp_url:supportLink(raw?.support?.whatsapp_url,["wa.me","api.whatsapp.com","whatsapp.com","www.whatsapp.com"]),telegram_url:supportLink(raw?.support?.telegram_url,["t.me","telegram.me"])}};
  listeners.forEach(fn=>fn());
}

/** Screens where something is playing full screen: a required update waits until playback ends. */
export const PLAYBACK_ROUTES = ["/player", "/multiview"];

/**
 * Whether the required-update card should be on screen now: never while a channel,
 * multiview or a VOD title is playing; everywhere else, every time (it cannot be
 * put off, so it comes back as soon as playback ends).
 */
export function requiredUpdateShouldShow(path: string, vodPlaying: boolean): boolean {
  return !PLAYBACK_ROUTES.includes(path) && !vodPlaying;
}
