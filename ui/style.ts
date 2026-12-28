// The Lessons page's CSS, scoped under .lessons. It is the Leads page's
// stylesheet (~/Projects/bb-plugin-leads/ui/style.ts) without the parts only
// Leads has, plus the lesson parts from the approved mockup, so the two pages
// look like one family: cream in light mode, warm grays in dark mode, following
// bb's own light or dark setting.
//
// Each part of the page has its own surface, so sections are told apart by
// background, not by lines: --bar (the tabs), --side (bookings), --top (who you
// are looking at), --pane and --band (content, alternating), --side with --card
// (facts beside it). --go is for the one thing to press next, the Requests
// group, the current step, the selected tab and money owed to you. --warm-ink is
// money you owe or money due.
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
const LIGHT = `--bar:#e2dacb;--side:#ebe4d7;--top:#fcfaf6;--pane:#f4eee3;--band:#ebe4d7;--card:#fcfaf6;--raised:#e2dacb;--hover:#e2dacb;--field:#fcfaf6;
  --ink:#26231f;--quiet:#5f584c;--line:#26231f21;--edge:#26231f66;
  --go:#3d6e14;--on-go:#fcfaf6;--go-ink:#386612;--go-row:#dcebbf;--go-row-ink:#2f4a14;--ok-ink:#4b6330;
  --warm-row:#f6dcc3;--warm-ink:#8a4a10;--sky-row:#d3e8f3;--sky-ink:#0b5a85;--tan-row:#e6d8bf;--tan-ink:#634b20;--err-row:#f6d5d0;--err-ink:#96281b;
  --paper:#fcfaf6;--p-ink:#26231f;--p-quiet:#5f584c;
  --arrow:${ARROW("26231f")};`;
const DARK = `--bar:#191715;--side:#1f1c19;--top:#403c37;--pane:#2b2926;--band:#363330;--card:#322f2b;--raised:#45413b;--hover:#37342f;--field:#1e1b18;
  --ink:#ece7dc;--quiet:#b9b2a5;--line:#ece7dc1f;--edge:#ece7dc59;
  --go:#c4f060;--on-go:#1f2412;--go-ink:#c4f060;--go-row:#3d4a26;--go-row-ink:#d9ff86;--ok-ink:#aebf93;
  --warm-row:#4d3420;--warm-ink:#f6b27a;--sky-row:#21404f;--sky-ink:#9ad7f7;--tan-row:#4a3f2c;--tan-ink:#e6cc9a;--err-row:#53291f;--err-ink:#ffb4a4;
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
.lessons a{color:var(--sky-ink);text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px;overflow-wrap:anywhere}
.lessons svg.i{width:18px;height:18px;flex:none;stroke:currentColor;fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.lessons select{appearance:none;min-height:34px;max-width:100%;padding:0 36px 0 12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:1px solid var(--edge);border-radius:8px;background:var(--field) var(--arrow) no-repeat right 12px center;color:var(--ink);font-size:13px}
}
.lessons .quiet{color:var(--quiet)}
.lessons .empty{display:grid;place-items:center;height:100%;color:var(--quiet);padding:40px;text-align:center}

.lessons .app{display:flex;flex-direction:column;height:100%}
.lessons .body{display:grid;grid-template-columns:340px minmax(0,1fr);grid-template-rows:minmax(0,1fr);flex:1;min-height:0}
/* settings.md's rules have a problem: this one panel, full width, in place of the list */
.lessons .blocked{flex:1;padding:24px}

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
.lessons .ib[aria-expanded=true]{background:var(--raised);color:var(--go-ink)}
.lessons .ib:focus-visible,.lessons .nav:focus-visible{outline-offset:-2px}
.lessons .nav{display:flex;flex:1;align-items:center;min-width:0;min-height:48px;margin-right:4px;padding:0 14px;border:0;border-left:4px solid transparent;background:transparent;text-align:left;font-size:15px;font-weight:600}
.lessons .count{margin-left:auto;min-width:24px;padding:1px 8px;border-radius:12px;background:var(--go);color:var(--on-go);font-size:13px;font-weight:700;text-align:center}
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
.lessons .flag{flex:none;align-self:center;width:8px;height:8px;border-radius:50%;background:#f59e0b}
.lessons .gh.move{background:var(--go-row);color:var(--go-row-ink)}
.lessons .gh.booked{background:var(--sky-row);color:var(--sky-ink)}
.lessons .gh.waiting{background:var(--tan-row);color:var(--tan-ink)}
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
.lessons .addl{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;font-size:12.5px;color:var(--quiet)}
.lessons .addl label{display:flex;align-items:center;gap:6px}
.lessons .go-in{display:none}
.lessons .warn{color:var(--warm-ink)}

/* a Timeline day's header, right side: the slot counts, then Availability; drops to its own line when narrow */
.lessons .dayside{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:flex-end;gap:0 12px;margin-left:auto}
.lessons .avail{padding:6px 0;margin:-6px 0;font-size:12px;font-weight:400;white-space:nowrap}

/* who you are looking at */
.lessons .main{container:main/inline-size;display:flex;flex-direction:column;min-width:0;min-height:0}
.lessons .ph{display:flex;align-items:center;gap:12px;padding:14px 24px 0;background:var(--top)}
.lessons .ph h2{flex:1;min-width:0;font-size:21px;line-height:1.25;font-weight:700;letter-spacing:-.01em;overflow-wrap:anywhere}
.lessons .back{display:none}
.lessons .ask{flex:none}
.lessons .phi{padding:2px 24px 18px;background:var(--top)}
.lessons .sub{display:flex;flex-wrap:wrap;gap:0 20px;font-size:14px}
.lessons .sub .clock{color:var(--quiet)}
.lessons .lk{padding:0;border:0;background:transparent;color:var(--sky-ink);text-align:left;text-decoration:underline;text-underline-offset:3px;overflow-wrap:anywhere}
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
.lessons .kv .inp.dark{width:100%;max-width:100px;padding:2px 8px}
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
.lessons .notes textarea.dark{min-height:56px}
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
.lessons .dark-in,.lessons .inp.dark,.lessons textarea.dark{padding:7px 10px;border:1px solid var(--edge);border-radius:8px;background:var(--field);color:var(--ink)}
.lessons textarea.dark{display:block;width:100%}
.lessons .compose{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px;padding:12px;border-radius:12px;background:var(--raised)}
.lessons .compose textarea{flex:1 1 100%;min-height:64px;padding:9px 11px;border:1px solid var(--edge);border-radius:8px;background:var(--field);resize:vertical}
.lessons .compose .inp{min-height:34px}
.lessons .compose .b{margin-left:auto}

.lessons .mv span{color:inherit}
.lessons .inp.wide{display:block;width:100%;min-height:34px}

/* overview: one band per section, alternating */
.lessons .band{padding:20px 24px 24px;background:var(--pane)}
.lessons .band:nth-child(even){background:var(--band)}
.lessons .kpis{display:flex;gap:4px 28px;flex-wrap:wrap}
.lessons .kpi{display:flex;align-items:baseline;gap:7px;font-size:14px;color:var(--quiet)}
.lessons .kpi b{font-size:19px;font-weight:700;color:var(--ink)}
.lessons .kpi.hot,.lessons .kpi.hot b{color:var(--go-ink)}
.lessons .list{display:grid;gap:10px}
.lessons .item{padding:14px;border-radius:12px;background:var(--card)}
.lessons .band:nth-child(even) .item{background:var(--pane)}
.lessons .ih{display:flex;align-items:center;gap:4px 11px;flex-wrap:wrap}
.lessons .ih b{font-size:15px;font-weight:600}
.lessons .ih .m{font-size:13.5px;color:var(--quiet);min-width:0}
.lessons .ih .when{margin-left:auto;font-size:13px;color:var(--quiet);white-space:nowrap}
.lessons .empty-s{color:var(--quiet)}
.lessons .checkline{margin-top:14px;padding:10px 14px;border-radius:10px;background:var(--warm-row);color:var(--warm-ink);font-size:14px;font-weight:600;overflow-wrap:anywhere}
.lessons .tabs .n{margin-left:2px;font-size:13px;font-weight:500;color:var(--quiet)}
.lessons button.item{display:block;width:100%;min-width:0;border:0;text-align:left;overflow-wrap:anywhere}
.lessons .band button.item:hover{background:var(--hover)}
.lessons .il{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:4px}
.lessons .ct{display:block;margin-top:4px;font-size:12.5px;color:var(--quiet)}
.lessons .ih .when.late{color:var(--warm-ink);font-weight:600}

/* a card that opens downward */
.lessons details.card{padding:12px 14px;border-radius:10px;background:var(--card)}
.lessons details.card>summary{display:flex;justify-content:space-between;align-items:flex-end;gap:8px;list-style:none;cursor:pointer}
.lessons details.card>summary::-webkit-details-marker{display:none}
.lessons details.card>summary .chev{display:inline-block;flex:none;font-size:12px;color:var(--quiet);transition:transform .2s}
.lessons details.card[open]>summary .chev{transform:rotate(180deg)}
.lessons details.card .of{font-size:13px}
.lessons details.card .ttl{display:block;margin:0 0 4px;font-size:12.5px;font-weight:700}
.lessons .big{font-size:26px;font-weight:700;line-height:1}

/* sport and sample tags; lime marks lessons you handed out, orange a client handed to you */
.lessons .chip{display:inline-block;flex:none;padding:0 6px;border-radius:5px;background:var(--sky-row);color:var(--sky-ink);font-size:10.5px;font-weight:700;line-height:1.6;white-space:nowrap}
.lessons .chip.q{background:var(--raised);color:var(--quiet);font-weight:600}
.lessons .chip.hand{background:var(--go-row);color:var(--go-row-ink)}
.lessons .chip.from{background:var(--warm-row);color:var(--warm-ink)}
.lessons .pl .chip{margin-left:4px}
/* auto drafts: "No reply needed" on a row, and the Overview's read-only card under the counts */
.lessons .noreply{flex:none;font-size:11.5px;color:var(--quiet);white-space:nowrap}
.lessons .autoc{flex:none;margin:0 24px 16px;font-size:13px;color:var(--quiet);overflow-wrap:anywhere}
.lessons .autoc p+p{margin-top:4px}
.lessons .autoc .head{font-weight:700;color:var(--ink)}
.lessons .autoc .study{margin-top:10px}
.lessons .autoc .study .b{margin-bottom:6px}
/* money: lime is owed to you, orange is what you owe */
.lessons .owed{color:var(--go-ink)}
.lessons .owe{color:var(--warm-ink)}
.lessons .bal{flex:none;font-size:13px;font-weight:700;white-space:nowrap;font-variant-numeric:tabular-nums}
.lessons .bal.owed{color:var(--go-ink)}
.lessons .bal.owe{color:var(--warm-ink)}
.lessons .st.owed{color:var(--go-ink)}
.lessons .st.owe{color:var(--warm-ink)}
.lessons .pr.addi .pn{color:var(--quiet);font-weight:500}
.lessons .comm .card[aria-current=true]{outline:2px solid var(--go);outline-offset:-1px;scroll-margin-top:12px}

.lessons .kpi.owe,.lessons .kpi.owe b{color:var(--warm-ink)}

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
.lessons .comm button.kv:hover{background:var(--hover)}
.lessons .comm button.kv>span{min-width:0;overflow-wrap:anywhere}
.lessons .comm .acts{margin-top:8px}
.lessons .comm .nif{flex-basis:100%;margin:0}
.lessons .comm .pin input{width:100%;min-width:0;padding:0;border:0;outline:0;background:transparent;text-align:right;appearance:textfield;-moz-appearance:textfield}
.lessons .settled>summary{padding:9px 14px;border-radius:8px;background:var(--raised);font-size:13px;font-weight:700;cursor:pointer}
.lessons .settled>section{margin-top:8px}
.lessons .comm>.b.plus{align-self:flex-start}

/* one booking: a single sticky line */
.lessons .bline{position:sticky;top:0;z-index:3;display:flex;flex:none;align-items:center;gap:8px;min-height:48px;padding:6px 16px 6px 24px;background:var(--top)}
.lessons .bline .av{width:30px;height:30px;font-size:11px}
.lessons .bline .nm{flex:0 1 auto;min-width:3.5em;overflow:hidden;text-overflow:ellipsis;font-size:17px;font-weight:700;white-space:nowrap}
.lessons .bline .meta{display:flex;align-items:center;gap:10px;margin-left:auto;font-size:13px;color:var(--quiet);white-space:nowrap}
.lessons .bline .meta span{display:inline-flex;align-items:center;gap:3px}
.lessons .bline .meta svg.i{width:14px;height:14px}
.lessons .bline .meta b{color:var(--ink)}
.lessons .bline .ask{margin-left:6px}
/* the wide steps, under the line; a commission step is a square */
.lessons .sline{padding:6px 24px 12px;background:var(--top)}
.lessons .sline .steps{margin-top:0}
.lessons .steps li.cm i{border-radius:3px}
.lessons .steps li b{white-space:nowrap}
.lessons .steps li small{font-size:11px;font-weight:400;color:var(--quiet);white-space:nowrap}
.lessons .steps li small.owed{color:var(--go-ink)}
.lessons .steps li small.owe{color:var(--warm-ink)}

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
.lessons .vst small.owe{color:var(--warm-ink)}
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
.lessons .needs{padding:10px 14px;border-radius:10px;background:var(--warm-row);color:var(--warm-ink);font-size:14px;overflow-wrap:anywhere}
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
/* the facts' lessons: dot, date, time; a tap opens it on the Lessons tab */
.lessons .lrw{position:relative;display:grid;grid-template-columns:minmax(0,1fr) 32px;column-gap:10px;align-items:center;border-bottom:1px solid var(--line)}
.lessons .lrw:last-child{border-bottom:0}
.lessons .lr{display:grid;grid-template-columns:9px minmax(0,1fr) auto;column-gap:10px;align-items:center;width:100%;min-height:36px;padding:6px 0;border:0;background:transparent;font-size:12.5px;text-align:left}
.lessons .calb{display:grid;place-items:center;width:32px;height:32px;padding:0;border-radius:8px;border:1px solid var(--edge);background:transparent}
.lessons .calb svg.i{width:16px;height:16px}
.lessons .calb.on{background:var(--raised);border-color:var(--raised)}
.lessons .calm{position:absolute;top:100%;right:0;z-index:4;width:min(260px,100%);padding:8px;border-radius:10px;background:var(--raised);box-shadow:0 10px 28px #0008}
.lessons .calm .lab{display:none}
.lessons .calm .calrow{flex-direction:column}
.lessons .calm .calrow .b{flex:none}
.lessons .lr b{font-weight:600;white-space:nowrap}
.lessons .lr .tm{color:var(--quiet);text-align:right;white-space:nowrap}
.lessons .lr:hover b{text-decoration:underline}
.lessons .lr .who{grid-column:2/4;grid-row:2;font-size:11.5px;color:var(--quiet);overflow-wrap:anywhere}
.lessons .pick{color:var(--ink);font-weight:600;text-decoration:underline dotted;text-underline-offset:3px}

/* a lesson card: one row closed; open, its parts stacked */
.lessons .lc{overflow:hidden;scroll-margin-top:8px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.lessons .lc.open{border-color:color-mix(in srgb,var(--go) 55%,transparent)}
.lessons .lch{position:relative;display:grid;grid-template-columns:11px auto minmax(0,1fr) auto auto;align-items:center;column-gap:9px;width:100%;min-height:44px;padding:8px 12px;border:0;background:transparent;font-size:13.5px;text-align:left}
.lessons .lch:hover{background:var(--hover)}
.lessons .lch b{white-space:nowrap}
.lessons .lc .sd{flex:none;width:11px;height:11px;border-radius:50%;background:var(--sky-ink)}
.lessons .lch .tm{overflow:hidden;text-overflow:ellipsis;color:var(--quiet);text-align:center;white-space:nowrap}
.lessons .lch .pp{display:flex;color:var(--quiet)}
.lessons .lch .pp svg.i{width:13px;height:13px;margin-right:-2px}
/* the status dot keeps its meaning: gray requested, amber offered, blue booked, teal done, green paid, red cancelled */
.lessons .sd[data-st=requested]{background:#a1a1aa}
.lessons .sd[data-st=offered]{background:#f59e0b}
.lessons .sd[data-st=booked]{background:#3b82f6}
.lessons .sd[data-st=done]{background:#14b8a6}
.lessons .sd[data-st=paid]{background:#22c55e}
.lessons .sd[data-st=cancelled]{background:#ef4444}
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
/* a typed price is the one amber thing on the card: its amount and its box */
.lessons .price.own .amt{color:var(--warm-ink)}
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
.lessons .pin.own{border-color:var(--warm-ink);color:var(--warm-ink)}
.lessons .pin.own>span{color:inherit}
.lessons .perr{max-width:160px;margin-top:4px;font-size:12px;color:var(--err-ink);text-align:right}
.lessons .mp .inp{flex:1;min-width:0;min-height:36px}
/* who teaches, under the price: lime when they owe you, orange when you owe them */
.lessons .cl{margin-top:8px;padding:8px 6px 8px 10px;border-radius:9px;font-size:12.5px}
.lessons .cl.to{background:var(--go-row);color:var(--go-row-ink)}
.lessons .cl.from{background:var(--warm-row);color:var(--warm-ink)}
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
.lessons .ced>.b.go{margin-top:8px}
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
.lessons .hu p.huwarn{padding:8px 10px;border-radius:9px;background:var(--warm-row);color:var(--warm-ink)}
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
.lessons .phi{padding:2px 16px 16px}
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
.lessons .band{padding:18px 16px 22px}
.lessons .autoc{margin:0 16px 14px}
.lessons .notes li{flex-direction:column}
.lessons .tabp{padding:14px 12px 28px}
.lessons .comm{padding:14px 12px 28px}
.lessons .comm button.kv,.lessons .settled>summary{min-height:44px}
.lessons .comm .pin{min-height:44px;font-size:16px}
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
@media (prefers-reduced-motion:reduce){.lessons *{transition:none!important;animation:none!important}}
`;
