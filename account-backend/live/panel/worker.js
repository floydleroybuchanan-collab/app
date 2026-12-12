// Admin panel (charmiptv-admin): the live panel plus Plans & Lines and Payment proofs.
// API_ORIGIN (optional) points the panel at another account server, e.g. the test server.
import banner from "./assets/medialab-banner.png";
import wordmark from "./assets/medialab-wordmark.png";
import html from "./index.html";
import css from "./styles.css";
import script from "./panel.client.js";
import botScript from "./bot.client.js";
import appScript from "./app-settings.client.js";
import announcementScript from "./announcements.client.js";
import richCodec from "./rich-codec.client.js";
import richEditor from "./rich-editor.client.js";
import mobileCss from "./mobile.css";
import mobileJs from "./mobile.client.js";
import plansScript from "./plans.client.js";
import paymentsScript from "./payments.client.js";

const LIVE_API = "https://charmiptv-account-api.agentleakage.workers.dev";

export default {
  async fetch(request, env = {}) {
    const path = new URL(request.url).pathname;
    const api = /^https:\/\/[a-z0-9.-]+$/i.test(env.API_ORIGIN || "") ? env.API_ORIGIN : LIVE_API;
    if (path === "/announcements.js" && ["GET", "HEAD"].includes(request.method))
      return new Response(request.method === "HEAD" ? null : announcementScript, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    const asset = {
      "/rich-codec.js": [richCodec, "text/javascript"], "/rich-editor.js": [richEditor, "text/javascript"],
      "/medialab-banner.png": [banner, "image/png"], "/medialab-wordmark.png": [wordmark, "image/png"],
      "/": [api === LIVE_API ? html : html.replaceAll(LIVE_API, api), "text/html"], "/styles.css": [css, "text/css"],
      "/panel.js": [script, "text/javascript"], "/bot.js": [botScript, "text/javascript"], "/app-settings.js": [appScript, "text/javascript"],
      "/mobile.css": [mobileCss, "text/css"], "/mobile.js": [mobileJs, "text/javascript"],
      "/plans.js": [plansScript, "text/javascript"], "/payments.js": [paymentsScript, "text/javascript"],
    }[path];
    if (!asset || !["GET", "HEAD"].includes(request.method))
      return new Response("Not found", { status: 404 });
    return new Response(request.method === "HEAD" ? null : asset[0], { headers: {
      "Content-Type": asset[1] + (asset[1].startsWith("text/") ? "; charset=utf-8" : ""),
      "Cache-Control": "no-store",
      // blob: shows payment screenshots, which are fetched with the admin's sign-in.
      "Content-Security-Policy": `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ${api}; img-src 'self' blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    } });
  },
};
