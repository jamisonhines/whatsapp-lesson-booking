// Lessons on a phone's home screen: a small page of the plugin's own, with its own manifest, so the
// icon is called Lessons and opens Lessons (bb's own manifest opens bb). Everything is behind bb's sign-in.
import { execFile } from "node:child_process";
import { z } from "zod";
import { PHONE_ICONS } from "./phone-icons";
import { bbEnv } from "./bb-env";

const BASE = "/api/v1/plugins/lessons/http";
const LESSONS_PAGE = "/plugins/lessons/lessons";
const DARK = "#2b2926";

/** Where a phone opens it: `url` is null when bb can't be reached from outside. */
export type PhoneLink = { url: string } | { url: null; why: "off" | "unknown" };
export const phoneContract = {
  phone_link: { input: z.null(), output: z.custom<PhoneLink>((v) => typeof v === "object" && v !== null) },
};

const statusShape = z.object({ enabled: z.boolean(), paired: z.boolean(), url: z.string().nullish() });

/** The link from what `bb connect status --json` printed. */
export function phoneLink(printed: string): PhoneLink {
  let json: unknown;
  try {
    json = JSON.parse(printed);
  } catch {
    return { url: null, why: "unknown" };
  }
  const s = statusShape.safeParse(json);
  if (!s.success) return { url: null, why: "unknown" };
  const { enabled, paired, url } = s.data;
  if (!enabled || !paired) return { url: null, why: "off" };
  if (!url || !URL.canParse(url) || new URL(url).protocol !== "https:") return { url: null, why: "unknown" };
  return { url: new URL(`${BASE}/phone`, url).href };
}

/** Asks bb for its address outside this Mac. Never throws, and nothing keeps the answer. */
export function readPhoneLink(): Promise<PhoneLink> {
  return new Promise((resolve) => {
    try {
      execFile(process.env.BB_CLI || "bb", ["connect", "status", "--json"], { timeout: 10_000, env: bbEnv() }, (error, stdout) => resolve(error ? { url: null, why: "unknown" } : phoneLink(String(stdout))));
    } catch {
      resolve({ url: null, why: "unknown" });
    }
  });
}

const icon = (name: string, size: number, purpose: "any" | "maskable") => ({ src: `${BASE}/${name}.png`, sizes: `${size}x${size}`, type: "image/png", purpose });
export const MANIFEST = {
  id: LESSONS_PAGE,
  name: "Lessons",
  short_name: "Lessons",
  start_url: LESSONS_PAGE,
  // Not "/": the phone would then open every bb link in Lessons.
  scope: "/plugins/lessons/",
  display: "standalone",
  background_color: DARK,
  theme_color: DARK,
  icons: [icon("icon-192", 192, "any"), icon("icon-512", 512, "any"), icon("icon-maskable-512", 512, "maskable")],
};

// use-credentials: without the sign-in cookie the manifest is refused and nothing can be added.
export const PHONE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Lessons">
<title>Lessons</title>
<link rel="manifest" href="${BASE}/phone.webmanifest" crossorigin="use-credentials">
<link rel="icon" type="image/png" href="${BASE}/icon-192.png">
<link rel="apple-touch-icon" sizes="180x180" href="${BASE}/apple-180.png">
<style>
:root{--bg:#f4f1ea;--ink:#2b2926;--quiet:#6b655b;--go:#3d6e14;--on-go:#fcfaf6}
@media (prefers-color-scheme:dark){:root{--bg:#1f1d1b;--ink:#f0ece4;--quiet:#b9b2a5;--go:#c4f060;--on-go:#1f2412}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;padding:24px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;background:var(--bg);color:var(--ink);font:17px/1.45 system-ui,sans-serif;text-align:center}
img{width:112px;height:112px;border-radius:25px}
h1{margin:0;font-size:26px}
button{min-height:52px;padding:0 26px;border:0;border-radius:12px;background:var(--go);color:var(--on-go);font:600 17px/1 system-ui,sans-serif;cursor:pointer}
p{margin:0;max-width:300px}
svg{width:22px;height:22px;vertical-align:-5px;margin:0 2px}
a{display:inline-flex;align-items:center;min-height:44px;padding:0 12px;color:var(--quiet)}
:focus-visible{outline:2px solid var(--go);outline-offset:3px}
[hidden]{display:none}
</style>
</head>
<body>
<img src="${BASE}/icon-192.png" alt="">
<h1>Lessons</h1>
<button id="add" type="button" hidden>Add to home screen</button>
<p id="android" hidden>Tap <svg role="img" aria-label="the three dots" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg> then <b>Add to home screen</b>.</p>
<p id="iphone" hidden>Tap <svg role="img" aria-label="Share" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M8 7l4-4 4 4"/><path d="M7 11H5v10h14V11h-2"/></svg> then <b>Add to Home Screen</b>.</p>
<p id="computer" hidden>Open this page on your phone.</p>
<p id="done" role="status" hidden>Added. Open it from your home screen.</p>
<a href="${LESSONS_PAGE}">Open Lessons</a>
<script>
const all=["add","android","iphone","computer","done"].map((id)=>document.getElementById(id));
const show=(id)=>all.forEach((el)=>{el.hidden=el.id!==id});
// An iPad says it is a Mac; only it has more than one touch point.
const android=/Android/.test(navigator.userAgent);
const apple=/iPhone|iPad|iPod/.test(navigator.userAgent)||(/Macintosh/.test(navigator.userAgent)&&navigator.maxTouchPoints>1);
const menu=apple?"iphone":android?"android":"computer";
let ask=null,added=false;
addEventListener("beforeinstallprompt",(e)=>{e.preventDefault();ask=e;show("add")});
addEventListener("appinstalled",()=>{added=true;show("done")});
// The browser can be asked once; after a "no" its own menu still works.
all[0].onclick=async()=>{if(ask===null)return;const e=ask;ask=null;e.prompt();const{outcome}=await e.userChoice;if(!added)show(outcome==="accepted"?"done":menu)};
// The browser offers its button a moment after the page is there, or never.
if(apple)show(menu);else setTimeout(()=>{if(ask===null&&!added)show(menu)},2500);
</script>
</body>
</html>
`;

type Route = (method: "GET", path: string, handler: () => Response) => void;
/** The page, its manifest and its icons, for bb.http.route (its default: a signed-in caller only). */
export function phoneRoutes(route: Route): void {
  const send = (path: string, type: string, body: string | Uint8Array<ArrayBuffer>, cache: string) => route("GET", path, () => new Response(body, { headers: { "content-type": type, "cache-control": cache } }));
  send("/phone", "text/html; charset=utf-8", PHONE_PAGE, "no-cache");
  send("/phone.webmanifest", "application/manifest+json", JSON.stringify(MANIFEST), "no-cache");
  for (const [name, png] of Object.entries(PHONE_ICONS)) send(`/${name}.png`, "image/png", new Uint8Array(Buffer.from(png, "base64")), "private, max-age=86400");
}
