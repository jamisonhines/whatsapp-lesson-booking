// The Lessons page's CSS, scoped under .lessons. It is the Leads page's
// stylesheet (~/Projects/bb-plugin-leads/ui/style.ts) without the parts only
// Leads has, plus the lesson parts from the approved mockup, so the two pages
// look like one family: cream in light mode, warm grays in dark mode, following
// bb's own light or dark setting.
//
// Each part of the page has its own surface, so sections are told apart by
// background, not by lines: --bar (the tabs), --side (bookings), --top (who you
// are looking at), --pane (content), --side with --card
// (facts beside it). Three colors say something, and only booked and the one
// button to press next are filled. --go: booked, that button, the current step,
// the selected tab and money owed to you. --org: somebody waits for an answer, or
// something needs a look. --pur: another instructor has a part in it. Orange and
// purple are only ever a thin border, a dot or a word.
//
// Layout follows the page's own width (container queries), never the window's:
// bb's sidebar and side panel take room that a window query cannot see.
// No class name may be or contain the word "ad": ad blockers hide such elements.
//
// The element resets sit in @layer base: the chat parts are still styled with
// Tailwind, whose classes live in a later layer and so keep winning over them.
// Unlayered, `.lessons button{color:inherit}` would beat every one of them.
// The dropdown arrow, 12 px wide with no blank edge of its own. An image cannot read a color name, so each mode has its own.
const ARROW = (hex: string) => `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%23${hex}' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m1 1.5 5 5 5-5'/%3E%3C/svg%3E")`;
const LIGHT = `--bar:#e2dacb;--side:#ebe4d7;--top:#fcfaf6;--pane:#f4eee3;--card:#fcfaf6;--raised:#e2dacb;--hover:#e2dacb;--field:#fcfaf6;
  --ink:#26231f;--quiet:#5f584c;--line:#26231f21;--edge:#26231f66;
  --go:#3d6e14;--on-go:#fcfaf6;--go-ink:#386612;--go-row:#dcebbf;--go-row-ink:#2f4a14;--ok-ink:#4b6330;
  --org:#9a4708;--pur:#6b3fc4;--pur-on-go:#e6dbff;--done:#6f8a45;--off:#8a8375;--err-row:#f6d5d0;--err-ink:#96281b;
  --paper:#fcfaf6;--p-ink:#26231f;--p-quiet:#5f584c;
  --arrow:${ARROW("26231f")};`;
const DARK = `--bar:#191715;--side:#1f1c19;--top:#403c37;--pane:#2b2926;--card:#322f2b;--raised:#45413b;--hover:#37342f;--field:#1e1b18;
  --ink:#ece7dc;--quiet:#b9b2a5;--line:#ece7dc1f;--edge:#ece7dc59;
  --go:#c4f060;--on-go:#1f2412;--go-ink:#c4f060;--go-row:#3d4a26;--go-row-ink:#d9ff86;--ok-ink:#aebf93;
  --org:#ff9d42;--pur:#bda0ff;--pur-on-go:#4a2d8f;--done:#7f9b45;--off:#7a746a;--err-row:#53291f;--err-ink:#ffb4a4;
  --paper:#ebe2d0;--p-ink:#26231f;--p-quiet:#5f584c;
  --arrow:${ARROW("ece7dc")};`;

export const CSS = `
.lessons{${LIGHT}}
.dark .lessons{${DARK}}
.lessons{container:lessons/inline-size;height:100%;width:100%;background:var(--pane);color:var(--ink);font-family:inherit;font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased}
@layer base{
.lessons *{box-sizing:border-box}
.lessons h1,.lessons h2,.lessons h3,.lessons h4,.lessons p,.lessons ul,.lessons ol,.lessons dl,.lessons dd,.lessons figure,.lessons blockquote,.lessons pre{margin:0;padding:0}
.lessons ul,.lessons ol{list-style:none}
.lessons button,.lessons input,.lessons select,.lessons textarea{font:inherit;color:inherit}
.lessons button{cursor:pointer}
.lessons :focus-visible{outline:2px solid var(--go);outline-offset:2px}
.lessons a{color:var(--ink);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px;overflow-wrap:anywhere}
.lessons svg.i{width:18px;height:18px;flex:none;stroke:currentColor;fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.lessons select{appearance:none;min-height:34px;max-width:100%;padding:0 36px 0 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:1px solid var(--edge);border-radius:8px;background:var(--field) var(--arrow) no-repeat right 12px center;color:var(--ink);font-size:13px}
}
.lessons .quiet{color:var(--quiet)}
.lessons .empty{display:grid;place-items:center;height:100%;color:var(--quiet);padding:40px;text-align:center}

.lessons .app{display:flex;flex-direction:column;height:100%}
.lessons .body{display:grid;grid-template-columns:340px minmax(0,1fr);grid-template-rows:minmax(0,1fr);flex:1;min-height:0}
/* settings.md's rules have a problem: this one panel, full width, in place of the list */
.lessons .blocked{flex:1;padding:24px}
.lessons .setup{max-width:640px}
.lessons .setup p+p{margin-top:6px}
.lessons .setup .b{margin-top:12px;min-height:40px}

.lessons .app>h1{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.lessons .srch::placeholder,.lessons textarea::placeholder,.lessons .inp::placeholder{color:var(--quiet);opacity:1}
.lessons .toast{padding:9px 16px;font-size:13.5px;font-weight:500;background:var(--go-row);color:var(--go-row-ink);cursor:pointer}
.lessons .toast.err{background:var(--err-row);color:var(--err-ink)}

/* buttons */
.lessons .b{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:0 13px;border-radius:8px;border:1px solid var(--edge);background:transparent;color:var(--ink);font-size:13px;font-weight:500;white-space:nowrap}
.lessons .b:hover{background:var(--hover)}
.lessons .b.go{background:var(--go);border-color:var(--go);color:var(--on-go);font-weight:600}
.lessons .b.go:hover{filter:brightness(1.07)}
.lessons .b.ghost{border-color:transparent;text-decoration:underline;text-decoration-color:var(--edge);text-underline-offset:3px}
.lessons .b:disabled{opacity:.45;cursor:default}

/* people */
.lessons .side{display:flex;flex-direction:column;min-height:0;background:var(--side)}
.lessons .people{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scroll-padding-top:calc(var(--sift) + 48px);--sift:50px}
.lessons .people:has(.sift .srch){--sift:92px}
.lessons .people:has(.sift .addf){--sift:130px}
/* the first row: Overview, then search and add */
.lessons .first{display:flex;align-items:center;gap:2px;padding-right:8px}
.lessons .ib{display:grid;place-items:center;flex:none;width:36px;height:36px;padding:0;border:0;border-radius:8px;background:transparent}
.lessons .ib:hover{background:var(--hover)}
.lessons .ib[aria-expanded=true],.lessons .ib[aria-current=true]{background:var(--raised);color:var(--go-ink)}
.lessons .ib:focus-visible,.lessons .nav:focus-visible{outline-offset:-2px}
.lessons .nav{display:flex;flex:1;align-items:center;min-width:0;min-height:48px;margin-right:4px;padding:0 14px;border:0;border-left:4px solid transparent;background:transparent;text-align:left;font-size:15px;font-weight:600}
.lessons .count{margin-left:auto;min-width:24px;padding:1px 8px;border-radius:12px;box-shadow:inset 0 0 0 1.5px var(--org);color:var(--org);font-size:13px;font-weight:700;text-align:center}
/* which bookings: the search or the new name when open, then the two lists; on top while the rows scroll */
.lessons .sift{position:sticky;top:0;z-index:2;display:grid;align-content:center;gap:8px;height:var(--sift);padding:0 12px;background:var(--side)}
.lessons .fr{display:flex;align-items:center;gap:8px;min-width:0}
.lessons .srch{flex:1;width:auto;min-width:0;min-height:34px;padding:0 10px;border:1px solid var(--edge);border-radius:8px;background:var(--field);font-size:13px}
.lessons .sift select{flex:1 1 0;min-width:0;font-weight:600}
.lessons .sift select.set{border-color:var(--go);color:var(--go-ink)}
.lessons .sift option{color:var(--ink)}
/* the open list in the page's own look, where the browser can draw it; elsewhere (an iPhone) it is the system's own */
@supports (appearance:base-select){
.lessons .sift select,.lessons .sift select::picker(select){appearance:base-select}
.lessons .sift select{display:flex;align-items:center}
.lessons .sift select button{display:block;flex:1;min-width:0;padding:0;border:0;background:transparent;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lessons .sift select::picker-icon{content:""}
.lessons .sift select::picker(select){min-width:190px;margin-top:4px;padding:5px;border:1px solid var(--edge);border-radius:10px;background:var(--field);color:var(--ink);box-shadow:0 10px 28px #0006}
.lessons .sift option{display:flex;align-items:center;gap:8px;min-height:34px;padding:0 10px;border-radius:6px;font-weight:500}
.lessons .sift option:hover,.lessons .sift option:focus-visible{background:var(--hover);outline:0}
.lessons .sift option:checked{color:var(--go-ink);font-weight:700}
}
.lessons .none{padding:16px 18px;color:var(--quiet)}
.lessons .gh{position:sticky;top:var(--sift);z-index:1;display:flex;justify-content:space-between;padding:8px 14px 8px 18px;background:var(--raised);font-size:13px;font-weight:700}
.lessons button.gh{width:100%;border:0;text-align:left;font-size:13px;font-weight:700}
.lessons .flag{flex:none;align-self:center;width:8px;height:8px;border-radius:50%;background:var(--org)}
.lessons :is(.gh.requests,.gh.booked,.gh.inst)>span:first-child::before{content:"";display:inline-block;width:8px;height:8px;margin-right:9px;border-radius:50%;background:var(--org);vertical-align:1px}
.lessons .gh.booked>span:first-child::before{background:var(--go)}
.lessons .gh.inst>span:first-child::before{background:var(--pur)}
.lessons .st.move{color:var(--org)}
.lessons .st.wait{color:var(--quiet)}
.lessons .pr{display:flex;gap:11px;width:100%;padding:11px 14px;border:0;border-left:4px solid transparent;background:transparent;text-align:left}
.lessons .pr:hover,.lessons .nav:hover{background:var(--hover)}
.lessons .pr[aria-current=true],.lessons .nav[aria-current=true]{background:var(--raised);border-left-color:var(--go)}
.lessons .av{display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:var(--raised);font-size:13px;font-weight:600;flex:none}
.lessons .pr[aria-current=true] .av{background:var(--side)}
.lessons .prt{display:block;flex:1;min-width:0}
.lessons .pr1{display:flex;align-items:baseline;gap:8px}
.lessons .pn{font-size:14.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lessons .st{flex:none;max-width:55%;margin-left:auto;overflow:hidden;text-overflow:ellipsis;font-size:12px;color:var(--ink);white-space:nowrap}
.lessons .pr2{display:flex;align-items:baseline;gap:8px}
.lessons .pr2 .pl{flex:1;min-width:0}
.lessons .pl{display:block;font-size:12.5px;color:var(--quiet);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lessons .sc{flex:none;margin-left:auto;font-size:12.5px;color:var(--quiet);font-variant-numeric:tabular-nums}
.lessons .struck{color:var(--quiet);text-decoration:line-through}
.lessons .pl.warn{padding:8px 18px;white-space:normal}
.lessons .pr .pl.warn{padding:0;overflow-wrap:anywhere}
/* adding a booking: the name, then the choices under it */
.lessons .addf{display:grid;gap:4px;min-width:0}
/* "Add an instructor" opens in the list itself, not in the strip: it keeps the rows' distance from the edges, so the focus ring is not cut */
.lessons .people section>.addf,.lessons .people section>.ppk{padding:12px 14px}
.lessons .addl{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;font-size:12.5px;color:var(--quiet)}
.lessons .addl label{display:flex;align-items:center;gap:6px}
/* the people picker under the +: WhatsApp chats to pick from. The strip grows to fit and stops sticking,
   so its foot is never cut off; the chats scroll inside it, never sideways */
.lessons .people:has(.sift .ppk){--sift:0px}
.lessons .sift:has(.ppk){position:static;height:auto;padding:10px 12px}
.lessons .ppk{display:grid;gap:6px;min-width:0;overflow-x:hidden}
.lessons .ppk>.b.ghost{justify-self:start;padding:0 4px}
.lessons .pkh{padding:0 2px;font-size:12px;font-weight:700;color:var(--quiet)}
.lessons .pkl{max-height:min(320px,45vh);overflow-y:auto;overscroll-behavior:contain;border-radius:8px;background:var(--field)}
.lessons .ppk .pr{align-items:center;min-height:44px;padding:6px 10px}
.lessons .ppk .pr.on{background:var(--hover)}
.lessons .ppk .pr:focus-visible,.lessons .ppk .srch:focus-visible{outline-offset:-2px}
.lessons .ppk .av{width:32px;height:32px;font-size:12px}
.lessons .pkq{padding:0 2px;font-size:12.5px;color:var(--quiet)}
.lessons .pko{display:grid;gap:6px;min-width:0;padding:2px 10px 10px 14px}
.lessons .pka{flex-wrap:wrap}
.lessons .pks{display:flex;flex-wrap:wrap;align-items:center;gap:0 2px;font-size:13px}
.lessons .pks label{display:flex;align-items:center;gap:6px;min-height:44px;padding:0 8px 0 2px}
.lessons .ppk .pr2{flex-wrap:wrap;row-gap:2px}
.lessons .ppk .pr2 .pl{flex:1 1 auto}
.lessons .pkt{display:flex;flex:none;flex-wrap:wrap;gap:4px;max-width:100%}
.lessons .pkb{display:flex;flex-wrap:wrap;gap:2px 4px;min-width:0}
.lessons .pkb .b{max-width:100%;min-width:0;padding:0 4px}
.lessons .pkb .b span{overflow:hidden;text-overflow:ellipsis}
/* the same picker on a booking's People tab and under the instructors */
.lessons .tsec>.ppk{margin-bottom:10px}
.lessons .people section>.ppk{padding:8px 12px}
.lessons .go-in{display:none}
.lessons .warn{color:var(--org)}

/* a Timeline day's header: a tap shows a toggle on each time he can make busy or free, and one for the day */
.lessons .dayhd{display:flex;align-items:center;padding-right:9px}
.lessons .dayhd>:first-child{display:flex;flex:1;align-items:center;justify-content:space-between;gap:0 12px;min-width:0;min-height:48px;padding:0 0 0 12px;border:0;background:transparent;color:inherit;font-weight:700;text-align:left}
.lessons .dayct{display:flex;align-items:center;gap:8px;color:var(--quiet);font-size:12px;font-weight:400;text-align:right}
.lessons .dayct svg{flex:none;width:12px;height:8px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.lessons .runhd{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;background:transparent;text-align:left}
.lessons .tgl{display:grid;flex:none;align-self:center;place-items:center;width:56px;height:44px;padding:0;border:0;background:transparent;animation:tglin .18s ease-out,tglwait .4s step-end}
.lessons .tgl i{position:relative;width:42px;height:24px;border:1.5px solid var(--quiet);border-radius:12px;background:var(--card);transition:border-color .15s}
.lessons .tgl i::after{content:"";position:absolute;top:3px;left:3px;width:15px;height:15px;border-radius:50%;background:var(--quiet);transition:transform .15s,background .15s}
.lessons .tgl[aria-checked=true] i{border-color:var(--go)}
.lessons .tgl[aria-checked=true] i::after{background:var(--go);transform:translateX(18px)}
/* a double tap on the day's arrow must not land on the toggle that takes its place */
@keyframes tglwait{from,99%{pointer-events:none}}
@keyframes tglin{from{opacity:0;transform:translateX(10px)}}
@media (prefers-reduced-motion:reduce){.lessons .tgl{animation:tglwait .4s step-end}.lessons .tgl i,.lessons .tgl i::after{transition:none}}
/* the Calendar: a held day, and the days slid over */
.lessons .holdable{user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.lessons .holdable [data-held]{outline:2px solid var(--go);outline-offset:1px}

/* who you are looking at */
.lessons .main{container:main/inline-size;display:flex;flex-direction:column;min-width:0;min-height:0}
.lessons .ph{display:flex;align-items:center;gap:12px;padding:14px 24px 0;background:var(--top)}
.lessons .ph h2{flex:1;min-width:0;font-size:21px;line-height:1.25;font-weight:700;letter-spacing:-.01em;overflow-wrap:anywhere}
.lessons .back{display:none}
.lessons .ask{flex:none}
.lessons .lk{padding:0;border:0;background:transparent;color:var(--ink);text-align:left;text-decoration:underline;text-underline-offset:3px;overflow-wrap:anywhere}
.lessons .steps{margin-top:20px}
.lessons .steps ol{display:flex}
.lessons .steps li{position:relative;display:flex;flex:1;flex-direction:column;align-items:center;min-width:0;font-size:12.5px;color:var(--quiet);text-align:center}
.lessons .steps li i[role=button]{cursor:pointer}
.lessons .steps li+li::before{content:"";position:absolute;top:7px;right:50%;width:100%;height:2px;background:var(--edge)}
.lessons .steps li i{position:relative;z-index:1;width:16px;height:16px;margin-bottom:6px;border:2px solid var(--edge);border-radius:50%;background:var(--top)}
.lessons .steps li.d{color:var(--ink)}
.lessons .steps li.d::before,.lessons .steps li.now::before{background:var(--go)}
.lessons .steps li.d i{border-color:var(--go);background:var(--go)}
.lessons .steps li.now{color:var(--go-ink);font-weight:700}
.lessons .steps li.now i{width:20px;height:20px;margin:-2px 0 4px;border:3px solid var(--go);background:var(--top);box-shadow:0 0 0 4px color-mix(in srgb,var(--go) 25%,transparent);animation:lessons-pulse 2s ease-in-out infinite}
.lessons .steps li.now:not(.wait) i{animation:none}
/* the current step breathes: the ring's halo grows and fades */
@keyframes lessons-pulse{0%,100%{box-shadow:0 0 0 4px color-mix(in srgb,var(--go) 25%,transparent)}50%{box-shadow:0 0 0 8px color-mix(in srgb,var(--go) 10%,transparent)}}
/* the tabs have their own band, so they never read as part of the steps */
.lessons .tabs{position:relative;display:flex;flex:none;overflow-x:auto;scrollbar-width:none;padding:0 12px;background:var(--bar)}
.lessons .tabs button{position:relative;flex:none;min-height:44px;padding:0 12px;border:0;background:transparent;color:var(--quiet);font-size:15px;font-weight:600;white-space:nowrap}
.lessons .tabs button:hover{color:var(--ink)}
.lessons .tabs button:focus-visible{outline-offset:-3px}
.lessons .tabs [aria-selected=true]{color:var(--go-ink)}
.lessons .tabs [aria-selected=true]::after{content:"";position:absolute;right:5px;bottom:0;left:5px;height:4px;border-radius:4px 4px 0 0;background:var(--go)}

/* content, and the facts beside it */
.lessons .scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;background:var(--pane)}
.lessons .pv{display:grid;grid-template-columns:minmax(0,1fr) 264px;min-height:100%}
.lessons .wrap,.lessons .panes{min-width:0}
.lessons .pv .wrap{padding:20px 24px 40px}
.lessons .pv .wrap>*+*{margin-top:14px}
.lessons .insp{display:flex;flex-direction:column;gap:10px;padding:14px 12px 32px;background:var(--side)}
.lessons .insp section{padding:12px 14px;border-radius:10px;background:var(--card)}
.lessons .insp h3{margin-bottom:6px;font-size:14px;font-weight:700}
.lessons .insp h4{margin:10px 0 2px;font-size:12.5px;font-weight:600;color:var(--quiet)}
.lessons .insp p{font-size:13.5px;overflow-wrap:anywhere}
.lessons .kv{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding:3px 0;font-size:13.5px}
.lessons .kv>span{color:var(--quiet)}
.lessons .kv>div{min-width:0;text-align:right;overflow-wrap:anywhere}
.lessons .kv em{font-style:normal}
.lessons .kv .inp.fld{width:100%;max-width:100px;padding:2px 8px}
.lessons .under{text-align:right}
.lessons .insp .acts{margin-top:0}
.lessons .links{display:flex;gap:4px 16px;flex-wrap:wrap}
.lessons .links a,.lessons .links .lk{font-size:13.5px}
.lessons .sh{display:flex;align-items:baseline;gap:8px;margin-bottom:10px;font-size:16px;font-weight:700}
.lessons .sh .n{font-size:13.5px;font-weight:500;color:var(--quiet)}
.lessons .pv .sh{margin-top:26px;margin-bottom:0}
.lessons .pv .wrap>.sh:first-child{margin-top:0}

.lessons .notes li{display:flex;gap:4px 16px;padding:10px 0;font-size:14.5px}
.lessons .notes li b{flex:none;font-weight:600;color:var(--quiet);font-variant-numeric:tabular-nums}
.lessons .notes li span{overflow-wrap:anywhere;min-width:0}
.lessons .notes li.editing{flex-direction:column}
.lessons .notes textarea.fld{min-height:56px}
.lessons .notes .words-in{white-space:pre-wrap}
.lessons .notes .row-acts{flex:none;margin-left:auto;font-style:normal}
.lessons .notes .row-acts.pair{display:flex;gap:8px}

.lessons .pv .wrap>.compose:first-child{margin-top:0}

/* do this now, and the message */
.lessons .mv{padding:12px 16px;border-radius:10px;background:var(--go-row);color:var(--go-row-ink)}
.lessons .mv b{font-size:15.5px;font-weight:700}
.lessons .mv p{margin-top:2px;color:var(--ink)}
.lessons .acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px}
.lessons .acts .note{font-size:13.5px;color:var(--quiet)}
.lessons .dark-in,.lessons .inp.fld,.lessons textarea.fld{padding:7px 10px;border:1px solid var(--edge);border-radius:8px;background:var(--field);color:var(--ink)}
.lessons textarea.fld{display:block;width:100%}
.lessons .compose{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px;padding:12px;border-radius:12px;background:var(--raised)}
.lessons .compose textarea{flex:1 1 100%;min-height:64px;padding:9px 11px;border:1px solid var(--edge);border-radius:8px;background:var(--field);resize:vertical}
.lessons .compose .inp{min-height:34px}
.lessons .compose .b{margin-left:auto}

.lessons .mv span{color:inherit}
.lessons .inp.wide{display:block;width:100%;min-height:34px}

/* overview: the numbers as chips on the title line, then Notices and its fold */
.lessons .ohd{flex:none;gap:4px 12px;padding-bottom:10px}
.lessons .ohd h2{flex:none}
.lessons .chips{display:flex;flex:1;flex-wrap:wrap;gap:2px 16px;min-width:0}
.lessons .kpi{display:flex;flex:none;align-items:baseline;gap:5px;font-size:13px;color:var(--quiet);white-space:nowrap}
.lessons .kpi b{font-size:15px;font-weight:700;color:var(--ink)}
.lessons .kpi.hot,.lessons .kpi.hot b{color:var(--go-ink)}
.lessons .kpi.ask b{color:var(--org)}
.lessons .list{display:grid;gap:10px}
.lessons .item{padding:14px;border-radius:12px;background:var(--card)}
.lessons .ih{display:flex;align-items:center;gap:4px 11px;flex-wrap:wrap}
.lessons .ih b{font-size:15px;font-weight:600}
.lessons .ih .m{font-size:13.5px;color:var(--quiet);min-width:0}
.lessons .ih .when{margin-left:auto;font-size:13px;color:var(--quiet);white-space:nowrap}
.lessons .empty-s{color:var(--quiet)}
.lessons .checkline{padding:10px 14px;border-radius:10px;background:var(--raised);color:var(--org);font-size:14px;font-weight:600;overflow-wrap:anywhere}
/* whose times the Calendar shows */
.lessons .whose{flex:none;padding:8px 12px 0}
.lessons .seer .whose,.lessons .seer .whose p{padding:0}
.lessons .whose>div{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:2px}
.lessons .whose button{flex:none;max-width:220px;min-height:44px;padding:0 14px;overflow:hidden;text-overflow:ellipsis;border:1px solid var(--edge);border-radius:22px;background:transparent;color:var(--quiet);font-size:14px;font-weight:600;white-space:nowrap}
.lessons .whose button[aria-pressed=true]{border-color:var(--go);background:var(--go-row);color:var(--go-row-ink)}
.lessons .whose p{padding:6px 2px 0;font-size:12.5px;color:var(--quiet)}
.lessons .whose i{display:inline-block;width:18px;height:6px;margin:0 2px 2px 0;border-radius:2px}
.lessons .sett .shcal{margin-top:12px;padding-top:12px;border-top:1px solid var(--line)}
.lessons .sett .shcal .fieldl+.quiet{margin-top:6px}
.lessons .phone{display:flex;align-items:center;gap:14px;margin-top:10px}
.lessons .phone .qr{flex:none;width:144px;height:144px;padding:12px;border-radius:10px;background:#fff}
.lessons .phone .qr path{fill:#1f1d1b}
.lessons .phone p{margin:0;min-width:0}
.lessons .phone+.b{margin-top:12px;min-height:40px}
.lessons .tabs .n{margin-left:2px;font-size:13px;font-weight:500;color:var(--quiet)}
.lessons button.item{display:block;width:100%;min-width:0;border:0;text-align:left;overflow-wrap:anywhere}
.lessons .il{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:4px}
.lessons .ct{display:block;margin-top:4px;font-size:12.5px;color:var(--quiet)}
.lessons .ih .when.late{color:var(--org);font-weight:600}

/* a card that opens downward */
.lessons details.card{padding:12px 14px;border-radius:10px;background:var(--card)}
.lessons details.card>summary{display:flex;justify-content:space-between;align-items:flex-end;gap:8px;list-style:none;cursor:pointer}
.lessons details.card>summary::-webkit-details-marker{display:none}
.lessons details.card>summary .chev{display:inline-block;flex:none;font-size:12px;color:var(--quiet);transition:transform .2s}
.lessons details.card[open]>summary .chev{transform:rotate(180deg)}
.lessons details.card .of{font-size:13px}
.lessons details.card .ttl{display:block;margin:0 0 4px;font-size:12.5px;font-weight:700}
.lessons .big{font-size:26px;font-weight:700;line-height:1}

/* sport and sample tags; a purple border: an instructor has a part in it; an orange one: they wait for your answer */
.lessons .chip{display:inline-block;flex:none;padding:0 6px;border-radius:5px;background:var(--raised);color:var(--ink);font-size:10.5px;font-weight:700;line-height:1.6;white-space:nowrap}
.lessons .chip.q{background:var(--raised);color:var(--quiet);font-weight:600}
.lessons .chip.hand,.lessons .chip.from,.lessons .chip.ask,.lessons .ttag{background:transparent;color:var(--pur);box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 50%,transparent)}
.lessons .chip.ask{color:var(--org)}
/* the same beside a name in the Timeline, where a booked row is filled */
.lessons .ttag{flex:none;max-width:100%;padding:0 6px;overflow:hidden;text-overflow:ellipsis;border-radius:5px;font-size:11px;font-weight:700;line-height:1.6;white-space:nowrap}
.lessons .ttag.on{color:var(--pur-on-go)}
.lessons .didit{display:inline-block;width:5px;height:9px;margin:0 6px 1px 0;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg)}
/* a lesson an instructor asks about, in the Timeline */
.lessons .askb{display:flex;padding-bottom:10px;border:1.5px solid color-mix(in srgb,var(--org) 70%,transparent);border-radius:8px;font-size:12px}
.lessons .askb>.tm{flex:none;width:54.5px;padding:8px 0 0 8.5px;font-weight:700}
.lessons .askb>div{flex:1;min-width:0;padding:6px 8px 0 0;overflow-wrap:anywhere}
.lessons .askb .top{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 10px;font-size:13px}
.lessons .askb .top span{color:var(--org);font-size:11px;font-weight:700;line-height:1.8}
.lessons .askb .also{color:var(--org)}
/* from the left edge, under the time: three buttons fit on one line on a phone */
.lessons .askb .rqb{margin:8px 0 0 -46px}
.lessons .askb .rqb .b{min-height:40px}
/* a label that has no room goes under the words, never out of sight */
.lessons .pr2 .pl:has(.chip){white-space:normal}
.lessons .pl .chip{max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:bottom}
.lessons .nb{position:relative;display:inline-flex;flex:none;align-items:center;justify-content:center;gap:5px;min-width:44px;min-height:36px;margin-left:auto;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--quiet);font-size:14px;font-weight:700}
.lessons .nb:hover,.lessons .nb[aria-expanded=true]{background:var(--raised)}
.lessons .nb.hot{background:var(--raised);color:var(--org)}
.lessons .nb .dot{position:absolute;top:7px;right:11px;width:8px;height:8px;border-radius:50%;background:var(--org)}
.lessons .nfold{display:flex;flex:none;flex-direction:column;gap:8px;padding:0 24px 12px;background:var(--top);font-size:14px}
.lessons .hq{padding:4px 14px;font-size:13px;color:var(--quiet)}
/* auto drafts: "No reply needed" on a row, and the read-only card in the Overview's Notices */
.lessons .noreply{flex:none;font-size:11.5px;color:var(--quiet);white-space:nowrap}
.lessons .autoc{flex:none;font-size:13px;color:var(--quiet);overflow-wrap:anywhere}
.lessons .autoc p+p{margin-top:4px}
.lessons .autoc .head{font-weight:700;color:var(--ink)}
.lessons .autoc .study{margin-top:10px}
.lessons .autoc .study .b{margin-bottom:6px}
.lessons .autoc .more{margin-top:8px}
/* money: green is owed to you, what you owe is plain */
.lessons .owed{color:var(--go-ink)}
.lessons .owe{color:var(--ink)}
.lessons .bal{flex:none;font-size:13px;font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}
.lessons .bal.owed{color:var(--go-ink)}
.lessons .bal.owe{color:var(--ink)}
.lessons .st.owed{color:var(--go-ink)}
.lessons .st.owe{color:var(--ink)}
.lessons .pr.addi .pn{color:var(--quiet);font-weight:500}
.lessons .comm .card[aria-current=true]{outline:2px solid var(--go);outline-offset:-1px;scroll-margin-top:12px}

.lessons .kpi.owe,.lessons .kpi.owe b{color:var(--ink)}

/* Overview's Commission tab: the two sums, a card per instructor, the settled ones folded */
.lessons .comm{display:flex;flex-direction:column;gap:8px;padding:16px 20px 32px}
.lessons .comm .top,.lessons .usual{display:flex;align-items:center;gap:2px;color:var(--quiet);font-size:13px}
.lessons .comm .top{flex-wrap:wrap}
.lessons .csum{display:flex;flex-wrap:wrap;gap:8px}
.lessons .csum:empty{display:none}
.lessons .csum>.card{flex:1;min-width:130px}
.lessons .ihead{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.lessons .ihead b{min-width:0;overflow-wrap:anywhere}
.lessons .ihead .bal{margin-left:auto}
.lessons .ilab{margin-top:8px;font-size:11.5px;font-weight:700;color:var(--quiet)}
.lessons .comm button.kv{width:100%;min-height:32px;align-items:center;padding:3px 0;border:0;border-radius:6px;background:transparent;text-align:left}
/* the name on a card opens that instructor */
.lessons .ihead .who{min-width:0;min-height:32px;padding:0;border:0;background:transparent;font-weight:700;text-align:left;overflow-wrap:anywhere}
.lessons .ihead .who:hover{text-decoration:underline}
.lessons .ihead .who>span{color:var(--quiet)}
.lessons .comm button.kv:hover{background:var(--hover)}
.lessons .comm button.kv>span{min-width:0;overflow-wrap:anywhere}
.lessons .comm .acts{margin-top:8px}
.lessons .comm .num{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;font-size:13px}
.lessons .comm .num .b{min-height:44px}
/* the words line up with the text above when the button falls onto a line of its own */
.lessons .comm .num>.b.ghost{margin:0 -4px;padding:0 4px}
.lessons .comm .acts>.b.ghost{margin-left:-4px;padding:0 4px}
.lessons .comm .num+.quiet{margin-top:6px}
.lessons .comm .nif{flex-basis:100%;margin:0}
.lessons .comm .pin input{width:100%;min-width:0;padding:0;border:0;outline:0;background:transparent;text-align:right;appearance:textfield;-moz-appearance:textfield}
.lessons .settled>summary{padding:9px 14px;border-radius:8px;background:var(--raised);font-size:13px;font-weight:700;cursor:pointer}
.lessons .settled>section{margin-top:8px}
.lessons .comm>.b.plus{align-self:flex-start}
/* on an instructor's card: who may see your open times, and theirs */
.lessons .seer{display:flex;flex-direction:column;font-size:13px;overflow-wrap:anywhere}
.lessons .seer .num>span{min-width:0}
.lessons .seer .inp,.lessons .seer select{min-height:44px;font-size:16px}
.lessons .seer .nif{margin-bottom:6px}
.lessons .seer .nif .cerr{flex-basis:100%;margin:0}
.lessons .seer .b{min-height:44px}
.lessons .swi{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:44px;padding:0;border:0;background:transparent;text-align:left;font-size:14px;font-weight:600}
.lessons .swi:disabled{cursor:default}
.lessons .swi>i{flex:none;display:flex;align-items:center;width:44px;height:26px;padding:0 3px;border:1px solid var(--edge);border-radius:13px;background:var(--raised)}
.lessons .swi>i::before{content:"";width:18px;height:18px;border-radius:50%;background:var(--quiet);transition:transform .15s}
.lessons .swi[aria-checked=true]>i{border-color:var(--go);background:var(--go)}
.lessons .swi[aria-checked=true]>i::before{background:var(--on-go);transform:translateX(18px)}
/* not known: the knob stands in the middle */
.lessons .swi.maybe>i{border-style:dashed}
.lessons .swi.maybe>i::before{transform:translateX(9px)}
.lessons .swi:disabled>i{opacity:.45}
.lessons .seer>*+.b,.lessons .seer>.b+*,.lessons .seer>p+p{margin-top:8px}
.lessons .seer>.b{align-self:flex-start}
.lessons .seer li:not(.kv){display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding:4px 0}
.lessons .seer li:not(.kv)>span{flex:1 1 150px;min-width:0}
.lessons .seer li:not(.kv)>.cerr{flex-basis:100%;margin:0}

/* Overview's Settings tab, inside .comm: a card per part of settings.md */
.lessons .sett>.card{width:100%;max-width:640px;overflow-wrap:anywhere}
.lessons .sett h3{font-size:14px;font-weight:700}
/* a fieldset is as wide as its content unless told not to be, which would push a phone page sideways */
.lessons .sett fieldset{display:grid;gap:10px;min-width:0;margin:6px 0 0;padding:0;border:0}
.lessons .sett fieldset>*{min-width:0}
.lessons .sett .quiet{font-size:13px}
.lessons .sett .cerr{margin-top:0}
.lessons .sett .card>.cerr,.lessons .sett .said{margin-top:8px}
.lessons .sett .said{padding:8px 10px;border-radius:9px;background:var(--raised);color:var(--org);font-size:13px}
.lessons .sett .row{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.lessons .sett .said .row{margin-top:6px}
.lessons .sett .said .b{max-width:100%;white-space:normal;overflow-wrap:anywhere}
.lessons .sett .b.plus{justify-self:start}
.lessons .sett .cur{display:grid;gap:8px;max-width:300px}
.lessons .sett .cur .inp{width:100%;min-width:0;min-height:44px;padding:0 12px;border:1px solid var(--edge);border-radius:8px;background:var(--field)}
.lessons .sett .cur .inp[aria-invalid]{border-color:var(--err-ink)}
/* the trip sizes: a row each, with its x at the end */
.lessons .sett .sizes{margin-bottom:6px}
.lessons .sett .sizes li{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;min-height:40px;max-width:300px;border-bottom:1px solid var(--line);font-size:14px;font-variant-numeric:tabular-nums}
.lessons .sett .sizes .pin{width:56px;margin:3px 0}
.lessons .sett .sizes .pb{margin-left:auto}
.lessons .sett .sizes .cerr{flex-basis:100%;margin:0 0 6px}
.lessons .sett .newone{gap:5px}
.lessons .sett .newone .b{padding:0 10px}
/* the price table: three trip sizes and the x fit a 320 px phone, more scroll inside the card; the padding keeps the focus ring uncut */
.lessons .sett .pgrid{display:grid;grid-template-columns:minmax(40px,max-content) repeat(var(--n),minmax(54px,110px)) 44px;gap:6px 4px;align-items:center;margin-right:-10px;padding:3px;overflow-x:auto}
.lessons .sett .prow{display:contents}
.lessons .sett .pgrid b{align-self:end;font-size:12px;line-height:1.25;overflow-wrap:normal}
.lessons .sett .pgrid .quiet{font-size:12.5px}
.lessons .sett .pgrid .cerr{grid-column:1/-1}
.lessons .sett .pgrid .pin{width:100%;min-width:0;padding:0 6px}
.lessons .sett .pin.wrong{border-color:var(--err-ink)}
.lessons .sett .offl{font-size:12px}
.lessons .sett .offl,.lessons .sett .fieldl,.lessons .seer .fieldl{color:var(--quiet)}
.lessons .sett .row>.b.ghost{min-width:44px;padding:0}
.lessons .sett .tick{display:flex;align-items:center;gap:10px;min-height:34px;font-size:14px;cursor:pointer}
.lessons .sett .tick input{flex:none;width:20px;height:20px;margin:0;accent-color:var(--go)}
.lessons .sett .tick span{min-width:0}
.lessons .sett .time{display:flex;align-items:center;min-height:34px;padding:0 4px 0 12px;border-radius:17px;background:var(--raised);font-weight:600;font-variant-numeric:tabular-nums}
.lessons .sett .time span{padding-right:8px}
.lessons .sett .time .pb{color:inherit}
.dark .lessons .sett input{color-scheme:dark}
.lessons .sett .days{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
.lessons .sett .line{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:14px}
.lessons .sett .line .pin{flex:none}
.lessons .hubox:focus{outline:0}

/* one booking: a single sticky line */
.lessons .bline{position:sticky;top:0;z-index:3;display:flex;flex:none;align-items:center;gap:8px;min-height:48px;padding:6px 16px 6px 24px;background:var(--top)}
.lessons .bline .av{width:30px;height:30px;font-size:11px}
.lessons .bline .nm{flex:0 1 auto;min-width:3.5em;overflow:hidden;text-overflow:ellipsis;font-size:17px;font-weight:700;white-space:nowrap}
.lessons .bline .meta{display:flex;align-items:center;gap:10px;margin-left:auto;font-size:13px;color:var(--quiet);white-space:nowrap}
.lessons .bline .meta span{display:inline-flex;align-items:center;gap:3px}
.lessons .bline .meta svg.i{width:14px;height:14px}
.lessons .bline .meta b{color:var(--ink)}
.lessons .bline .ask{margin-left:6px}
.lessons .bline>.ask.end{margin-left:auto}
/* the wide steps, under the line; a commission step is a square */
.lessons .sline{padding:6px 24px 12px;background:var(--top)}
.lessons .sline .steps{margin-top:0}
.lessons .steps li.cm i{border-radius:3px}
.lessons .steps li b{white-space:nowrap}
.lessons .steps li small{font-size:11px;font-weight:400;color:var(--quiet);white-space:nowrap}
.lessons .steps li small.owed{color:var(--go-ink)}
.lessons .steps li small.owe{color:var(--ink)}

/* the phone's steps: a pill of dots that drops the list */
.lessons .stp{display:none;flex:none;margin-left:auto}
.lessons .stp>summary{display:flex;align-items:center;gap:3px;height:32px;padding:0 8px;border:1px solid var(--edge);border-radius:16px;list-style:none;cursor:pointer}
.lessons .stp>summary::-webkit-details-marker{display:none}
.lessons .stp .md{flex:none;width:5px;height:5px;border:1.5px solid var(--edge);border-radius:50%}
.lessons .stp .md.d{border-color:var(--go);background:var(--go)}
.lessons .stp .md.n{border-color:var(--go);box-shadow:0 0 0 2px color-mix(in srgb,var(--go) 35%,transparent)}
.lessons .stp .md.c{border-radius:1.5px}
.lessons .stp .pm{margin-left:5px;font-size:12.5px;color:var(--ink)}
.lessons .stp>summary svg.i{width:12px;height:12px;color:var(--quiet);transition:transform .2s}
.lessons .stp[open]>summary svg.i{transform:rotate(180deg)}
.lessons .stpp{position:absolute;top:calc(100% + 4px);right:8px;left:8px;z-index:6;max-height:70vh;overflow-y:auto;padding:10px 12px 8px;border-radius:10px;background:var(--card);box-shadow:0 10px 28px #0008}
.lessons .stpp .top{display:flex;justify-content:space-between;gap:8px;margin-bottom:4px;padding-bottom:6px;border-bottom:1px solid var(--line);font-size:12.5px;color:var(--quiet)}
.lessons .vsteps{position:relative}
.lessons .vsteps::before{content:"";position:absolute;top:12px;bottom:14px;left:5px;width:2px;background:var(--edge)}
.lessons .vst{position:relative;display:grid;grid-template-columns:12px minmax(0,1fr) auto;column-gap:10px;padding:5px 0;font-size:13px}
.lessons .vst>i{position:relative;width:12px;height:12px;margin-top:3px;border:2px solid var(--edge);border-radius:50%;background:var(--card)}
.lessons .vst.d>i{border-color:var(--go);background:var(--go)}
.lessons .vst.n>i{border-color:var(--go);box-shadow:0 0 0 3px color-mix(in srgb,var(--go) 30%,transparent)}
.lessons .vst.c>i{border-radius:3px}
.lessons .vst.n b{color:var(--go-ink)}
.lessons .vst small{display:block;font-size:12px;color:var(--quiet)}
.lessons .vst small.owed{color:var(--go-ink)}
.lessons .vst small.owe{color:var(--ink)}
.lessons .vst .r{font-size:12px;color:var(--quiet);text-align:right;white-space:nowrap}
/* a booking's tab panels: the Chat one is only hidden while another is open, so its box keeps what was typed */
.lessons .bpan{display:flex;flex:1;flex-direction:column;min-height:0}
.lessons .bpan[hidden]{display:none}
.lessons .bpan>:not(.mv){flex:1 1 0;min-height:0}
.lessons .bpan>.mv{flex:none;margin:12px 16px 0}
/* the panels, and the facts beside every tab but Lessons; each scrolls on its own, so the chat keeps its full height */
.lessons .bcols{display:grid;grid-template-columns:minmax(0,1fr) 264px;grid-template-rows:minmax(0,1fr);flex:1;min-height:0}
.lessons .bcols.one{grid-template-columns:minmax(0,1fr)}
.lessons .bcols>.bpan{grid-column:1;grid-row:1;min-width:0}
.lessons .bcols>.insp{grid-column:2;grid-row:1;min-height:0;overflow-y:auto;overscroll-behavior:contain}
.lessons .insp section.money{padding:0;background:none}
/* the Lessons, People and Notes tabs: cards on the pane */
.lessons .tabp{display:flex;flex-direction:column;gap:14px;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;padding:16px 20px 32px}
.lessons .card{padding:12px 14px;border-radius:10px;background:var(--card)}
.lessons .card h4{margin:0 0 6px;font-size:12.5px;font-weight:700}
.lessons .tsec .sh{justify-content:space-between;margin-bottom:10px}
.lessons .sh .plus{padding:0;border:0;background:transparent;color:var(--go-ink);font-size:13px;font-weight:600}
.lessons .tsec>.b.plus{margin-top:10px}
.lessons .cards{display:flex;flex-direction:column;gap:8px}
/* a day's lessons: a heading, then its cards with a quiet left edge, all in .cards (whose gap is 8px) */
.lessons .cards>.ldh~.ldh{margin-top:10px}
.lessons .ldh{display:flex;flex-wrap:wrap;gap:0 10px;align-items:baseline;font-size:14px;font-weight:600}
.lessons .ldh span{color:var(--quiet);font-weight:500;font-size:13px}
.lessons .needs{padding:10px 14px;border-radius:10px;background:var(--raised);color:var(--org);font-size:14px;overflow-wrap:anywhere}
.lessons .needs ul{margin-top:4px;padding-left:18px;list-style:disc;color:var(--ink)}
.lessons .cline{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 16px;font-size:14px}
.lessons .pform{display:flex;gap:8px;margin-bottom:10px}
.lessons .pform .inp{flex:1;min-width:0;min-height:36px}
.lessons .nlist{margin-bottom:10px}
.lessons .nlist li{padding:6px 0;border-bottom:1px solid var(--line);font-size:14px;overflow-wrap:anywhere}
.lessons .past-h{margin:14px 0 8px;font-size:12.5px;font-weight:600;color:var(--quiet)}
/* a person: one row closed, the form under it open */
.lessons .pc{overflow:hidden;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.lessons .pc.open{border-color:color-mix(in srgb,var(--go) 55%,transparent)}
.lessons .pcf{border-top:1px solid var(--line)}
.lessons .pc.past{display:flex;align-items:center;gap:10px;padding:10px 12px}
.lessons .pc .pt{flex:1;min-width:0}
.lessons .pc .pt b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lessons .pc .pt small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;color:var(--quiet)}
/* Money opens downward: a line per lesson (tap to open it), then Total, Paid and Due */
.lessons .opens{margin-top:10px;padding-top:6px;border-top:1px solid var(--line)}
.lessons .hint{margin-top:4px;font-size:11.5px;color:var(--quiet)}
.lessons .opens button.kv{width:100%;min-height:32px;align-items:center;border:0;border-radius:6px;background:transparent;text-align:left}
.lessons .opens button.kv:hover{background:var(--hover)}
.lessons .opens .kv>span{display:inline-flex;align-items:center;gap:7px;min-width:0}
.lessons .opens .kv.sum{margin-top:4px;padding-top:6px;border-top:1px solid var(--line)}
.lessons .kv small{font-size:11.5px}
.lessons .kv.line-through,.lessons .lr.line-through{text-decoration:line-through;color:var(--quiet)}
.lessons .ldot{flex:none;width:9px;height:9px;border-radius:50%}
/* the facts' lessons under day lines: dot, time; a tap opens it on the Lessons tab */
.lessons .lrw{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 32px;column-gap:10px;align-items:center;border-bottom:1px solid var(--line)}
.lessons .fday{margin-top:10px;font-size:12.5px;font-weight:700;color:var(--quiet)}
.lessons h4+.fday{margin-top:0}
.lessons .lrw:last-child{border-bottom:0}
.lessons .lr{display:grid;grid-template-columns:9px minmax(0,1fr) auto;column-gap:10px;align-items:center;width:100%;min-height:36px;padding:6px 0;border:0;background:transparent;font-size:12.5px;text-align:left}
.lessons .calb{display:grid;place-items:center;width:32px;height:32px;padding:0;border-radius:8px;border:1px solid var(--edge);background:transparent}
.lessons .calb svg.i{width:16px;height:16px}
.lessons .calb.on{background:var(--raised);border-color:var(--raised)}
.lessons .calm{position:absolute;top:100%;right:0;z-index:4;width:min(260px,100%);padding:8px;border-radius:10px;background:var(--raised);box-shadow:0 10px 28px #0008}
.lessons .calm .lab{display:none}
.lessons .calm .calrow{flex-direction:column}
.lessons .calm .calrow .b{flex:none}
.lessons .lr .tm{color:var(--quiet);text-align:left;white-space:nowrap}
.lessons .lr:hover .tm{text-decoration:underline}
.lessons .lr .who{grid-column:2/4;grid-row:2;font-size:11.5px;color:var(--quiet);overflow-wrap:anywhere}
.lessons .pick{color:var(--ink);font-weight:600;text-decoration:underline dotted;text-underline-offset:3px}

/* a lesson card: one row closed; open, its parts stacked */
.lessons .lc{overflow:hidden;scroll-margin-top:8px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.lessons .lc.open{border-color:color-mix(in srgb,var(--go) 55%,transparent)}
.lessons .lch{position:relative;display:grid;grid-template-columns:11px auto minmax(0,1fr) auto auto;align-items:center;column-gap:9px;width:100%;min-height:44px;padding:8px 12px;border:0;background:transparent;font-size:13.5px;text-align:left}
/* after .lc.open, so an open card keeps the quiet edge */
.lessons .lc.inday{border-left:3px solid var(--edge)}
/* under a day heading there is no date column; the time range takes its place */
.lessons .lc.inday .lch{grid-template-columns:11px minmax(0,1fr) auto auto}
.lessons .lc.inday .lch .tm{text-align:left}
.lessons .lch:hover{background:var(--hover)}
.lessons .lch b{white-space:nowrap}
.lessons .lc .sd{flex:none;width:11px;height:11px;border-radius:50%}
.lessons .lch .tm{overflow:hidden;text-overflow:ellipsis;color:var(--quiet);text-align:center;white-space:nowrap}
.lessons .lch .pp{display:flex;color:var(--quiet)}
.lessons .lch .pp svg.i{width:13px;height:13px;margin-right:-2px}
/* the status dot: an orange ring requested, orange offered, green booked, dull green done, a dull ring paid, gray cancelled */
.lessons .sd[data-st=requested]{border:2.5px solid var(--org);background:transparent}
.lessons .sd[data-st=offered]{background:var(--org)}
.lessons .sd[data-st=booked]{background:var(--go)}
.lessons .sd[data-st=done]{background:var(--done)}
.lessons .sd[data-st=paid]{border:2.5px solid var(--done);background:transparent}
.lessons .sd[data-st=cancelled]{background:var(--off)}
.lessons .vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.lessons .lcb{padding:0 12px 12px;border-top:1px solid var(--line)}
.lessons .lab{display:flex;justify-content:space-between;align-items:center;margin:14px 0 6px;font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--quiet)}
.lessons .lab .plus,.lessons .lcf .plus{padding:0;border:0;background:transparent;color:var(--go-ink);text-transform:none;letter-spacing:0;font-size:13px;font-weight:600}
.lessons .lab small{font-size:12px;font-weight:500;letter-spacing:0;text-transform:none}
.lessons .two{display:flex;gap:8px}
.lessons .two+.two{margin-top:8px}
.lessons .two>*{flex:1;min-width:0}
.lessons .two>.w{flex:0 0 136px}
/* the card's dropdowns and date box: 36 px, the arrow close to the edge so "10:00 to 12:00" fits a 320 px phone */
.lessons .lcb select{width:100%;height:36px;padding:0 26px 0 9px;background-position:right 9px center;font-size:13px;font-weight:600}
.lessons .lcb .inp{min-height:36px;font-size:13px}
.lessons .sel{position:relative;display:block}
.lessons .lc .sel .sd{position:absolute;top:50%;left:10px;width:9px;height:9px;margin-top:-4.5px;pointer-events:none}
.lessons .sel select{padding-left:26px}
.lessons .lcp{display:flex;align-items:center;gap:10px;margin-bottom:6px;padding:6px 8px 6px 10px;border:1px solid var(--line);border-radius:9px;background:var(--pane)}
.lessons .lcp .av{width:28px;height:28px;font-size:10px}
.lessons .lcp .pn{flex:1;overflow:visible;font-size:13px;line-height:1.3;white-space:normal;overflow-wrap:anywhere}
.lessons .lcp .pn small{display:block;font-size:11.5px;font-weight:400;color:var(--quiet)}
/* + Add: the booking's other people, then a box for someone new */
.lessons .lpick{margin-bottom:6px;padding:4px 8px;border:1px dashed var(--edge);border-radius:9px}
.lessons .lpo{display:flex;align-items:center;gap:10px;width:100%;min-height:40px;padding:0 4px;border:0;border-radius:6px;background:transparent;text-align:left}
.lessons .lpo:hover{background:var(--hover)}
.lessons .lpo .av{width:28px;height:28px;font-size:10px}
.lessons .lpo .pn{flex:1;min-width:0;font-size:13px}
.lessons .lpo svg.i{width:15px;height:15px;color:var(--quiet)}
.lessons .lpick .pform{margin:4px 0}
.lessons .xb,.lessons .pb{display:grid;place-items:center;flex:none;width:30px;height:30px;padding:0;background:transparent;color:var(--quiet)}
.lessons .xb{border:1px solid var(--edge);border-radius:50%}
.lessons .pb{border:0;border-radius:8px}
.lessons .pb[aria-expanded=true]{background:var(--raised);color:var(--ink)}
.lessons .xb svg.i,.lessons .pb svg.i{width:15px;height:15px}
.lessons .price,.lessons .mp{display:flex;align-items:center;gap:6px;font-size:13px}
.lessons .price .l,.lessons .mp>span{flex:1;min-width:0;overflow-wrap:anywhere}
.lessons .price .l small{display:block;font-size:11.5px;color:var(--quiet)}
.lessons .price .amt{font-size:17px;font-weight:700;font-variant-numeric:tabular-nums}
.lessons .ped{margin-top:8px;padding:4px 10px 10px;border:1px solid var(--line);border-radius:9px;background:var(--pane)}
.lessons .per{display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px}
.lessons .per.sum{border-bottom:0}
.lessons .per .l{flex:1;min-width:0;overflow-wrap:anywhere}
.lessons .per .l small{display:block;font-size:11.5px;color:var(--quiet)}
.lessons .per .l small button{min-height:24px;padding:0;border:0;background:transparent;color:inherit;font-size:inherit;text-decoration:underline;text-underline-offset:2px}
.lessons .ped>.b.go{margin-top:8px}
.lessons .pbox{display:flex;flex:none;flex-direction:column;align-items:flex-end}
.lessons .pin{display:flex;align-items:center;gap:2px;width:84px;min-height:34px;padding:0 8px;border:1px solid var(--edge);border-radius:8px;background:var(--card);font-weight:600}
.lessons .pin>span{color:var(--quiet)}
.lessons .pin:focus-within{outline:2px solid var(--go);outline-offset:2px}
.lessons .lc .pin input{width:100%;min-width:0;min-height:0;padding:0;border:0;outline:0;background:transparent;font-weight:600;font-variant-numeric:tabular-nums;text-align:right}
.lessons .perr{max-width:160px;margin-top:4px;font-size:12px;color:var(--err-ink);text-align:right}
.lessons .mp .inp{flex:1;min-width:0;min-height:36px}
/* a lesson's own from and to; the buttons go under them when there is no room beside */
.lessons .at{flex-wrap:wrap;margin-top:8px}
.lessons .at .inp{flex:1 1 110px;max-width:180px;padding-inline:6px}
.lessons .at>span{flex:none}
.lessons .at .atb{display:flex;align-items:center;gap:6px}
.lessons .at .perr{flex:1 0 100%;max-width:none;margin:0;text-align:left}
/* who teaches, under the price: a purple border when an instructor has a part in it */
.lessons .cl{margin-top:8px;padding:8px 6px 8px 10px;border-radius:9px;font-size:12.5px}
.lessons .cl.to,.lessons .cl.from{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--pur) 50%,transparent);color:var(--ink)}
.lessons .cl.none{border:1px dashed var(--edge);color:var(--quiet)}
.lessons .cl .t{display:flex;align-items:center;gap:6px}
.lessons .cl .t .l{flex:1;min-width:0;overflow-wrap:anywhere}
.lessons .cl .t .l small{display:block;font-size:11px;opacity:.9}
.lessons .cl .a{color:inherit;font-size:14px;font-variant-numeric:tabular-nums;white-space:nowrap}
.lessons .cl .pb{color:inherit}
.lessons .cl .ln{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:6px;padding-right:4px;font-size:11.5px}
.lessons .cl .ln .b{min-height:28px;border-color:currentColor;color:inherit;font-size:12px}
/* the pencil open: three choices, an instructor and a percent, the other lessons too */
.lessons .ced{margin-top:8px;padding:2px 10px 10px;border:1px solid var(--line);border-radius:9px;background:var(--pane)}
.lessons .opt{padding:10px 0;border-bottom:1px solid var(--line)}
.lessons .opt>label{display:grid;grid-template-columns:18px minmax(0,1fr);column-gap:10px;font-size:13px;cursor:pointer}
.lessons .lc .opt input[type=radio],.lessons .lc .chk input{width:18px;height:18px;min-height:0;margin:1px 0 0;accent-color:var(--go)}
.lessons .opt b{display:block;font-weight:600}
.lessons .opt small{display:block;font-size:11.5px;color:var(--quiet)}
.lessons .opt .pk{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0 28px}
.lessons .lcb .opt .pk select{flex:1 1 120px;width:auto;min-width:0}
.lessons .pct{flex:none;width:72px}
.lessons .pct input::-webkit-inner-spin-button,.lessons .pct input::-webkit-outer-spin-button{margin:0;-webkit-appearance:none}
.lessons .lc .pct input{-moz-appearance:textfield;appearance:textfield}
.lessons .nif{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0 28px}
.lessons .nif .inp{flex:1 1 140px;min-width:0}
.lessons .chk{display:flex;align-items:center;gap:8px;padding:10px 0 4px;font-size:13px;cursor:pointer}
.lessons .cerr{margin-top:6px;font-size:12px;color:var(--err-ink)}
.lessons .ced>.rqb{margin-top:8px}
.lessons .rqb{display:flex;flex-wrap:wrap;gap:8px}
.lessons .rq{max-width:100%;font-size:13px;overflow-wrap:anywhere}
.lessons .rq p{margin:0}
.lessons .rq .rqb{margin-top:8px}
.lessons .rq .rqb .b{min-height:40px}
.lessons .rq small,.lessons .rq .q{color:var(--quiet)}
.lessons .rq.mine{margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--pane);color:var(--ink)}
.lessons .rq.card{width:min(360px,92%);padding:10px 12px 6px;border:1px solid var(--line);border-radius:12px;background:var(--bubble-in);color:var(--ink)}
.lessons .rqh,.lessons .rql{display:flex;justify-content:space-between;align-items:baseline;gap:10px}
.lessons .rqh b{font-size:14.5px}
.lessons .rqc{display:flex;flex-wrap:wrap;gap:2px 10px;padding-top:6px;font-size:14.5px}
.lessons .rq ol{margin:8px 0 0;padding:0;list-style:none}
.lessons .rq li{padding:8px 0;border-top:1px solid var(--line)}
.lessons .rql>span:last-child{white-space:nowrap;font-variant-numeric:tabular-nums}
.lessons .rqs{padding:8px 0 2px;border-top:1px solid var(--line)}
.lessons .rqs .keep{font-weight:600}
.lessons .rq .free{color:var(--go-row-ink)}
.lessons .rq .also{color:var(--org)}
.lessons .rq .rqw,.lessons .rq.rqw{margin-top:8px}
.lessons .rq .rqa{margin-top:8px;padding-top:8px;border-top:1px solid var(--line);white-space:pre-line}
.lessons .rqt{display:block;margin-top:4px;text-align:right;font-size:11px;color:var(--quiet)}
.lessons .calrow{display:flex;flex-wrap:wrap;gap:6px}
.lessons .calrow .b{flex:1;min-width:0;padding-block:4px;white-space:normal;overflow-wrap:anywhere}
.lessons .calrow a.b{text-decoration:none}
.lessons p.calwhy{margin-top:4px;font-size:12px;overflow-wrap:anywhere}
.lessons .caladdr{align-self:center;min-width:0;font-size:12px;overflow-wrap:anywhere}
.lessons .calm p.cerr{font-size:12px}
.lessons .lcf{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px;margin-top:14px;font-size:13px;font-weight:600}
.lessons .lcf .del{padding:0;border:0;background:transparent;color:var(--err-ink);font-weight:600}

/* the heads-up pop-up: centered over a dim page. It sits outside the page's own box, so its phone sizes are set here. */
.lessons.huroot{display:contents}
.lessons .hu{position:fixed;inset:0;z-index:50;display:flex;align-items:center;justify-content:center;padding:12px;background:#0008}
.lessons .hubox{width:100%;max-width:420px;max-height:100%;overflow-y:auto;padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--card);box-shadow:0 10px 28px #0008;overflow-wrap:anywhere}
.lessons .hu h2{margin-bottom:6px;font-size:17px}
.lessons .hu li{display:flex;flex-wrap:wrap;align-items:center;gap:2px 8px;padding:8px 0;border-bottom:1px solid var(--line)}
.lessons .hu li b{flex:0 0 5.5em;font-size:12px}
.lessons .hu li span{flex:1 1 150px;min-width:0}
.lessons .hu .b{min-height:44px;font-size:14.5px}
.lessons .hu p{margin-top:8px;font-size:13px}
.lessons .hu p.huwarn{padding:8px 10px;border-radius:9px;background:var(--raised);color:var(--org)}
.lessons .hubtns{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.lessons .hubtns .b{flex:1 1 110px}
@media (max-width:479px){.lessons .hu li b{flex-basis:100%}}

/* a narrow right side: facts go under the content, and only the current step keeps its small word */
@container main (max-width:700px){
.lessons .steps li:not(.now) small{display:none}
.lessons .pv{grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr}
}
/* narrower still (the right side of a small window): only the current step keeps its name */
@container main (max-width:600px){
.lessons .steps li:not(.now) b{display:none}
/* the chips take their own line under the title, and Notices stays beside it */
.lessons .ohd{flex-wrap:wrap}
.lessons .ohd .chips{order:1;flex-basis:100%}
}
/* the facts go when the right side is under 700 px */
@container main (width<700px){
.lessons .bcols{grid-template-columns:minmax(0,1fr)}
.lessons .bcols>.insp{display:none}
}
/* one pane at a time */
@container lessons (max-width:759px){
.lessons .body{grid-template-columns:minmax(0,1fr)}
.lessons .app.open .side,.lessons .app:not(.open) .main{display:none}
.lessons .b,.lessons select,.lessons .srch,.lessons .compose .inp,.lessons .kv .inp{min-height:44px;font-size:14.5px}
.lessons .nav{min-height:56px;font-size:16px}
.lessons .nav[aria-current=true]{border-left-color:transparent;background:var(--side)}
.lessons .go-in{display:block;margin-left:10px;color:var(--quiet)}
.lessons .nav .go-in:first-child{margin-left:auto}
.lessons .pn{font-size:16px}
.lessons .st{font-size:13px}
.lessons .pl{font-size:13.5px}
.lessons .people{--sift:60px}
.lessons .people:has(.sift .srch){--sift:112px}
.lessons .people:has(.sift .addf){--sift:160px}
.lessons .people:has(.sift .ppk){--sift:0px}
.lessons .ppk .pr{min-height:52px}
.lessons .ib{width:44px;height:44px}
.lessons .sift option{min-height:44px;font-size:15px}
.lessons .addl label{min-height:28px}
.lessons .main{display:block;overflow-y:auto;overscroll-behavior:contain;background:var(--pane)}
.lessons .main:has(.pv){--under:calc(var(--head,60px) + 48px);scroll-padding-top:calc(var(--under) + 8px)}
.lessons .scroll{overflow:visible}
.lessons .ph{position:sticky;top:0;z-index:3;min-height:60px;padding:8px 12px}
.lessons .ph h2{font-size:18px}
.lessons .back{display:inline-flex;flex:none;width:40px;padding:0;background:var(--raised)}
.lessons .main:has(.bline){--head:48px}
.lessons .bline{gap:4px;padding:4px 6px 4px 8px}
/* the list row already says Sample; on a phone the name needs the room */
.lessons .bline .chip.q{display:none}
.lessons .bline .nm{font-size:15px}
.lessons .bline .av,.lessons .bline .meta,.lessons .sline{display:none}
.lessons .stp{display:block}
.lessons .bline .ask{margin-left:0}
.lessons .lc select,.lessons .lc input,.lessons .lcf button,.lessons .lab .plus{min-height:44px}
.lessons .pin,.lessons .lpo,.lessons .mp .inp{min-height:44px}
/* typed text at 16 px, so a phone does not zoom in on it */
.lessons .lc .inp:not([type=date]){font-size:16px}
.lessons .lc .pin input{font-size:16px}
.lessons .xb,.lessons .pb{width:40px;height:40px}
.lessons .b.ask{width:44px;padding:0;border-color:transparent}
.lessons .ask span{display:none}
/* one header line: the chips scroll sideways in it, the right edge fades so it shows there is more; the padding lets the last chip scroll clear of the fade */
.lessons .ohd{flex-wrap:nowrap;gap:8px}
.lessons .ohd .chips{order:0;flex-basis:0;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding-right:28px;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}
.lessons .nb{min-height:44px}
.lessons .nfold{padding:0 12px 12px}
.lessons .nfold .checkline button{min-height:44px}
/* the tabs sit right under the header, however many lines the name takes */
.lessons .tabs{position:sticky;top:var(--head,60px);z-index:2;padding:0 2px}
/* four tabs fit a 320 px phone; a wider one shares the spare room, and longer counts can still scroll */
.lessons .tabs button{flex:1 0 auto;min-height:48px;padding:0 3px;font-size:12.5px}
.lessons .tabs .n{margin-left:0;font-size:11px}
.lessons .tabs [aria-selected=true]::after{right:2px;left:2px}
.lessons .pv .wrap{padding:18px 16px 28px}
.lessons .insp{padding:16px 12px 40px}
.lessons .insp section{padding:14px 16px}
.lessons .insp p,.lessons .kv,.lessons .links a,.lessons .links .lk{font-size:15px}
.lessons .insp h4{font-size:14px}
.lessons .links a,.lessons .links .lk{padding:8px 0}
.lessons .notes li{flex-direction:column}
.lessons .tabp{padding:14px 12px 28px}
.lessons .comm{padding:14px 12px 28px}
.lessons .comm button.kv,.lessons .settled>summary,.lessons .ihead .who{min-height:44px}
.lessons .comm .pin{min-height:44px;font-size:16px}
.lessons .sett .tick,.lessons .sett .time,.lessons .sett fieldset .b,.lessons .sett .acts .b{min-height:44px}
.lessons .sett .time{border-radius:22px}
.lessons .sett .pb{width:44px;height:44px}
.lessons .sett .pgrid{column-gap:3px;margin-right:-13px}
.lessons .sett .pgrid .pin{gap:0;padding:0 3px}
.lessons .sett select,.lessons .sett .inp{min-height:44px;font-size:16px}
.lessons .sett>details.card{padding:0 14px}
.lessons .sett>details.card[open]{padding-bottom:12px}
.lessons .sett>details.card>summary{align-items:center;min-height:44px}
.lessons .sett .links a,.lessons .sett .links .lk{display:inline-block;min-height:44px;padding:11px 0}
.lessons .pform .inp{min-height:44px}
}
/* a narrow phone: the pill tightens, so the name keeps a few letters and the Agent stays on screen */
@container lessons (max-width:379px){
.lessons .stp>summary svg.i{display:none}
.lessons .stp>summary{gap:2px;padding:0 6px}
.lessons .stp .pm{margin-left:4px}
}
/* narrower still: the pill keeps only its dots (the total is the Paid step inside it) */
@container lessons (max-width:349px){
.lessons .stp .pm{display:none}
.lessons .stp .md{width:4px;height:4px}
.lessons .bline .ask{width:40px}
}
/* a very short page (a phone with its keyboard open, or on its side): the header and tabs scroll away, so there is room for the words being typed */
@media (max-height:560px){@container lessons (max-width:759px){
.lessons .main,.lessons .main:has(.pv){--under:0px}
.lessons .ph,.lessons .bline,.lessons .tabs{position:relative;top:0}
}}
@media (max-height:640px){@container lessons (min-width:760px){
.lessons .main{display:block;overflow-y:auto;overscroll-behavior:contain;background:var(--pane)}
.lessons .scroll{overflow:visible}
}}
/* the navigation folds away while scrolling down (ui/useHideNav marks the box data-nav): folded to zero height, never covered and never inert, so Tab still reaches it */
.lessons .navi{transition:max-height .2s ease, min-height .2s ease, padding .2s ease, margin .2s ease}
.lessons [data-nav=hidden] .navi{max-height:0!important;min-height:0!important;padding-top:0!important;padding-bottom:0!important;margin-top:0!important;margin-bottom:0!important;border-width:0!important;overflow:hidden!important}
/* shown: a little over each part's tallest content, so the slide starts at once; a part held open (data-keepnav: Notices, the list's search or new name, the Unlink question) is never folded */
.lessons .ohd.navi{max-height:90px}
/* a narrow right side beside the list: the chips take their own lines under the title */
@container lessons (min-width:760px){@container main (max-width:600px){.lessons .ohd.navi{max-height:120px}}}
.lessons .mv.navi{max-height:90px}
.lessons .sline.navi{max-height:96px}
.lessons .bline.navi,.lessons .tabs.navi,.lessons .sift.navi,.lessons .ctabs.navi{max-height:64px}
.lessons .navi[data-keepnav]{max-height:none}
/* sliding back in, the parts stay clipped, so nothing paints over the content below; after it, a menu or the steps' list can drop out of them again */
.lessons [data-nav=shown] .navi{animation:lessons-navin .2s}
@keyframes lessons-navin{from,to{clip-path:inset(0)}}
/* folded, the parts stuck under the header stick to the top; the list's group headers too (the strip's own height is left to the fold, so it slides) */
.lessons .main[data-nav=hidden]{--head:0px;--under:0px}
.lessons .side[data-nav=hidden] .gh{top:0}
.lessons .side[data-nav=hidden] .people{scroll-padding-top:48px}
@media (prefers-reduced-motion:reduce){.lessons *{transition:none!important;animation:none!important}}
`;
