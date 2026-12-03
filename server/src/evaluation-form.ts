import { answerText, fieldApplies, type EvaluationField } from "./training-evaluation.js";

const esc = (v: string) => v.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const star = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.8 6.3.9-4.6 4.4 1.1 6.3L12 17.2l-5.6 3 1.1-6.3L2.9 9.5l6.3-.9z"/></svg>';

/** Splits "2. Was the course…" into a question number and its text. */
function splitLabel(label: string) {
  const match = /^((?:[A-D]\.)?(?:[IV]+\.)?\d+\.|[A-D]\.)\s+(.*)$/.exec(label);
  return match ? { num: match[1].replace(/\.$/, ""), text: match[2] } : { num: "", text: label };
}
const heading = (label: string) => { const { num, text } = splitLabel(label); return `${num ? `<span class="q-num">${esc(num)}</span>` : ""}<span class="q-text">${esc(text)}</span>`; };

/** Data attributes that tie a follow-up to the answer it depends on. */
function condition(field: EvaluationField, data: Record<string, string>) {
  if (!field.showIf) return "";
  return ` data-show-key="${esc(field.showIf.key)}" data-show-values="${esc(field.showIf.values.join("|"))}"${fieldApplies(field, data) ? "" : " hidden"}`;
}

export function renderQuestion(field: EvaluationField, data: Record<string, string>) {
  const name = `eval_${field.key}`, id = `q-${field.key}`, saved = data[field.key] || "";
  const wrap = `class="q${field.showIf ? " q-follow" : ""}" data-field="${esc(field.key)}"${field.optional ? "" : " data-required"}${condition(field, data)}`;
  const optional = field.optional ? ' <span class="q-optional">Optional</span>' : "";
  if (field.kind === "yesno") return `<fieldset ${wrap}><legend>${heading(field.label)}</legend><div class="choice-pair">${field.options!.map(o => `<label class="choice"><input type="radio" name="${name}" value="${esc(o)}"${saved === o ? " checked" : ""}><span>${esc(o)}</span></label>`).join("")}</div></fieldset>`;
  if (field.kind === "rating") {
    const scale = field.scale!;
    return `<fieldset ${wrap}><legend>${heading(field.label)}</legend><div class="rating" data-scale="${esc(JSON.stringify(scale))}"><div class="stars">${field.options!.map((o, i) => `<label class="star"><input type="radio" name="${name}" value="${o}"${saved === o ? " checked" : ""}><span class="visually-hidden">${o} — ${esc(scale[i])}</span>${star}</label>`).join("")}</div><span class="rating-caption" aria-hidden="true">${saved ? esc(scale[Number(saved) - 1]) : `1 is ${esc(scale[0].toLowerCase())}, 4 is ${esc(scale[3].toLowerCase())}`}</span></div></fieldset>`;
  }
  if (field.multiple) return `<fieldset ${wrap}><legend>${heading(field.label)}</legend><div class="chips">${field.options!.map(o => `<label class="chip"><input type="checkbox" name="${name}" value="${esc(o)}"${saved.split(" | ").includes(o) ? " checked" : ""}${o.startsWith("No ") ? " data-exclusive" : ""}><span>${esc(o)}</span></label>`).join("")}</div></fieldset>`;
  let control: string;
  if (field.kind === "person") control = `<div class="combo"><input id="${id}" name="${name}" value="${esc(saved)}" maxlength="200" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"><ul class="combo-list" id="${id}-list" role="listbox" hidden></ul></div><span class="field-hint">Start typing to pick from the employee list, or type any name.</span>`;
  else if (field.kind === "date") control = `<input id="${id}" type="date" name="${name}" value="${esc(saved)}" max="${new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)}">`;
  else if (field.kind === "line") control = `<input id="${id}" name="${name}" value="${esc(saved)}" maxlength="500">`;
  else control = `<textarea id="${id}" name="${name}" maxlength="20000" rows="3">${esc(saved)}</textarea>`;
  return `<div ${wrap}><label for="${id}">${heading(field.label)}${optional}</label>${control}</div>`;
}

/** A free-text question that is stored outside the evaluation object (learning, application). */
export const renderTextQuestion = (name: string, label: string, value: string | null, required = true) =>
  `<div class="q" data-field="${name}"${required ? " data-required" : ""}><label for="q-${name}">${heading(label)}${required ? "" : ' <span class="q-optional">Optional</span>'}</label><textarea id="q-${name}" name="${name}" maxlength="${name === "notes" ? 50000 : 20000}" rows="4">${esc(value || "")}</textarea></div>`;

/** Read-only answers, for the submitted state and the superior's review page. `after` slots free-text answers in after a field. */
export function renderAnswerList(fields: EvaluationField[], value: unknown, after: Record<string, Array<[string, string | null]>> = {}, trailing: Array<[string, string | null]> = []) {
  const data = (value || {}) as Record<string, string>;
  const long = ([label, text]: [string, string | null]) => { const { num, text: q } = splitLabel(label); return `<div><dt>${num ? `<span class="q-num">${esc(num)}</span>` : ""}${esc(q)}</dt><dd class="answer-long">${esc(text?.trim() || "Not entered")}</dd></div>`; };
  const item = (f: EvaluationField) => { const { num, text } = splitLabel(f.label); const rating = f.kind === "rating" && data[f.key]; return `<div><dt>${num ? `<span class="q-num">${esc(num)}</span>` : ""}${esc(text)}</dt><dd${f.kind ? "" : ' class="answer-long"'}>${rating ? `<span class="answer-stars" aria-hidden="true">${[1, 2, 3, 4].map(n => `<i class="${n <= Number(data[f.key]) ? "on" : ""}"></i>`).join("")}</span>` : ""}${esc(answerText(f, data[f.key]))}</dd></div>`; };
  return `<dl class="answer-list">${fields.map(f => (fieldApplies(f, data) ? item(f) : "") + (after[f.key] || []).map(long).join("")).join("")}${trailing.filter(([, v]) => v?.trim()).map(long).join("")}</dl>`;
}

export function renderAttachments(files: Array<{ name: string }>) {
  return `<div class="q q-files"><span class="q-label"><span class="q-text">Attachments</span> <span class="q-optional">Optional</span></span><p class="field-hint">Up to 3 files, 2 MB each. PDF, Word, text, PNG or JPEG.</p><ul class="file-list" data-file-list>${files.map((f, i) => `<li data-saved="${i}"><span>${esc(f.name)}</span><button type="button" class="file-remove" data-remove-saved="${i}" aria-label="Remove ${esc(f.name)}">Remove</button></li>`).join("")}</ul><label class="file-add"><input type="file" name="files" multiple accept=".pdf,.docx,.txt,.png,.jpg,.jpeg"><span>Add files</span></label><script type="application/json" id="saved-files">${JSON.stringify(files).replace(/</g, "\\u003c")}</script></div>`;
}

export const actionBar = (submitLabel: string) =>
  `<div class="eval-bar"><div class="eval-progress" aria-live="polite"><span class="eval-meter"><i data-progress-bar></i></span><span data-progress-text></span></div><div class="eval-actions"><button type="submit" value="draft" class="button-quiet">Save draft</button><button type="submit" value="submit">${esc(submitLabel)}</button></div></div>`;

// Runs on the participant and superior forms. Plain script: these pages are server-rendered.
export const evaluationScript = String.raw`(() => {
const form = document.querySelector('form.eval-form');
if (!form) return;
const output = document.querySelector('#message');
const say = (text, state) => { output.textContent = text; if (state) output.dataset.state = state; else delete output.dataset.state; };
const values = () => { const data = new FormData(form), out = {}; for (const key of new Set(data.keys())) if (key.startsWith('eval_')) out[key.slice(5)] = data.getAll(key).join(' | '); return out; };

// Follow-up questions open under the answer they depend on.
function applyConditions() {
  const data = values();
  for (const block of form.querySelectorAll('[data-show-key]')) {
    const show = block.dataset.showValues.split('|').some(v => (data[block.dataset.showKey] || '').split(' | ').includes(v));
    if (show === !block.hidden) continue;
    block.hidden = !show;
    block.querySelectorAll('input,textarea,select').forEach(el => { el.disabled = !show; });
    if (show) { block.classList.add('is-new'); setTimeout(() => block.classList.remove('is-new'), 400); }
  }
}
form.querySelectorAll('[data-show-key][hidden]').forEach(block => block.querySelectorAll('input,textarea,select').forEach(el => { el.disabled = true; }));

// Star ratings: fill up to the chosen (or hovered) star and name the level.
for (const rating of form.querySelectorAll('.rating')) {
  const scale = JSON.parse(rating.dataset.scale), stars = [...rating.querySelectorAll('.star')], caption = rating.querySelector('.rating-caption'), initial = caption.textContent;
  const paint = n => { stars.forEach((s, i) => s.classList.toggle('on', i < n)); caption.textContent = n ? n + ' — ' + scale[n - 1] : initial; caption.classList.toggle('chosen', !!n); };
  const chosen = () => Number(rating.querySelector('input:checked')?.value || 0);
  stars.forEach((s, i) => { s.addEventListener('mouseenter', () => paint(i + 1)); });
  rating.addEventListener('mouseleave', () => paint(chosen()));
  rating.addEventListener('change', () => paint(chosen()));
  paint(chosen());
}

// "No improvements observed" cannot be combined with other areas.
form.addEventListener('change', e => {
  const box = e.target;
  if (box.type !== 'checkbox' || !box.checked) return;
  const group = form.querySelectorAll('input[type=checkbox][name="' + box.name + '"]');
  group.forEach(other => { if (other !== box && (box.hasAttribute('data-exclusive') || other.hasAttribute('data-exclusive'))) other.checked = false; });
});

// Progress counts the questions currently asked.
function answered(block) {
  const fields = [...block.querySelectorAll('input:not([type=file]),textarea')];
  return fields.some(el => (el.type === 'radio' || el.type === 'checkbox') ? el.checked : el.value.trim());
}
function progress() {
  const asked = [...form.querySelectorAll('.q[data-required]')].filter(b => !b.hidden);
  const done = asked.filter(answered).length;
  form.querySelector('[data-progress-text]').textContent = done === asked.length ? 'All questions answered' : done + ' of ' + asked.length + ' answered';
  form.querySelector('[data-progress-bar]').style.width = (asked.length ? done / asked.length * 100 : 0) + '%';
  asked.forEach(b => { if (answered(b)) b.classList.remove('is-missing'); });
}
form.addEventListener('input', () => { applyConditions(); progress(); });
form.addEventListener('change', () => { applyConditions(); progress(); });
applyConditions(); progress();

// Name search: suggestions from the employee list, free text still allowed.
for (const input of form.querySelectorAll('input[role=combobox]')) {
  const list = document.getElementById(input.getAttribute('aria-controls'));
  let items = [], active = -1, timer, request = 0;
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const highlight = i => { active = i; [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i))); if (i >= 0) input.setAttribute('aria-activedescendant', list.children[i].id); };
  const choose = i => { input.value = items[i].name; close(); input.dispatchEvent(new Event('input', { bubbles: true })); };
  const render = () => {
    list.replaceChildren(...items.map((p, i) => { const li = document.createElement('li'); li.id = list.id + '-' + i; li.setAttribute('role', 'option'); li.innerHTML = '<strong></strong><small></small>'; li.firstChild.textContent = p.name; li.lastChild.textContent = p.detail; li.addEventListener('mousedown', e => { e.preventDefault(); choose(i); }); return li; }));
    list.hidden = !items.length; input.setAttribute('aria-expanded', String(!!items.length)); active = -1;
  };
  input.addEventListener('input', e => {
    if (!e.isTrusted) return;
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { items = []; render(); return; }
    timer = setTimeout(async () => {
      const mine = ++request;
      try { const r = await fetch(location.pathname + '/people?q=' + encodeURIComponent(q)); const people = r.ok ? await r.json() : []; if (mine === request) { items = people; render(); } } catch { /* free text still works */ }
    }, 180);
  });
  input.addEventListener('keydown', e => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight((active + 1) % items.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight((active - 1 + items.length) % items.length); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
    else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', close);
}

// Attachments: saved files can be removed; new ones are listed before saving.
const savedNode = document.querySelector('#saved-files');
let saved = JSON.parse(savedNode?.textContent || '[]');
const fileInput = form.querySelector('input[type=file]');
const fileList = form.querySelector('[data-file-list]');
function renderFiles() {
  if (!fileList) return;
  const rows = saved.map((f, i) => '<li><span></span><button type="button" class="file-remove" data-remove-saved="' + i + '">Remove</button></li>');
  const fresh = [...(fileInput?.files || [])].map(() => '<li class="is-new-file"><span></span><small>Saved when you save or submit</small></li>');
  fileList.innerHTML = rows.concat(fresh).join('');
  const names = saved.map(f => f.name).concat([...(fileInput?.files || [])].map(f => f.name));
  fileList.querySelectorAll('li > span').forEach((span, i) => { span.textContent = names[i]; });
}
fileList?.addEventListener('click', e => { const i = e.target.dataset?.removeSaved; if (i === undefined) return; saved.splice(Number(i), 1); renderFiles(); });
fileInput?.addEventListener('change', renderFiles);

const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const pause = ms => new Promise(resolve => setTimeout(resolve, reduceMotion ? 0 : ms));
async function collect(submit) {
  const raw = new FormData(form), data = {};
  for (const key of ['learning', 'application', 'feedback', 'notes']) if (raw.has(key)) data[key] = raw.get(key);
  if (fileInput) {
    const attachments = saved.slice(), files = [...fileInput.files];
    if (attachments.length + files.length > 3) throw Error('Attach up to three files.');
    for (const file of files) {
      if (file.size > 2000000) throw Error(file.name + ' is larger than 2 MB.');
      attachments.push({ name: file.name, data: await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsDataURL(file); }) });
    }
    data.attachments = attachments;
  }
  data.evaluation = values();
  data.submit = submit;
  return data;
}

// Optimistic: a draft shows as saved at once and the page stays put; a submission
// shows as received at once. Either is rolled back with the reason if the save fails.
let saving = false;
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (saving) return;
  const button = event.submitter || form.querySelector('button[value=draft]'), submit = button.value === 'submit', label = button.textContent;
  if (submit) {
    const missing = [...form.querySelectorAll('.q[data-required]')].filter(b => !b.hidden && !answered(b));
    missing.forEach(b => b.classList.add('is-missing'));
    if (missing.length) { say('Answer the ' + (missing.length === 1 ? 'highlighted question' : missing.length + ' highlighted questions') + ' before submitting. You can save a draft at any time.', 'error'); missing[0].scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' }); missing[0].querySelector('input,textarea')?.focus({ preventScroll: true }); return; }
  }
  let data;
  try { data = await collect(submit); } catch (e) { say(e.message || 'Check the attached files and try again.', 'error'); return; }
  saving = true;
  const buttons = [...form.querySelectorAll('button[type=submit]')];
  buttons.forEach(b => { b.disabled = true; });
  button.dataset.state = 'done'; button.textContent = submit ? 'Submitted' : 'Draft saved';
  let receipt = null;
  if (submit) {
    say('');
    receipt = document.createElement('div');
    receipt.className = 'eval-done eval-done-live'; receipt.setAttribute('role', 'status'); receipt.tabIndex = -1;
    receipt.innerHTML = '<span class="eval-done-mark" aria-hidden="true"></span><div><h2></h2><p></p></div>';
    receipt.querySelector('h2').textContent = 'Evaluation submitted. Thank you!';
    receipt.querySelector('p').textContent = 'Saving your answers to HR…';
  } else say('Draft saved. Open the same link any time to carry on.', 'success');
  const request = fetch(location.pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })
    .then(async response => { const result = await response.json().catch(() => ({})); if (!response.ok) throw Error(result.message || 'Could not save.'); return result; });
  if (receipt) {
    await pause(320);
    form.classList.add('is-leaving');
    await pause(240);
    form.hidden = true; form.before(receipt);
    receipt.focus({ preventScroll: true }); receipt.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }
  try {
    const result = await request;
    if (fileInput) { saved = data.attachments || saved; fileInput.value = ''; renderFiles(); }
    if (receipt) {
      receipt.querySelector('p').textContent = (result.message || 'Received.') + ' Opening your answers…';
      await pause(1100);
      location.replace(location.pathname);
      return;
    }
    setTimeout(() => { if (button.dataset.state === 'done') { delete button.dataset.state; button.textContent = label; } }, 1800);
  } catch (e) {
    if (receipt) { receipt.remove(); form.hidden = false; form.classList.remove('is-leaving'); }
    delete button.dataset.state; button.textContent = label;
    say((e && e.message) || 'Could not save. Check your connection and try again.', 'error');
    output.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  } finally {
    saving = false;
    buttons.forEach(b => { b.disabled = false; });
  }
});
})();`;
