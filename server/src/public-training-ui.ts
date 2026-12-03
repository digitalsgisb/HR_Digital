import {createHash} from "node:crypto";
import {emailLogo} from "./email-template.js";
export const portalEscape=(value:string)=>value.replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]!);

/** The page header every public training page opens with: what it is, the training, when, and one line of guidance. */
export function portalHead({ref,title,course="",when="",lead="",status}:{ref:string;title:string;course?:string;when?:string;lead?:string;status?:["open"|"waiting"|"done",string]}){
 return `<header class="portal-head"><p class="portal-ref">${portalEscape(ref)}</p><h1>${portalEscape(title)}</h1>${course||when||status?`<p class="portal-course">${status?`<span class="portal-status ${status[0]}">${portalEscape(status[1])}</span>`:""}${course?`<strong>${portalEscape(course)}</strong>`:""}${when?`<span>${portalEscape(when)}</span>`:""}</p>`:""}${lead?`<p class="portal-lead">${lead}</p>`:""}</header>`;
}
/** Key facts as a hairline grid. `variant` "portal-facts-stack" lists them in one column. */
export const portalFacts=(rows:Array<[string,string]>,variant="")=>`<dl class="portal-facts ${variant}">${rows.map(([label,value])=>`<div><dt>${portalEscape(label)}</dt><dd>${portalEscape(value)}</dd></div>`).join("")}</dl>`;

export function publicTrainingPage(content:string,{title="Training",section="Learning & development",script="/training/portal.js",variant="training"}={}){
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#17181a"><meta name="color-scheme" content="light"><title>${portalEscape(title)} · HR Digital</title><link rel="stylesheet" href="/training/portal.css?v=${publicTrainingStyleVersion}"></head><body class="${variant}-page"><header class="public-brand"><div><img src="data:image/png;base64,${emailLogo.toString("base64")}" alt="Sugihara Grand Industries"><span><strong>HR Digital</strong><small>${portalEscape(section)}</small></span></div></header><main class="portal-main">${content}</main><footer class="public-footer"><span>Sugihara Grand Industries Sdn. Bhd.</span><span>HR Digital</span></footer>${script?`<script src="${script}?v=${publicTrainingStyleVersion}" defer></script>`:""}</body></html>`;
}
// Same tokens as the HR Digital app (client/src/design-system.css), so staff see one product.
export const publicTrainingStyles=String.raw`
:root{--ink:#17181a;--ink-2:#3f3b3a;--muted:#6f6866;--subtle:#8f8784;--canvas:#f3f1ef;--panel:#fff;--soft:#f7f5f3;--line:#e5e0dd;--line-strong:#cfc8c4;--brand:#8d2027;--brand-soft:#f6eceb;--success:#157352;--success-soft:#e8f5ee;--warning:#9a6312;--warning-soft:#fff2d9;--danger:#b42318;--danger-soft:#fdeceb;--r-sm:8px;--r-md:12px;--r-lg:16px}
*{box-sizing:border-box}html{color-scheme:light}
body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.6 Inter,Aptos,"Segoe UI",system-ui,-apple-system,sans-serif;-webkit-text-size-adjust:100%}
.public-brand{background:var(--ink);color:#fff;border-bottom:3px solid var(--brand)}
.public-brand>div{max-width:1080px;margin:auto;padding:20px 28px;display:flex;align-items:center;justify-content:space-between;gap:24px}
.public-brand img{display:block;width:260px;max-width:60%;height:auto}
.public-brand span{border-left:1px solid #46474a;padding-left:22px}
.public-brand strong,.public-brand small{display:block}
.public-brand strong{font-size:19px;letter-spacing:-.3px}
.public-brand small{color:#b9b6b4;font-size:12.5px;margin-top:2px}
.portal-main{max-width:1080px;margin:0 auto;padding:36px 28px 18px}
.portal-head{margin:0 0 22px}
.portal-ref{font-size:13px;font-weight:600;color:var(--muted);margin:0 0 6px}
.portal-head h1{font-size:clamp(28px,4.2vw,38px);line-height:1.15;letter-spacing:-.025em;margin:0 0 12px;overflow-wrap:anywhere;max-width:28ch}
.portal-course{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;margin:0 0 12px;font-size:16px}
.portal-course strong{font-weight:700}.portal-course>span:not(.portal-status){color:var(--muted);font-size:14px}
.portal-status{display:inline-flex;align-items:center;gap:7px;padding:3px 11px;border-radius:999px;font-size:13px;font-weight:700}
.portal-status::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor}
.portal-status.open{color:var(--success);background:var(--success-soft)}
.portal-status.waiting{color:var(--warning);background:var(--warning-soft)}
.portal-status.done{color:var(--ink-2);background:var(--soft)}
.portal-lead{color:var(--muted);max-width:64ch;margin:0;font-size:15px}.portal-lead strong{color:var(--ink)}
.portal-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:0;margin:0 0 22px;background:var(--panel);border:1px solid var(--line);border-radius:var(--r-lg);overflow:hidden}
.portal-facts>div{padding:13px 18px;min-width:0;box-shadow:1px 0 0 var(--line),0 1px 0 var(--line)}
.portal-facts dt{font-size:12.5px;color:var(--muted);margin:0 0 2px}
.portal-facts dd{margin:0;font-size:14.5px;font-weight:650;overflow-wrap:anywhere}
.portal-facts-stack{grid-template-columns:minmax(0,1fr);margin:0}
.portal-columns{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr);gap:18px;align-items:start}
.portal-columns>div,.portal-columns>aside{display:grid;gap:18px;min-width:0}
.portal-card,.eval-section{background:var(--panel);border:1px solid var(--line);border-radius:var(--r-lg)}
.portal-card{padding:22px 24px}
.portal-card h2{font-size:18px;line-height:1.3;letter-spacing:-.01em;margin:0 0 8px}
.portal-card p{margin:8px 0;color:var(--ink-2);font-size:15px}
.portal-card>:last-child{margin-bottom:0}
.portal-card-ink{background:var(--ink);border-color:var(--ink);color:#fff}
.portal-card-ink h2{color:#fff}.portal-card-ink p{color:#c9c6c4}
.portal-card-ink .button{width:100%;margin:10px 0 0;background:#fff;color:var(--ink);border-color:#fff}
.portal-card-ink .button:hover{background:#ecebea}
.portal-card-wait{background:var(--warning-soft);border-color:#ecd9b4}
.portal-card-wait p{color:#5d4a26}
.portal-aside-note{margin:2px 4px 0;color:var(--muted);font-size:13px}
.portal-steps{list-style:none;padding:0;margin:14px 0 0;counter-reset:step;display:grid;gap:16px}
.portal-steps li{position:relative;padding-left:40px;counter-increment:step}
.portal-steps li::before{content:counter(step);position:absolute;left:0;top:0;width:26px;height:26px;border-radius:var(--r-sm);background:var(--brand-soft);color:var(--brand);display:flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:800}
.portal-steps strong{font-size:15px}
.portal-steps p{font-size:14px;margin:2px 0 0;color:var(--muted)}
.training-notes{white-space:pre-wrap;overflow-wrap:anywhere}
label{display:block;font-weight:650;margin:16px 0;font-size:14px}
input:not([type=checkbox]):not([type=file]):not([type=radio]),select,textarea{display:block;width:100%;margin-top:7px;padding:12px 13px;background:#fff;color:var(--ink);border:1px solid var(--line-strong);border-radius:10px;font:inherit;font-weight:400;max-width:100%;min-width:0}
input:focus,select:focus,textarea:focus{outline:3px solid #8d20271f;border-color:#a0676a}
textarea{min-height:110px;resize:vertical}
input[type=checkbox]{accent-color:var(--ink);width:18px;height:18px;flex:none}
.field-hint{display:block;font-size:12.5px;font-weight:400;color:var(--muted);margin-top:6px}
.consent{display:flex;gap:10px;align-items:flex-start;background:var(--soft);border:1px solid var(--line);padding:13px 14px;border-radius:var(--r-md);font-weight:500;font-size:14px;line-height:1.5}
.consent input{margin-top:1px}
button,a.button{display:inline-flex;align-items:center;justify-content:center;gap:10px;padding:13px 20px;background:var(--ink);color:#fff;border:1px solid var(--ink);border-radius:10px;font:inherit;font-size:15px;font-weight:700;line-height:1.4;text-decoration:none;cursor:pointer;margin:8px 8px 8px 0;transition:background .18s}
button:hover,a.button:hover{background:#34363a}
button:focus-visible,a.button:focus-visible{outline:3px solid #8d202759;outline-offset:2px}
button:disabled{opacity:.55;cursor:wait}
.attendance-submit{width:100%;margin:4px 0 0}
.attendance-submit{position:relative;overflow:hidden;transition:background .25s,border-color .25s,transform .12s}
.attendance-submit:active:not(:disabled){transform:scale(.98)}
.attendance-submit[data-state=done],.attendance-submit[data-state=done]:disabled{background:var(--success);border-color:var(--success);opacity:1;cursor:default}
.attendance-submit[data-state=done]::before{content:"";width:18px;height:18px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 4 4L19 6'/%3E%3C/svg%3E") center/18px no-repeat;animation:check-pop .32s cubic-bezier(.3,1.6,.5,1)}
@keyframes check-pop{from{transform:scale(0);opacity:0}to{transform:scale(1);opacity:1}}
@keyframes receipt-in{from{transform:translateY(6px);opacity:0}to{transform:none;opacity:1}}
@keyframes saving{0%,100%{opacity:.45}50%{opacity:.9}}
.attendance-form-card #message[data-state=success]{animation:receipt-in .3s ease-out}
.attendance-form-card #message[data-state=success]::before{animation:check-pop .4s cubic-bezier(.3,1.6,.5,1)}
#message[data-pending]::after{content:"Saving to HR records…";display:block;font-size:13px;margin-top:4px;animation:saving 1.2s ease-in-out infinite}
@media(prefers-reduced-motion:reduce){.attendance-submit,.attendance-submit::before,#message,#message::before,#message::after{animation:none!important}}
.id-lookup{margin:16px 0}
.id-field{position:relative}
.id-lookup>label{margin:0}
.id-lookup input{font-variant-numeric:tabular-nums;letter-spacing:.02em}
.id-suggestions{position:absolute;z-index:5;left:0;right:0;top:100%;list-style:none;margin:6px 0 0;padding:6px;max-height:288px;overflow:auto;background:#fff;border:1px solid var(--line-strong);border-radius:12px;box-shadow:0 14px 32px -18px #1c1d2066}
.id-suggestions[hidden]{display:none}
.id-suggestions{transform-origin:top center}
.id-suggestions[data-motion=opening]{animation:list-open .22s cubic-bezier(.2,.9,.25,1)}
.id-suggestions[data-motion=opening] li{animation:option-in .32s cubic-bezier(.2,.9,.25,1) both;animation-delay:calc(var(--i,0)*45ms + 40ms)}
.id-suggestions[data-motion=closing]{animation:list-close .14s ease-in forwards;pointer-events:none}
.id-suggestions li{transition:background .15s,box-shadow .15s}
@keyframes list-open{from{opacity:0;transform:translateY(-6px) scaleY(.96)}to{opacity:1;transform:none}}
@keyframes option-in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}
@keyframes list-close{to{opacity:0;transform:translateY(-4px) scaleY(.98)}}
@media(prefers-reduced-motion:reduce){.id-suggestions,.id-suggestions li{animation:none!important;transition:none!important}}
.id-suggestions li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:12px;padding:11px 12px;border-radius:8px;cursor:pointer;box-shadow:inset 3px 0 0 transparent}
.id-suggestions li:hover,.id-suggestions li[aria-selected=true]{background:var(--brand-soft);box-shadow:inset 3px 0 0 var(--brand)}
.id-suggestion-id{font-variant-numeric:tabular-nums;font-size:13px;color:var(--muted);min-width:7ch}
.id-suggestion-name{font-weight:650;font-size:15px;color:var(--ink);overflow-wrap:anywhere}
.id-suggestion-done{font-size:12px;font-weight:650;color:var(--success);background:var(--success-soft);padding:3px 8px;border-radius:999px;white-space:nowrap}
.id-hint{margin:7px 0 0!important;font-size:12.5px!important;color:var(--muted)!important;min-height:1.5em}
.id-hint[data-state=found]{color:var(--success)!important;font-weight:650}
.id-hint[data-state=found]::before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--success);margin-right:7px;vertical-align:1px}
.id-hint[data-state=missing]{color:var(--danger)!important}
@media(max-width:760px){.id-suggestions li{grid-template-columns:minmax(0,1fr) auto;row-gap:2px}.id-suggestion-id{grid-row:2;grid-column:1}.id-suggestion-name{grid-row:1;grid-column:1}.id-suggestion-done{grid-row:1/3;grid-column:2}}
#message{white-space:pre-line;overflow-wrap:anywhere;outline:0}
#message:not(:empty){padding:16px 18px;border:1px solid var(--line);background:var(--soft);border-radius:var(--r-md);margin-top:16px;font-size:14.5px}
#message[data-state=error]{background:var(--danger-soft);color:var(--danger);border-color:#f3cfcb}
#message[data-state=success]{background:var(--success-soft);border-color:#c6e4d3;color:#0f5a3f;line-height:1.8;font-size:15px}
.attendance-form-card #message[data-state=success]::before{content:"";display:block;width:40px;height:40px;margin-bottom:10px;border-radius:50%;background:var(--success) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 4 4L19 6'/%3E%3C/svg%3E") center/20px no-repeat}
.attendance-form-card:has(form[hidden])>h2,.attendance-form-card:has(form[hidden])>p{display:none}
.public-footer{display:flex;justify-content:space-between;gap:12px;max-width:1080px;padding:20px 28px 30px;margin:auto;color:var(--subtle);font-size:12px}
.error-card{text-align:center;padding:40px 28px;max-width:620px;margin:20px auto}
.error-card h1{font-size:24px;margin:0 0 8px}
noscript{display:block;padding:14px;background:var(--danger-soft);border-radius:10px;margin-top:16px}
fieldset{border:1px solid var(--line);border-radius:var(--r-md);padding:18px;margin:20px 0}
legend{font-weight:650;font-size:14px}
@media(max-width:760px){.public-brand>div{padding:18px 20px}.public-brand img{width:220px;max-width:100%}.public-brand span{display:none}.portal-main{padding:24px 16px 12px}.portal-columns{grid-template-columns:minmax(0,1fr)}.portal-facts{grid-template-columns:repeat(2,minmax(0,1fr))}.portal-facts-stack{grid-template-columns:minmax(0,1fr)}.portal-card{padding:20px}.public-footer{padding:18px 20px 26px;flex-direction:column;gap:2px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
.visually-hidden{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.evaluation-page .portal-main{max-width:780px;padding-top:34px}
.eval-section{padding:8px 26px 10px;margin:0 0 16px}
.eval-section>h2{font-size:17px;letter-spacing:-.2px;margin:18px 0 0;padding-bottom:4px}.eval-section-note{font-size:13px!important;margin:2px 0 0!important;color:var(--muted)!important}
.eval-form fieldset.q{border-radius:0}.eval-form .q[hidden]{display:none}.eval-form .q{display:block;border:0;border-top:1px solid var(--line);padding:20px 0;margin:0;min-width:0}.eval-section>h2+.q,.eval-section-note+.q{border-top:0}
.eval-form .q>legend,.eval-form .q>label:not(.file-add),.q-label{display:flex;align-items:flex-start;gap:10px;font-size:15px;font-weight:650;line-height:1.45;margin:0 0 12px;padding:0}
.eval-form fieldset.q>legend{float:left;width:100%}.eval-form fieldset.q>legend+*{clear:both}
.q-num{flex:none;display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:26px;padding:0 6px;border-radius:8px;background:var(--brand-soft);color:var(--brand);font-size:12.5px;font-weight:800;margin-top:-1px}
.q-text{flex:1}.q-optional{flex:none;font-size:12px;font-weight:500;color:var(--muted);margin-left:auto;padding-top:2px}
.eval-form .q input:not([type=radio]):not([type=checkbox]):not([type=file]),.eval-form .q textarea{margin-top:0}
.eval-form .q textarea{min-height:96px}
.eval-form .choice input[type=radio],.eval-form .star input[type=radio],.eval-form .chip input[type=checkbox],.file-add input[type=file]{position:absolute;opacity:0;width:1px;height:1px;margin:0;padding:0;border:0;pointer-events:none}
.choice-pair{display:grid;grid-template-columns:repeat(2,minmax(0,150px));gap:10px}
.eval-form .choice{margin:0;font-weight:400;position:relative}
.choice span{display:flex;align-items:center;justify-content:center;gap:8px;height:48px;border:1.5px solid var(--line-strong);border-radius:12px;font-weight:650;cursor:pointer;transition:background .15s,border-color .15s,color .15s;user-select:none}
.choice span::before{content:"";width:16px;height:16px;border-radius:50%;border:1.5px solid #b9b1a9;background:#fff;transition:inherit;flex:none}
.choice:hover span{border-color:#b9b1a9}
.choice input:checked+span{background:var(--ink);border-color:var(--ink);color:#fff}.choice input:checked+span::before{border:5px solid #fff;background:var(--ink)}
.choice input:focus-visible+span,.chip input:focus-visible+span{outline:3px solid #8d202740;outline-offset:2px}
.rating{display:flex;align-items:center;flex-wrap:wrap;gap:6px 18px}
.stars{display:flex;gap:4px}
.eval-form .star{margin:0;position:relative;cursor:pointer;line-height:0;padding:2px;border-radius:10px}
.star svg{width:40px;height:40px;fill:#fff;stroke:#c3bab1;stroke-width:1.4;stroke-linejoin:round;transition:fill .12s,stroke .12s,transform .12s}
.star.on svg{fill:var(--brand);stroke:var(--brand)}.star:hover svg{transform:scale(1.08)}
.star:has(input:focus-visible){outline:3px solid #8d202740}
.rating-caption{font-size:14px;color:var(--muted);min-height:22px}.rating-caption.chosen{color:var(--ink);font-weight:650}
.chips{display:flex;flex-wrap:wrap;gap:8px}.eval-form .chip{margin:0;font-weight:400;position:relative}
.chip span{display:inline-flex;align-items:center;min-height:40px;padding:0 15px;border:1.5px solid var(--line-strong);border-radius:999px;font-size:14px;cursor:pointer;transition:background .15s,border-color .15s}
.chip input:checked+span{background:var(--ink);border-color:var(--ink);color:#fff}
.eval-form .q-follow{margin-left:13px;padding:4px 0 20px 22px;border-top:0;border-left:2px solid #ead7d6;margin-top:-6px}
.eval-form .q-follow>label,.eval-form .q-follow>legend{font-size:14px;color:var(--ink-2)}
.q-follow.is-new{animation:follow-in .3s ease-out}@keyframes follow-in{from{opacity:0;transform:translateY(-6px)}}
.eval-form .q.is-missing>legend,.eval-form .q.is-missing>label{color:var(--brand)}
.eval-form .q.is-missing{border-left:3px solid var(--brand);padding-left:14px;margin-left:-17px}.eval-form .q-follow.is-missing{margin-left:12px;padding-left:22px}
.combo{position:relative}
.combo-list{position:absolute;z-index:20;left:0;right:0;top:calc(100% + 6px);margin:0;padding:6px;list-style:none;background:#fff;border:1px solid var(--line-strong);border-radius:12px;box-shadow:0 14px 34px #1d140a1f;max-height:290px;overflow:auto}
.combo-list li{display:flex;justify-content:space-between;gap:12px;align-items:baseline;padding:10px 12px;border-radius:8px;cursor:pointer}
.combo-list li small{color:var(--muted);font-size:12px;text-align:right}
.combo-list li:hover,.combo-list li[aria-selected=true]{background:var(--canvas)}
.q-files .field-hint{margin:0 0 12px}.q-label{float:none;margin-bottom:4px}
.file-list{list-style:none;margin:0 0 10px;padding:0;display:grid;gap:8px}.file-list:empty{display:none}
.file-list li{display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--soft);border-radius:10px;padding:9px 10px 9px 14px;font-size:14px;overflow-wrap:anywhere}
.file-list li small{color:var(--muted);font-size:12px;flex:none}
.eval-form .file-remove{margin:0;padding:6px 12px;background:transparent;color:var(--brand);border:0;font-size:13px}.eval-form .file-remove:hover{background:var(--brand-soft)}
.eval-form .file-add{display:inline-flex;margin:0;position:relative}
.file-add span{display:inline-flex;align-items:center;height:42px;padding:0 16px;border:1.5px dashed #c9c1b8;border-radius:10px;font-weight:650;font-size:14px;cursor:pointer}
.file-add:hover span{border-color:var(--brand);color:var(--brand)}.file-add:has(input:focus-visible) span{outline:3px solid #8d202740}
.eval-bar{position:sticky;bottom:0;z-index:10;display:flex;align-items:center;justify-content:space-between;gap:16px;margin:0 -10px;padding:14px 10px calc(14px + env(safe-area-inset-bottom));background:#f3f1efeb;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);border-top:1px solid var(--line)}
.eval-progress{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--muted);min-width:0}
.eval-meter{flex:none;width:96px;height:6px;border-radius:9px;background:var(--line);overflow:hidden}.eval-meter i{display:block;height:100%;width:0;background:var(--brand);transition:width .25s}
.eval-actions{display:flex;gap:8px;flex:none}.eval-actions button{margin:0}
.eval-form .button-quiet{background:#fff;color:var(--ink);border-color:#d6d0c9}.eval-form .button-quiet:hover{background:var(--soft)}
.eval-form #message:not(:empty){margin:0 0 14px}
.eval-done{display:flex;gap:16px;align-items:flex-start;background:#e9f6ef;border:1px solid #c6e4d3;border-radius:16px;padding:20px 22px;margin:0 0 16px}
.eval-done h2{font-size:18px;margin:0 0 4px;color:#155d43}.eval-done p{margin:0!important;color:#245f48!important}
.eval-done-mark{flex:none;width:36px;height:36px;border-radius:50%;background:#175f45;position:relative}.eval-done-mark::after{content:"";position:absolute;left:13px;top:8px;width:8px;height:15px;border:solid #fff;border-width:0 3px 3px 0;transform:rotate(45deg)}
.eval-wait{background:#fff8eb;border:1px solid #ead8b7;border-radius:16px;padding:18px 22px;color:#6b5320!important}
.answer-list{margin:6px 0 10px;display:grid}.answer-list>div{padding:14px 0;border-top:1px solid var(--line)}.answer-list>div:first-child{border-top:0}
.answer-list dt{display:flex;gap:10px;align-items:flex-start;font-size:14px;font-weight:650;color:var(--ink-2);margin:0 0 6px}
.answer-list dd{margin:0 0 0 36px;font-size:15px;color:var(--ink);display:flex;align-items:center;gap:10px;flex-wrap:wrap}.answer-list dd.answer-long{display:block;white-space:pre-wrap;overflow-wrap:anywhere}
.answer-list dt:not(:has(.q-num))+dd{margin-left:0}
.answer-stars{display:inline-flex;gap:3px}.answer-stars i{width:10px;height:10px;border-radius:50%;border:1.5px solid #c3bab1}.answer-stars i.on{background:var(--brand);border-color:var(--brand)}
details.eval-section>summary{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;padding:18px 0 14px}
details.eval-section>summary::-webkit-details-marker{display:none}details.eval-section>summary h2{font-size:17px;margin:0}
details.eval-section>summary::after{content:"Show";font-size:13px;font-weight:650;color:var(--brand)}details.eval-section[open]>summary::after{content:"Hide"}
@media(max-width:760px){.eval-record{grid-template-columns:repeat(2,minmax(0,1fr))}.eval-section{padding:4px 18px 6px;border-radius:16px}.choice-pair{grid-template-columns:repeat(2,minmax(0,1fr))}.star svg{width:44px;height:44px}.eval-bar{flex-direction:column;align-items:stretch;gap:10px}.eval-actions{display:grid;grid-template-columns:1fr 1.4fr}.eval-actions button{padding:13px 10px}.eval-form .q-follow{margin-left:6px;padding-left:16px}.answer-list dd{margin-left:0}}
.eval-preview{border:0;padding:0;margin:0;min-width:0}
.eval-meter i{transition:width .5s cubic-bezier(.2,.8,.2,1),background-color .3s}
.eval-actions button{position:relative;transition:background-color .22s,border-color .22s,color .22s,transform .12s}
.eval-actions button:active:not(:disabled){transform:scale(.97)}
.eval-actions button[data-state=done],.eval-actions button[data-state=done]:disabled{background:var(--success);border-color:var(--success);color:#fff;opacity:1;cursor:default}
.eval-actions button[data-state=done]::before{content:"";width:16px;height:16px;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m5 12 4 4L19 6'/%3E%3C/svg%3E") center/16px no-repeat;animation:check-pop .32s cubic-bezier(.3,1.6,.5,1)}
.eval-form #message:not(:empty){animation:eval-message-in .28s cubic-bezier(.2,.8,.2,1)}
.eval-form{transition:opacity .24s ease,transform .24s ease}
.eval-form.is-leaving{opacity:0;transform:translateY(10px)}
.eval-done-live{animation:receipt-in .38s cubic-bezier(.2,.8,.2,1)}
.eval-done-live .eval-done-mark{animation:check-pop .45s .08s cubic-bezier(.3,1.6,.5,1) both}
.eval-done-live:focus{outline:0}
.eval-form .q{transition:border-color .25s,padding .25s,margin .25s}
@keyframes eval-message-in{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.q-follow.is-new{animation:none}.eval-actions button,.eval-actions button::before,.eval-form,.eval-form #message,.eval-done-live,.eval-done-live .eval-done-mark,.eval-meter i,.eval-form .q{animation:none!important;transition:none!important}}`;

export const publicTrainingStyleVersion=createHash("sha256").update(publicTrainingStyles).digest("hex").slice(0,12);
