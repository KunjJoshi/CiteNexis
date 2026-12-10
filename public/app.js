import { buildSegments, highlightOf, SEVERITY } from './segments.js';
import { initTour } from './tour.js';
import { buildReport } from './report.js';

const $ = (sel) => document.querySelector(sel);

const VERDICT_LABEL = {
  supported: 'Supported',
  partially_supported: 'Partially supported',
  not_addressed: 'Not addressed by guidelines',
  unsupported: 'Unsupported',
  contradicted: 'Contradicted',
};
const CATEGORY_LABEL = {
  factual_assertion: 'Fact',
  legal_authority: 'Authority',
  legal_standard: 'Standard',
  procedural: 'Procedure',
  relief_requested: 'Relief',
};

/** DOM helper: el('div.cls', {attr}, ...children). Children are text or nodes; text is never parsed as HTML. */
function el(spec, attrs = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

/**
 * Read a response body as JSON without failing on an empty or non-JSON body. A server that crashed,
 * ran out of memory, or is still waking up (hosting proxies answer 502/503) often sends nothing.
 */
async function readJSON(res) {
  const text = await res.text().catch(() => '');
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function serverError(res, body) {
  if (body?.error) return new Error(body.error);
  if ([502, 503, 504].includes(res.status)) {
    return new Error(`The server is not responding (HTTP ${res.status}). It may be starting up or have crashed (for example, run out of memory). Wait a minute and retry, or check the server logs.`);
  }
  return new Error(`The server sent an empty or unreadable response (HTTP ${res.status}). Check the server logs.`);
}

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error('Could not reach the server. Check that it is running.');
  }
  const body = await readJSON(res);
  if (!res.ok) throw serverError(res, body);
  return body;
}

// ---- state ---------------------------------------------------------------------

let current = null; // { id, name, text, pageOffsets, summary, claims: [], status, error, warning, progress }
let filter = 'all';
let selectedId = null;
let docTab = 'motion'; // 'motion' | 'summary'
let editingId = null; // claim whose suggestion the judge is editing
const drafts = new Map(); // claimId -> unsaved edited suggestion
let models = null; // from /api/models: { site: { available, label, model, about, reason }, ownKey: { allowed, providers } }
let useOwnKey = false; // whether the next review runs on the visitor's own API key instead of the site's model
let keyCheck = null; // the last "Check key": { key, model, state: 'checking' | 'ok' | 'bad', message }
let thresholds = { redBelow: 40, yellowBelow: 75 };
// Keep elapsed-time counters ticking without re-rendering.
setInterval(() => {
  for (const n of document.querySelectorAll('.elapsed')) n.textContent = elapsed();
}, 1000);

/** The model a review was run with, for progress messages. */
const modelOf = (r) => r?.model?.model ?? 'the model';

function elapsed() {
  const from = current?.stage === 'assess' ? current.assessStartedAt ?? current.startedAt : current?.startedAt;
  const secs = Math.floor((Date.now() - (from ?? Date.now())) / 1000);
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
}

// ---- guideline library -----------------------------------------------------------

async function loadGuidelines() {
  const docs = await api('/api/guidelines');
  $('#guideline-count').textContent = docs.length;
  const list = $('#guideline-list');
  list.replaceChildren(
    ...(docs.length
      ? docs.map((d) =>
          el('li', {},
            el('div.name', {},
              el('div', { title: d.title }, d.title),
              el('div.sub', {}, `${d.sample ? 'Sample · ' : ''}${d.pages} page${d.pages === 1 ? '' : 's'} · ${d.chunks} passages`),
            ),
            el('button.remove', {
              title: 'Remove from library',
              'aria-label': `Remove ${d.title}`,
              onclick: async () => {
                if (!confirm(`Remove "${d.title}" from the guideline library?`)) return;
                await api(`/api/guidelines/${d.id}`, { method: 'DELETE' });
                loadGuidelines();
              },
            }, '✕'),
          ),
        )
      : [el('li.empty', {}, 'No guidelines yet.')]),
  );
}

async function uploadGuidelines(files) {
  if (!files.length) return;
  const status = $('#guideline-status');
  status.hidden = false;
  status.className = 'inline-status';
  status.textContent = `Indexing ${files.length} file${files.length === 1 ? '' : 's'}… (first run downloads the embedding model)`;
  const form = new FormData();
  for (const f of files) form.append('files', f);
  try {
    let res;
    try {
      res = await fetch('/api/guidelines', { method: 'POST', body: form });
    } catch {
      throw new Error('Could not reach the server. Check that it is running.');
    }
    const body = await readJSON(res);
    if (!body) throw serverError(res, body);
    if (body.failed?.length) {
      status.className = 'inline-status error';
      status.textContent = body.failed.map((f) => `${f.name}: ${f.error}`).join(' ');
    } else if (!res.ok) {
      throw serverError(res, body);
    } else {
      status.textContent = `Added ${body.added.length} file${body.added.length === 1 ? '' : 's'}.`;
      setTimeout(() => (status.hidden = true), 2500);
    }
  } catch (err) {
    status.className = 'inline-status error';
    status.textContent = err.message;
  }
  loadGuidelines();
}

// ---- reviews: one store, live-updated ------------------------------------------------
//
// `reviews` holds every review shown in the sidebar (id -> summary row).
// `records` holds full review records we have loaded or are streaming (id -> record).
// Running reviews keep streaming in the background, so you can move between reviews freely.

const reviews = new Map();
const records = new Map();
const streams = new Map(); // id -> AbortController for the event stream we are reading
let viewId = null; // review on screen, or null for the upload page

const isRunning = (r) => r?.status === 'running' || r?.status === 'uploading';

function rowFrom(record) {
  const cs = record.claims ?? [];
  return {
    id: record.id,
    name: record.name,
    title: record.summary?.title,
    createdAt: record.createdAt ?? new Date().toISOString(),
    status: record.status,
    stage: record.stage,
    checked: cs.filter((c) => c.highlight).length,
    stats: {
      total: cs.length,
      red: cs.filter((c) => c.highlight === 'red').length,
      yellow: cs.filter((c) => c.highlight === 'yellow').length,
    },
  };
}

function touch(record) {
  reviews.set(record.id, rowFrom(record));
  renderSidebar();
  if (record.id === viewId) renderView();
}

async function loadAnalyses() {
  const items = await api('/api/analyses');
  for (const a of items) if (!records.has(a.id) || !isRunning(records.get(a.id))) reviews.set(a.id, a);
  for (const id of [...reviews.keys()]) {
    if (!items.some((a) => a.id === id) && !isRunning(records.get(id))) reviews.delete(id);
  }
  renderSidebar();
  // Re-attach to reviews that are still running on the server (e.g. after a page reload).
  for (const a of items) if (a.status === 'running' && !streams.has(a.id)) follow(a.id);
}

function stageText(r) {
  if (r.status === 'uploading') return 'Uploading…';
  if (r.status === 'running') {
    return r.stage === 'assess' && r.stats.total
      ? `Checking ${r.checked} of ${r.stats.total}`
      : 'Finding claims…';
  }
  if (r.status === 'complete') return `${r.stats.total} claims`;
  return r.status;
}

function renderSidebar() {
  const list = $('#analysis-list');
  const items = [...reviews.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  list.replaceChildren(
    ...(items.length
      ? items.map((a) => {
          const running = isRunning(a);
          const pct = a.stats.total ? Math.round((100 * a.checked) / a.stats.total) : 0;
          return el('li.clickable' + (viewId === a.id ? '.active' : '') + (running ? '.running' : ''), {
            onclick: () => navigate(a.id),
            title: a.title || a.name,
          },
            running ? el('span.spinner') : null,
            el('div.name', {},
              el('div', {}, a.name),
              el('div.sub', {}, `${new Date(a.createdAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} · ${stageText(a)}`),
              running ? el('div.minibar', {}, el('span', { style: `width:${a.stage === 'assess' ? Math.max(pct, 4) : 0}%` })) : null,
            ),
            el('div.pills', {},
              a.stats.red ? el('span.pill.red', { title: 'Red' }, a.stats.red) : null,
              a.stats.yellow ? el('span.pill.yellow', { title: 'Yellow' }, a.stats.yellow) : null,
            ),
            a.id.startsWith('upload-')
              ? null
              : el('button.remove', {
                  title: running ? 'Stop and delete' : 'Delete review',
                  'aria-label': `Delete review of ${a.name}`,
                  onclick: async (e) => {
                    e.stopPropagation();
                    if (!confirm(`Delete the review of "${a.name}"?`)) return;
                    if (running) await fetch(`/api/analyses/${a.id}/cancel`, { method: 'POST' });
                    streams.get(a.id)?.abort();
                    await api(`/api/analyses/${a.id}`, { method: 'DELETE' }).catch(() => {});
                    reviews.delete(a.id);
                    records.delete(a.id);
                    if (viewId === a.id) navigate(null);
                    else renderSidebar();
                  },
                }, '✕'),
          );
        })
      : [el('li.empty', {}, 'No reviews yet.')]),
  );
}

// ---- navigation ---------------------------------------------------------------------

async function navigate(id, { push = true } = {}) {
  viewId = id;
  selectedId = null;
  const hash = id && !id.startsWith('upload-') ? `#review/${id}` : '';
  if (push && location.hash !== hash) history.pushState(null, '', hash || location.pathname);
  if (!id) loadModels();
  renderSidebar();
  if (id && !records.has(id)) {
    try {
      records.set(id, { ...(await api(`/api/analyses/${id}`)), progress: null });
    } catch {
      viewId = null;
    }
  }
  renderView();
}

window.addEventListener('popstate', () => {
  const m = location.hash.match(/^#review\/([0-9a-f-]{36})$/);
  navigate(m ? m[1] : null, { push: false });
});

function renderView() {
  current = viewId ? records.get(viewId) ?? null : null;
  $('#upload-view').hidden = !!current;
  $('#analysis-view').hidden = !current;
  if (!current) return;
  renderSummary();
  renderDocument();
  renderClaims();
}

function showUpload() {
  navigate(null);
}

// ---- model picker ----------------------------------------------------------------------

const OWN_KEY_CHOICE = 'motion_review_own_key'; // localStorage: "1" when this browser picked its own key
const OWN_KEY = 'motion_review_api_key'; // sessionStorage: the key itself, forgotten when the tab closes
const OWN_MODEL = 'motion_review_own_model'; // localStorage: the model to run on the own key, if not the default

const store = (storage, key, value) => {
  try {
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    // Not remembered in this browser; it still applies until reload.
  }
};
const stored = (storage, key) => {
  try {
    return storage.getItem(key) ?? '';
  } catch {
    return '';
  }
};

/** Does the key have its provider's full format? A key cut short when copying fails this. */
const keyComplete = (p, key) => Boolean(p) && new RegExp(p.shape).test(key);

/** The provider an own key belongs to, known from its prefix ("sk-or-" is OpenRouter), or null. */
const ownKeyProvider = (key) => (key ? models?.ownKey.providers.find((p) => key.startsWith(p.prefix)) ?? null : null);
const ownKeyValue = () => $('#own-key-input')?.value.trim() ?? stored(sessionStorage, OWN_KEY);
const ownModelValue = () => $('#own-model-input')?.value.trim() ?? stored(localStorage, OWN_MODEL);

/** Load what this site offers: its own model, and whether visitors may use their own key. */
async function loadModels() {
  try {
    models = await api('/api/models');
  } catch {
    return; // Keep the last answer. The server rejects an unusable choice with a clear message anyway.
  }
  const canOwn = models.ownKey.allowed;
  // This browser's last pick while it still works; with no site model, the own key is the only way.
  useOwnKey = canOwn && (stored(localStorage, OWN_KEY_CHOICE) === '1' || !models.site.available);
  renderModels();
}

function pickOwnKey(own) {
  useOwnKey = own;
  store(localStorage, OWN_KEY_CHOICE, own ? '1' : '');
  renderModels();
  if (own) $('#own-key-input')?.focus();
}

/** A line icon from SVG path data (built with DOM calls, since el() makes HTML elements). */
function lineIcon(paths, cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.classList.add(cls);
  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
const keyIcon = () =>
  lineIcon(['M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8Zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4'], 'pill-key');
const clearIcon = () => lineIcon(['M18 6 6 18', 'M6 6l12 12']);

/** An eye icon for the show/hide key button; `crossed` once the key is showing (click to hide). */
function eyeIcon(crossed) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const paths = ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'];
  if (crossed) paths.push('M3 3l18 18');
  for (const d of paths) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** A small warning-triangle icon (SVG, built with DOM calls since el() makes HTML elements). */
function alertIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('mo-alert');
  for (const d of ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z', 'M12 9v4', 'M12 17h.01']) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** The top-bar pill: which model the next review will use. */
function renderModelPill() {
  const pill = $('#model-pill');
  pill.hidden = !models;
  if (!models) return;
  let text;
  let ok = true;
  if (useOwnKey) {
    const p = ownKeyProvider(ownKeyValue());
    ok = keyComplete(p, ownKeyValue());
    text = p ? `${p.label} · ${ownModelValue() || p.model}` : 'Enter your API key';
  } else {
    ok = models.site.available;
    text = ok ? `${models.site.label} · ${models.site.model}` : 'No model available';
  }
  pill.querySelector('.meta-dot').classList.toggle('off', !ok);
  $('#model-pill-text').textContent = text;
  // A key icon marks a review that will run on the visitor's own key.
  pill.querySelector('.pill-key')?.remove();
  if (useOwnKey) pill.querySelector('.meta-dot').after(keyIcon());
  pill.title = useOwnKey ? 'Runs on your own API key. Click to change.' : 'Model for the next review. Click to change.';
}

/** Under the key box: which provider the key belongs to, or what's wrong with it. */
function renderOwnKeyStatus() {
  const line = $('#own-key-status');
  if (!line) return;
  const key = ownKeyValue();
  const p = ownKeyProvider(key);
  const complete = keyComplete(p, key);
  const runs = p ? ownModelValue() || p.model : '';
  // A check counts only for the key and model it was run on.
  const check = keyCheck && keyCheck.key === key && keyCheck.model === ownModelValue() ? keyCheck : null;
  const state = !key ? 'empty' : !complete ? 'bad' : check?.state ?? 'unchecked';
  line.classList.toggle('bad', state === 'bad');
  line.classList.toggle('ok', state === 'ok');
  line.classList.toggle('checking', state === 'checking');
  line.textContent = {
    empty: 'Paste an OpenAI, OpenRouter, Claude or Gemini key.',
    bad: !complete
      ? p
        ? `This ${p.label} key looks incomplete or has extra characters. Copy it again from ${p.label}.`
        : "That doesn't look like an OpenAI (sk-…), OpenRouter (sk-or-…), Claude (sk-ant-…) or Gemini (AIza…) key."
      : check?.message,
    checking: `Checking with ${p?.label}…`,
    ok: `✓ Key works with ${p?.label}. Runs ${runs}.`,
    unchecked: `Looks like ${/^[AEIOU]/.test(p?.label ?? '') ? 'an' : 'a'} ${p?.label} key. Runs ${runs}.`,
  }[state];
  const checkBtn = $('#own-key-check');
  if (checkBtn) {
    checkBtn.disabled = !complete || state === 'checking';
    checkBtn.textContent = state === 'checking' ? 'Checking…' : state === 'ok' ? 'Checked' : 'Check key';
  }
  const model = $('#own-model-input');
  if (model) model.placeholder = p ? p.model : 'Default for the key';
  // The own-key card names what the key runs, like the site card names its model.
  const tag = $('#own-card-model');
  if (tag) tag.textContent = p ? `${p.label} · ${ownModelValue() || p.model}` : '';
  const clear = $('#own-key-clear');
  if (clear) clear.hidden = !key;
  renderModelPill();
}

function renderModels() {
  renderModelPill();
  $('#model-picker').hidden = !models;
  if (!models) return;
  const { site, ownKey } = models;
  const card = (own, selected, available, children) =>
    el(`label.model-option${own ? '.own' : ''}${available ? '' : '.unavailable'}${selected ? '.selected' : ''}`, {},
      el('input', { type: 'radio', name: 'model', checked: selected, disabled: !available, onchange: () => pickOwnKey(own) }),
      children,
    );
  const siteCard = card(false, !useOwnKey && site.available, site.available, [
    el('span.mo-head', {}, el('span.mo-name', {}, 'Included model'), site.available ? el('span.mo-model', {}, site.model) : null),
    site.available
      ? el('span.mo-about', {}, `${site.label}, included at no cost. ${site.about}`)
      : el('span.mo-reason', { role: 'alert' }, alertIcon(), el('span', {}, site.reason)),
  ]);
  const ownCard = ownKey.allowed
    ? card(true, useOwnKey, true, [
        el('span.mo-head', {}, el('span.mo-name', {}, 'Bring your own key'), el('span.mo-model', { id: 'own-card-model' })),
        el('span.mo-about', {}, 'Use your own OpenAI, OpenRouter, Claude or Gemini account. You pay for what the review uses.'),
      ])
    : null;
  const form = useOwnKey
    ? el('div.own-key', {},
        el('label.own-key-field', {},
          el('span', {}, 'API key'),
          el('span.own-key-wrap', {},
            el('input', {
              id: 'own-key-input',
              type: 'password',
              autocomplete: 'off',
              spellcheck: false,
              placeholder: 'sk-… or AIza…',
              value: stored(sessionStorage, OWN_KEY),
              oninput: (e) => {
                store(sessionStorage, OWN_KEY, e.target.value.trim());
                renderOwnKeyStatus();
              },
              // A pasted key is checked right away; a typed one with Enter or the Check key button.
              onpaste: () => setTimeout(() => keyComplete(ownKeyProvider(ownKeyValue()), ownKeyValue()) && checkKey()),
              onkeydown: (e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  checkKey();
                }
              },
            }),
            el('button.own-key-btn', {
              id: 'own-key-clear',
              type: 'button',
              'aria-label': 'Clear key',
              title: 'Clear key',
              hidden: true,
              onclick: (e) => {
                e.preventDefault();
                const input = $('#own-key-input');
                input.value = '';
                store(sessionStorage, OWN_KEY, '');
                renderOwnKeyStatus();
                input.focus();
              },
            }, clearIcon()),
            el('button.own-key-btn', {
              type: 'button',
              'aria-label': 'Show key',
              'aria-pressed': 'false',
              title: 'Show key',
              onclick: (e) => {
                e.preventDefault();
                const input = $('#own-key-input');
                const show = input.type === 'password';
                input.type = show ? 'text' : 'password';
                const btn = e.currentTarget;
                btn.setAttribute('aria-pressed', String(show));
                btn.setAttribute('aria-label', show ? 'Hide key' : 'Show key');
                btn.title = show ? 'Hide key' : 'Show key';
                btn.replaceChildren(eyeIcon(show));
              },
            }, eyeIcon(false)),
          ),
        ),
        el('label.own-key-field', {},
          el('span', {}, 'Model ', el('span.optional', {}, '(optional)')),
          el('input', {
            id: 'own-model-input',
            type: 'text',
            autocomplete: 'off',
            spellcheck: false,
            value: stored(localStorage, OWN_MODEL),
            oninput: (e) => {
              store(localStorage, OWN_MODEL, e.target.value.trim());
              renderOwnKeyStatus();
            },
          }),
        ),
        el('div.own-key-row', {},
          el('p.own-key-status', { id: 'own-key-status', 'aria-live': 'polite' }),
          el('button.own-key-check', { id: 'own-key-check', type: 'button', onclick: checkKey }, 'Check key'),
        ),
        el('p.own-key-links', {}, 'Get a key: ',
          [
            ['OpenAI', 'https://platform.openai.com/api-keys'],
            ['OpenRouter', 'https://openrouter.ai/settings/keys'],
            ['Anthropic', 'https://console.anthropic.com/settings/keys'],
            ['Google AI Studio', 'https://aistudio.google.com/apikey'],
          ].flatMap(([name, href], i) => [i ? ' · ' : null, el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, name)]),
        ),
        el('p.own-key-note', {}, 'Used only for this review. Never saved on the server; this tab forgets it when closed.'),
      )
    : null;
  $('#model-options').replaceChildren(...[siteCard, ownCard, form].filter(Boolean));
  renderOwnKeyStatus();
}

/** Ask the provider whether the entered key works (no model is run, so it costs nothing). */
async function checkKey() {
  const key = ownKeyValue();
  const model = ownModelValue();
  if (!keyComplete(ownKeyProvider(key), key)) return renderOwnKeyStatus();
  keyCheck = { key, model, state: 'checking' };
  renderOwnKeyStatus();
  let result;
  try {
    result = await api('/api/check-key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: key, model }),
    });
  } catch (err) {
    result = { ok: false, error: `Could not check the key: ${err.message}` };
  }
  // Ignore the answer if the key or model changed while it was being checked.
  if (keyCheck?.key !== key || keyCheck?.model !== model) return;
  keyCheck = { key, model, state: result.ok ? 'ok' : 'bad', message: result.error };
  renderOwnKeyStatus();
}

// ---- running a review -----------------------------------------------------------------

/** With "Bring your own key" picked, is a usable key entered? If not, point at the key box. */
function ownKeyReady() {
  const key = ownKeyValue();
  if (!useOwnKey || keyComplete(ownKeyProvider(key), key)) return true;
  $('#model-picker').scrollIntoView({ behavior: 'smooth', block: 'center' });
  $('#own-key-input')?.focus();
  renderOwnKeyStatus();
  return false;
}

async function runAnalysis(body, name) {
  let model = null; // what the sidebar shows until the server says
  if (useOwnKey) {
    if (!ownKeyReady()) return;
    const key = ownKeyValue();
    const p = ownKeyProvider(key);
    body.append('apiKey', key);
    if (ownModelValue()) body.append('model', ownModelValue());
    model = { provider: p.id, label: `${p.label} (own key)`, model: ownModelValue() || p.model };
  } else if (models?.site.available) {
    model = { provider: models.site.provider, label: models.site.label, model: models.site.model };
  }
  // Show it in the sidebar immediately, before the server has answered.
  const tempId = `upload-${Date.now()}`;
  const temp = {
    id: tempId,
    name,
    text: '',
    pageOffsets: [0],
    claims: [],
    summary: null,
    status: 'uploading',
    progress: 'Uploading and reading the file…',
    startedAt: Date.now(),
    createdAt: new Date().toISOString(),
    model,
  };
  records.set(tempId, temp);
  touch(temp);
  navigate(tempId);

  try {
    const { id } = await api('/api/analyses', { method: 'POST', body });
    records.delete(tempId);
    reviews.delete(tempId);
    records.set(id, { ...temp, id, status: 'running', stage: 'extract' });
    if (viewId === tempId) navigate(id, { push: false }).then(() => history.replaceState(null, '', `#review/${id}`));
    follow(id);
  } catch (err) {
    Object.assign(temp, { status: 'failed', progress: null, error: err.message });
    touch(temp);
  }
}

/** Read a running review's event stream until it finishes. */
async function follow(id) {
  const controller = new AbortController();
  streams.set(id, controller);
  if (!records.has(id)) {
    records.set(id, { id, name: reviews.get(id)?.name ?? '', text: '', pageOffsets: [0], claims: [], summary: null, status: 'running', startedAt: Date.now() });
  }
  const record = records.get(id);
  record.startedAt ??= Date.now();
  record.claims = [];
  try {
    const res = await fetch(`/api/analyses/${id}/stream`, { signal: controller.signal });
    if (!res.ok) throw new Error('not running');
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) applyEvent(record, JSON.parse(line));
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
  } finally {
    streams.delete(id);
  }
  // Stream ended: load the saved record so the final state is authoritative.
  try {
    records.set(id, { ...(await api(`/api/analyses/${id}`)), progress: null });
  } catch {
    // Deleted meanwhile.
  }
  const saved = records.get(id);
  if (saved) touch(saved);
}

function applyEvent(r, ev) {
  switch (ev.type) {
    case 'document':
      Object.assign(r, { name: ev.name, text: ev.text, pageOffsets: ev.pageOffsets, createdAt: ev.createdAt ?? r.createdAt, model: ev.model ?? r.model });
      r.stage = 'extract';
      r.progress = 'Reading the motion and finding claims…';
      break;
    case 'status':
      r.stage = ev.stage;
      r.progress = ev.message;
      if (ev.stage === 'assess') r.assessStartedAt = Date.now();
      break;
    case 'warning':
      r.warning = ev.message;
      break;
    case 'citations':
      r.citations = ev.citations;
      r.citationCheck = ev.check;
      break;
    case 'claims':
      r.summary = ev.summary;
      r.claims = ev.claims;
      r.stage = 'assess';
      break;
    case 'assessment': {
      const c = r.claims.find((x) => x.id === ev.claimId);
      if (c) Object.assign(c, { assessment: ev.assessment, passages: ev.passages, highlight: ev.highlight, error: ev.error });
      r.progress = `Checked ${r.claims.filter((x) => x.highlight).length} of ${r.claims.length} claims`;
      break;
    }
    case 'done':
      r.status = ev.cancelled ? 'cancelled' : 'complete';
      r.stage = 'done';
      r.progress = null;
      break;
    case 'error':
      r.status = 'failed';
      r.stage = 'done';
      r.error = ev.message;
      r.progress = null;
      break;
  }
  touch(r);
}

async function stopReview(id) {
  if (!confirm('Stop this review? Claims already checked are kept.')) return;
  await fetch(`/api/analyses/${id}/cancel`, { method: 'POST' });
}

// ---- progress guide -----------------------------------------------------------------

function stepper(r) {
  const total = r.claims.length;
  const checked = r.claims.filter((c) => c.highlight).length;
  const stage = r.status === 'uploading' ? 'upload' : r.stage ?? 'done';
  const order = ['upload', 'extract', 'assess', 'done'];
  const at = order.indexOf(stage);
  const failed = r.status === 'failed' || r.status === 'cancelled' || r.status === 'interrupted';
  const steps = [
    { label: 'Upload', detail: 'File received and text extracted' },
    { label: 'Find claims', detail: `${modelOf(r)} reads the whole motion and lists every checkable claim` },
    { label: 'Check claims', detail: total ? `${checked} of ${total} checked against the guideline library` : 'Each claim is compared with the most relevant guideline passages' },
    { label: 'Ready', detail: 'Hover a highlight for the reason, click for sources' },
  ];
  const hint = {
    upload: 'Uploading the file and pulling out its text.',
    extract: 'The model is reading the motion. Nothing appears until it finishes listing claims.',
    assess: 'Claims are scored one by one. Highlights fill in as each result arrives. You can start reading now.',
  }[stage];

  return el('div.stepper-wrap', {},
    el('ol.stepper', {},
      steps.map((s, i) => {
        const state = failed && i === Math.max(at, 0) ? 'failed' : i < at || stage === 'done' ? 'done' : i === at ? 'active' : 'todo';
        return el(`li.step.${state}`, { title: s.detail },
          el('span.dot', {}, state === 'done' ? '✓' : state === 'failed' ? '!' : state === 'active' ? el('span.spinner') : String(i + 1)),
          el('span.step-label', {}, s.label),
          i === 2 && total && state === 'active'
            ? el('span.step-bar', {}, el('span', { style: `width:${Math.round((100 * checked) / total)}%` }))
            : null,
        );
      }),
    ),
    isRunning(r)
      ? el('div.step-hint', {},
          hint,
          ' ',
          el('span.elapsed', {}, elapsed()),
          r.id.startsWith('upload-') ? null : el('button.link.stop', { onclick: () => stopReview(r.id) }, 'Stop'),
        )
      : null,
  );
}

// ---- moving between flagged claims ------------------------------------------------------

function flaggedInOrder() {
  return [...(current?.claims ?? [])]
    .filter((c) => c.highlight === 'red' || c.highlight === 'yellow')
    .filter(matchesFilter)
    .sort((a, b) => (a.span?.start ?? Infinity) - (b.span?.start ?? Infinity));
}

function stepFlagged(dir) {
  const list = flaggedInOrder();
  if (!list.length) return;
  const i = list.findIndex((c) => c.id === selectedId);
  const next = list[(i + dir + list.length) % list.length] ?? list[0];
  selectedId = null;
  selectClaim(next.id, { scrollDocument: true, scrollList: true });
}

function renderNav() {
  const list = flaggedInOrder();
  const i = list.findIndex((c) => c.id === selectedId);
  $('#flag-nav').replaceChildren(
    el('button', { onclick: () => stepFlagged(-1), disabled: !list.length, title: 'Previous flagged claim (k)' }, '↑'),
    el('span', {}, list.length ? `${i >= 0 ? i + 1 : '–'} / ${list.length} flagged` : 'None flagged'),
    el('button', { onclick: () => stepFlagged(1), disabled: !list.length, title: 'Next flagged claim (j)' }, '↓'),
  );
}

document.addEventListener('keydown', (e) => {
  if (!current || e.target.matches('input, textarea') || e.metaKey || e.ctrlKey) return;
  if (e.key === 'j') stepFlagged(1);
  else if (e.key === 'k') stepFlagged(-1);
  else if (e.key === 'Escape' && selectedId) selectClaim(selectedId);
});

function counts() {
  const cs = current.claims;
  const scored = cs.filter((c) => c.assessment);
  return {
    total: cs.length,
    red: cs.filter((c) => c.highlight === 'red').length,
    yellow: cs.filter((c) => c.highlight === 'yellow').length,
    clear: cs.filter((c) => c.highlight === 'none').length,
    avg: scored.length ? Math.round(scored.reduce((n, c) => n + c.assessment.score, 0) / scored.length) : '–',
    decided: cs.filter((c) => c.review).length,
  };
}

// ---- case citations (CourtListener) ---------------------------------------------------

const CITATION_STATUS = {
  found: 'Case found',
  ambiguous: 'Several matches',
  not_found: 'Not found',
  unknown_reporter: 'Unknown reporter',
  not_checked: 'Not checked',
  in_guidelines: 'In guidelines',
  not_in_guidelines: 'Not in guidelines',
};
const isStatute = (c) => c.type === 'statute';

const citationsOf = (r) => r?.citations ?? [];
const citationById = (id) => citationsOf(current).find((c) => c.id === id);
/** A citation that points somewhere other than the case the motion names. */
const misnamed = (c) => c.status === 'found' && c.nameMatches === false;

/** Flagged citations, drawn as their own highlights so each one shows in the motion even outside a claim. */
function citationMarks() {
  return citationsOf(current).filter((c) => c.highlight === 'red' || c.highlight === 'yellow');
}

function citationStatusLabel(c) {
  if (misnamed(c)) return 'Wrong case name';
  if (c.wrongCourt) return 'Wrong court';
  if (c.jurisdiction === 'out_of_state' && c.highlight === 'yellow' && c.status === 'found') return 'Out of state';
  if (c.wrongYear && c.highlight === 'yellow') return 'Wrong year';
  return CITATION_STATUS[c.status] ?? c.status;
}

function caseLinks(c) {
  return c.cases.length
    ? el('div.cite-cases', {},
        c.cases.map((k) =>
          el('div', {},
            k.url ? el('a', { href: k.url, target: '_blank', rel: 'noopener noreferrer', onclick: (e) => e.stopPropagation() }, k.name) : k.name,
            k.date ? ` (${k.date.slice(0, 4)})` : '',
          ),
        ),
      )
    : null;
}

function citationRow(c) {
  return el(`div.cite.h-${c.highlight}`, {},
    el('div.cite-head', {},
      el('span.cite-text', {}, c.normalized),
      el(`span.cite-status.h-${c.highlight}`, {}, citationStatusLabel(c)),
    ),
    el('div.cite-headline', {}, c.headline),
    caseLinks(c),
  );
}

/** Banner when the citation check did not run, so silence is never mistaken for "all citations are real". */
function citationBanner(r) {
  const check = r.citationCheck;
  if (!check || check.status === 'complete' || check.status === 'cancelled') return null;
  return el('div.banner.warn', {}, check.message);
}

function renderSummary() {
  if (!current) return;
  $('#save-pdf').disabled = !current.summary;
  const s = current.summary;
  const n = counts();
  const stat = (cls, value, label, sub) =>
    el(`div.stat.${cls}`, {},
      el('div.n', {}, String(value)),
      el('div.l', {}, label),
      sub ? el('div.sub', {}, sub) : null
    );
  $('#summary').replaceChildren(
    el('div.summary-main', {},
      el('h1', {}, s?.title || current.name || 'Reading motion…'),
      el('div.facts', {},
        s?.movingParty ? el('span', {}, el('b', {}, 'Moving party: '), s.movingParty) : null,
        s?.reliefSought ? el('span', {}, el('b', {}, 'Relief sought: '), s.reliefSought) : null,
        current.model ? el('span', {}, el('b', {}, 'Checked by: '), `${current.model.label} · ${current.model.model}`) : null,
      ),
      stepper(current),
      s?.embeddedInstructions
        ? el('div.banner', {}, el('b', {}, 'The motion contains text aimed at an AI reviewer, which was ignored: '), `“${s.embeddedInstructions}”`)
        : null,
      current.warning ? el('div.banner.warn', {}, current.warning) : null,
      citationBanner(current),
      current.error ? el('div.banner', {}, current.error) : null,
    ),
    el('div.stats', {},
      current.citationCheck?.status === 'complete'
        ? stat(
            citationsOf(current).some((c) => c.highlight === 'red') ? 'red' : 'clear',
            citationsOf(current).filter((c) => c.highlight === 'red').length,
            'Bad citations',
            `of ${citationsOf(current).filter((c) => !isStatute(c)).length} cases cited`,
          )
        : null,
      stat('red', n.red, 'Red', `< ${thresholds.redBelow}`),
      stat('yellow', n.yellow, 'Yellow', `${thresholds.redBelow}–${thresholds.yellowBelow - 1}`),
      stat('clear', n.clear, 'Clear', `≥ ${thresholds.yellowBelow}`),
      stat('avg', n.avg, 'Avg score'),
      stat('decided', `${n.decided}/${n.total}`, 'Reviewed'),
    ),
  );
}

function renderDocument() {
  const doc = $('#document');
  const summaryEl = $('#motion-summary');
  doc.hidden = docTab !== 'motion';
  summaryEl.hidden = docTab !== 'summary';
  for (const b of $('#doc-tabs').children) b.classList.toggle('active', b.dataset.tab === docTab);
  if (docTab === 'summary') renderMotionSummary();
  doc.className = `document filter-${filter}`;
  if (!current?.text) {
    doc.replaceChildren();
    return;
  }
  const scroll = doc.scrollTop;
  doc.replaceChildren(...motionNodes(current, { interactive: true }));
  doc.scrollTop = scroll;
}

/**
 * A bubble for a suggestion the judge Used or Edited, placed just above the claim it belongs to.
 * On the page it shows the suggestion; in the PDF it shows the claim card's title (the finding)
 * instead, labelled with the verdict and score.
 */
function suggestionBubble(c, { interactive }) {
  const edited = c.review.decision === 'edited';
  const a = c.assessment;
  if (!interactive) {
    const label = a ? `${VERDICT_LABEL[a.verdict] ?? a.verdict} · ${a.score}/100` : 'Flagged claim';
    return el('span.sbubble.sb-finding' + (edited ? '.sb-edited' : ''), { dataset: { claim: c.id } },
      el('span.sb-label', {}, label),
      el('span.sb-text', {}, a?.headline || c.claim),
      el('span.sb-by', {}, edited ? 'Suggestion edited by judge' : 'Suggestion used by judge'),
    );
  }
  return el('span.sbubble' + (edited ? '.sb-edited' : ''), { dataset: { claim: c.id }, title: 'Open this claim' },
    el('span.sb-label', {}, edited ? 'Suggestion · edited by judge' : 'Suggestion'),
    el('span.sb-text', {}, bubbleText(c)),
  );
}

/**
 * The motion text with highlights and the judge's suggestion bubbles, for the page and for the PDF.
 * Each bubble goes immediately before its claim's first character, so it sits over that exact claim.
 */
function motionNodes(r, { interactive }) {
  const marks = citationsOf(r).filter((c) => c.highlight === 'red' || c.highlight === 'yellow');
  const segments = buildSegments(r.text, [...r.claims, ...marks], r.pageOffsets);
  const bubblesAt = new Map();
  for (const c of r.claims) {
    if (!c.span || !bubbleText(c)) continue;
    if (!bubblesAt.has(c.span.start)) bubblesAt.set(c.span.start, []);
    bubblesAt.get(c.span.start).push(c);
  }
  const nodes = [];
  for (const seg of segments) {
    if (seg.pageStart) nodes.push(el('span.page-break', {}, `Page ${seg.pageStart}`));
    for (const c of bubblesAt.get(seg.start) ?? []) nodes.push(suggestionBubble(c, { interactive }));
    const text = r.text.slice(seg.start, seg.end);
    if (!seg.claimIds.length) {
      nodes.push(text);
      continue;
    }
    nodes.push(
      el(`mark.h-${seg.highlight}` + (interactive && seg.claimIds.includes(selectedId) ? '.focus' : ''), {
        dataset: { claims: seg.claimIds.join(' ') },
        tabindex: interactive ? 0 : undefined,
      }, text),
    );
  }
  return nodes;
}

function matchesFilter(c) {
  return filter === 'all' || highlightOf(c) === filter;
}

function renderClaims() {
  const list = $('#claim-list');
  renderNav();
  if (!current?.claims.length) {
    if (isRunning(current)) {
      list.replaceChildren(
        el('li.loading', {},
          el('span.spinner.large'),
          el('div', {}, el('strong', {}, `Reading the motion with ${modelOf(current)}`)),
          el('div', {}, 'Finding every claim to check.'),
          el('div.elapsed', {}, elapsed()),
        ),
        ...[1, 2, 3].map(() => el('li.claim.skeleton', {}, el('div.bar'), el('div.bar.short'))),
      );
    } else {
      list.replaceChildren(el('li.empty', {}, 'No claims found.'));
    }
    return;
  }
  const ordered = [...current.claims].sort((a, b) => (a.span?.start ?? Infinity) - (b.span?.start ?? Infinity));
  const shown = ordered.filter(matchesFilter);
  const active = document.activeElement?.matches?.('textarea.rv-text') ? document.activeElement : null;
  const caret = active ? [active.selectionStart, active.selectionEnd] : null;
  list.replaceChildren(
    ...(shown.length ? shown.map(claimCard) : [el('li.empty', {}, 'No claims in this group.')]),
  );
  if (editingId) {
    const ta = list.querySelector(`textarea.rv-text[data-claim="${editingId}"]`);
    if (ta) {
      ta.focus();
      if (caret) ta.setSelectionRange(...caret);
      else ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  }
}

function sourceLabel(passages, id) {
  const p = passages.find((x) => x.id === id);
  return p ? `${p.docName}, p. ${p.page}${p.heading ? ` · ${p.heading}` : ''}` : '';
}

function claimCard(c) {
  const h = highlightOf(c);
  const a = c.assessment;
  return el(`li.claim.h-${h}` + (c.id === selectedId ? '.selected' : '') + (c.review ? `.d-${c.review.decision}` : ''), {
    id: `claim-${c.id}`,
    onclick: (e) => {
      // Selecting text to copy ends with a click; it shouldn't open or close the claim.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && e.currentTarget.contains(sel.anchorNode)) return;
      // An open claim closes only from its header, so reading or clicking in its details keeps it open.
      if (c.id === selectedId && !e.target.closest('.claim-top')) return;
      selectClaim(c.id, { scrollDocument: true });
    },
  },
    el('div.claim-top', {},
      el('div.score', { title: 'Support score (0–100)' }, a ? String(a.score) : c.error ? '!' : el('span.spinner')),
      el('div.claim-text', {},
        el('div.claim-meta', {},
          el('span', {}, CATEGORY_LABEL[c.category] ?? c.category),
          c.page ? el('span', {}, `p. ${c.page}`) : null,
          el('span.verdict', {}, a ? VERDICT_LABEL[a.verdict] : c.error ? 'Check failed' : 'Checking'),
        ),
        el('div.claim-headline', {}, a?.headline ?? c.error ?? c.claim),
        claimCitations(c),
        a && c.id !== selectedId ? null : el('div.claim-quote', {}, `“${c.quote}”`),
        c.span ? null : el('div.not-found', {}, 'Could not locate this exact wording in the document.'),
      ),
    ),
    a ? reviewBox(c) : null,
    a ? claimDetail(c) : null,
  );
}

/** The case citations a claim relies on; flagged ones always, the rest when the claim is open. */
function claimCitations(c) {
  const cites = (c.citationIds ?? []).map(citationById).filter(Boolean);
  const shown = c.id === selectedId ? cites : cites.filter((x) => x.highlight !== 'none');
  return shown.length ? el('div.claim-cites', {}, shown.map(citationRow)) : null;
}

// ---- motion summary tab -----------------------------------------------------------------

function openClaim(id) {
  docTab = 'motion';
  selectedId = null;
  selectClaim(id, { scrollDocument: true, scrollList: true });
}

function issueItem(c) {
  const a = c.assessment;
  return el(`li.issue.h-${highlightOf(c)}`, { onclick: () => openClaim(c.id), tabindex: 0, title: 'Show in the motion' },
    el('span.issue-score', {}, a ? String(a.score) : '…'),
    el('div', {},
      el('div.issue-headline', {}, a?.headline ?? c.claim),
      reviewTextOf(c) ? el('div.issue-suggestion', {}, reviewTextOf(c)) : null,
    ),
    c.review ? el(`span.rv-badge.rv-${c.review.decision}`, {}, decisionLabel(c.review.decision)) : null,
  );
}

function renderMotionSummary() {
  const s = current?.summary;
  const box = $('#motion-summary');
  if (!s) {
    box.replaceChildren(el('div.ms-empty', {}, el('span.spinner'), ' The summary appears once the motion has been read.'));
    return;
  }
  const byScore = (x, y) => (x.assessment?.score ?? 101) - (y.assessment?.score ?? 101);
  const red = current.claims.filter((c) => highlightOf(c) === 'red').sort(byScore);
  const yellow = current.claims.filter((c) => highlightOf(c) === 'yellow').sort(byScore);
  const n = counts();
  // Some sections are [heading, list] pairs or null: flatten them, since replaceChildren would print an array as text.
  box.replaceChildren(...[
    el('h2.ms-title', {}, s.title || current.name),
    el('div.ms-facts', {},
      s.movingParty ? el('div', {}, el('b', {}, 'Moving party'), s.movingParty) : null,
      s.reliefSought ? el('div', {}, el('b', {}, 'Relief sought'), s.reliefSought) : null,
    ),
    el('h3', {}, 'Overview'),
    s.overview
      ? el('p.ms-overview', {}, s.overview)
      : el('p.ms-muted', {}, 'No overview for this review. Reviews run before this update have none; run the motion again to get one.'),
    s.keyArguments?.length ? [el('h3', {}, 'Arguments made'), el('ol.ms-args', {}, s.keyArguments.map((t) => el('li', {}, t)))] : null,
    el('h3', {}, 'Where the motion stands'),
    el('p.ms-muted', {},
      `${n.total} claims checked: ${n.red} red, ${n.yellow} yellow, ${n.clear} clear. Average support score ${n.avg}. You have decided ${n.decided} of ${n.total}.`),
    red.length ? [el('h3.ms-red', {}, `Issues for the court (${red.length})`), el('ul.issues', {}, red.map(issueItem))] : null,
    yellow.length ? [el('h3.ms-yellow', {}, `Needs verification (${yellow.length})`), el('ul.issues', {}, yellow.map(issueItem))] : null,
    citationSection(),
  ].flat().filter((x) => x != null && x !== false));
}

function citationSection() {
  const check = current.citationCheck;
  if (!check) return null;
  const cites = [...citationsOf(current)].sort((a, b) => SEVERITY[b.highlight] - SEVERITY[a.highlight] || a.span.start - b.span.start);
  return [
    el('h3', {}, `Citations (${cites.length})`),
    check.status !== 'complete'
      ? el('p.ms-muted', {}, check.message ?? 'The citation check was stopped.')
      : el('p.ms-muted', {},
          'Cases are checked against CourtListener: whether each cited case exists, matches the case name used, and comes from ',
          features.homeJurisdiction ?? 'this state',
          ' courts. A case that exists may still not say what the motion claims.'),
    el('p.ms-muted', {}, 'Statutes are looked up in the guideline library. One that isn\'t there is flagged so it can be added and checked.'),
    cites.length
      ? el('ul.issues', {},
          cites.map((c) =>
            el(`li.issue.h-${c.highlight}`, {
              tabindex: 0,
              title: 'Show in the motion',
              onclick: () => showCitation(c),
            }, citationRow(c)),
          ),
        )
      : check.status === 'complete' ? el('p.ms-muted', {}, 'No case or statute citations found in the motion.') : null,
  ];
}

/** Jump to a citation in the motion: open the claim it supports, else just scroll to its highlight. */
function showCitation(c) {
  if (c.claimIds?.[0]) return openClaim(c.claimIds[0]);
  docTab = 'motion';
  renderDocument();
  document.querySelector(`#document mark[data-claims~="${c.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

$('#doc-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b || b.dataset.tab === docTab) return;
  docTab = b.dataset.tab;
  renderDocument();
});

// ---- judge review: use / ignore / edit ------------------------------------------------

// Feature flags from the server (/api/config). With suggestions off, the model proposes nothing:
// the Use / Ignore / Edit box still shows, with Use disabled, so the judge can write their own.
const features = { suggestions: false };

function decisionLabel(d) {
  // approved / rejected only appear on reviews decided before Use / Ignore / Edit existed.
  return { used: 'Used', ignored: 'Ignored', edited: 'Edited', approved: 'Approved', rejected: 'Rejected' }[d];
}

/** The suggestion shown for a claim: the judge's edited wording, else the model's. */
function suggestionOf(c) {
  return c.review?.decision === 'edited' && c.review.suggestion ? c.review.suggestion : c.assessment?.suggestion || '';
}

function reviewTextOf(c) {
  return suggestionOf(c);
}

/** Text of the suggestion bubble shown in the motion: only for a suggestion the judge Used or Edited. */
function bubbleText(c) {
  const d = c.review?.decision;
  if (d === 'used') return c.assessment?.suggestion || '';
  if (d === 'edited') return c.review.suggestion || '';
  return '';
}

async function decide(c, decision, extra = {}, { toggle = true } = {}) {
  const r = current;
  const prev = c.review;
  // Clicking the active decision again clears it.
  const next = toggle && prev?.decision === decision && decision !== 'edited' ? null : decision;
  c.review = next ? { ...prev, decision: next, ...extra, decidedAt: new Date().toISOString() } : null;
  renderClaims();
  renderSummary();
  renderDocument();
  try {
    const res = await api(`/api/analyses/${r.id}/claims/${c.id}/review`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: next, ...extra }),
    });
    c.review = res.review;
  } catch (err) {
    c.review = prev;
    alert(`Could not save your decision: ${err.message}`);
  }
  if (current === r) {
    renderClaims();
    renderSummary();
    renderDocument();
  }
}

function reviewBox(c) {
  const stop = (fn) => (e) => {
    e.stopPropagation();
    fn?.(e);
  };
  const d = c.review?.decision;
  const editing = editingId === c.id;
  const modelSuggestion = c.assessment?.suggestion || '';
  const btn = (decision, label, title, disabled = false) =>
    el(`button.rv-btn.rv-${decision}` + (d === decision ? '.on' : ''), {
      type: 'button',
      title,
      disabled,
      onclick: stop(() => {
        if (decision === 'edited') {
          editingId = c.id;
          if (!drafts.has(c.id)) drafts.set(c.id, suggestionOf(c));
          renderClaims();
        } else decide(c, decision);
      }),
    }, label);

  const save = () => {
    const text = (drafts.get(c.id) ?? '').trim();
    editingId = null;
    drafts.delete(c.id);
    // An empty edit clears the decision rather than leaving an empty bubble in the motion.
    if (!text) decide(c, null, {}, { toggle: false });
    else decide(c, 'edited', { suggestion: text }, { toggle: false });
  };

  const shown = suggestionOf(c);
  const body = editing
    ? el('div.rv-edit', { onclick: stop() },
        el('textarea.rv-text', {
          rows: 3,
          placeholder: 'Write the suggestion to show on this claim in the motion…',
          dataset: { claim: c.id },
          oninput: (e) => drafts.set(c.id, e.target.value),
          onkeydown: (e) => e.stopPropagation(),
        }, drafts.get(c.id) ?? shown),
        el('div.rv-actions', {},
          el('button.primary.small', { type: 'button', onclick: stop(save) }, 'Save'),
          el('button.link', {
            type: 'button',
            onclick: stop(() => {
              editingId = null;
              drafts.delete(c.id);
              renderClaims();
            }),
          }, 'Cancel'),
        ),
      )
    : shown
      ? el('div.rv-suggestion', {}, shown)
      : el('div.rv-suggestion.rv-empty', {}, 'No suggestion from the model. Use Edit to write your own.');

  const label = d === 'edited' ? 'Suggestion · edited by judge' : 'Suggestion';
  const inMotion = d === 'used' || d === 'edited';

  return el('div.review' + (d ? `.d-${d}` : ''), {},
    el('div.rv-head', {},
      el('span.rv-label', {}, label),
      d ? el(`span.rv-badge.rv-${d}`, {}, decisionLabel(d)) : null,
    ),
    body,
    el('div.rv-buttons', {},
      btn('used', '✓ Use', 'Show this suggestion on the claim in the motion and the PDF', !modelSuggestion),
      btn('ignored', '✕ Ignore', 'Leave this suggestion out'),
      btn('edited', '✎ Edit', 'Rewrite the suggestion, then show it on the claim in the motion and the PDF'),
    ),
    inMotion ? el('div.rv-inmotion', {}, 'Shown as a bubble on this claim in the motion and the PDF.') : null,
  );
}

function claimDetail(c) {
  const a = c.assessment;
  return el('div.claim-detail', {},
    el('h4', {}, 'Claim'),
    el('p', {}, c.claim),
    el('h4', {}, `Analysis · ${a.confidence} confidence`),
    el('p', {}, a.reasoning),
    a.pressure_test.length
      ? [el('h4', {}, 'Pressure test'), el('ul', {}, a.pressure_test.map((q) => el('li', {}, q)))]
      : null,
    a.evidence.length
      ? [
          el('h4', {}, 'Guideline evidence'),
          a.evidence.map((e) =>
            el('div.evidence', {},
              el('div.src', {}, el(`span.rel.${e.relation}`, {}, e.relation), ' · ', sourceLabel(c.passages, e.passage_id)),
              el('blockquote', {}, `“${e.excerpt}”`),
            ),
          ),
        ]
      : el('p.not-found', {}, 'No guideline passage spoke to this claim.'),
    c.passages.length
      ? el('details.passages', { onclick: (e) => e.stopPropagation() },
          el('summary', {}, `All ${c.passages.length} retrieved passages`),
          c.passages.map((p) =>
            el('div.passage', {}, el('div.src', {}, `${p.docName}, p. ${p.page}${p.heading ? ` · ${p.heading}` : ''}`), p.text),
          ),
        )
      : null,
  );
}

function selectClaim(id, { scrollDocument = false, scrollList = false } = {}) {
  selectedId = selectedId === id && !scrollList ? null : id;
  renderClaims();
  renderDocument();
  if (selectedId && scrollDocument) {
    document.querySelector('#document mark.focus')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  if (selectedId && scrollList) {
    document.getElementById(`claim-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

// ---- tooltip --------------------------------------------------------------------------

const tooltip = $('#tooltip');

/** Claims and flagged citations under a highlight, most severe first. */
function claimsFor(mark) {
  const ids = mark.dataset.claims.split(' ');
  return [...current.claims, ...citationMarks()]
    .filter((c) => ids.includes(c.id))
    .sort((a, b) => SEVERITY[highlightOf(b)] - SEVERITY[highlightOf(a)]);
}

function tooltipSection(c) {
  if (c.kind === 'citation') {
    return el('div', {},
      el('div.tt-head', {}, el('span.tt-score', {}, c.normalized), el('span.tt-verdict', {}, citationStatusLabel(c))),
      el('div.tt-headline', {}, c.headline),
      el('div.tt-source', {}, isStatute(c) ? 'Statute check · guideline library' : 'Case-citation check · CourtListener'),
    );
  }
  const a = c.assessment;
  if (!a) {
    return el('div', {},
      el('div.tt-headline', {}, c.error ? `Check failed: ${c.error}` : 'Checking this claim against the guidelines…'),
      el('div.tt-source', {}, c.claim),
    );
  }
  const top = a.evidence[0];
  return el('div', {},
    el('div.tt-head', {},
      el('span.tt-score', {}, `${a.score}/100`),
      el('span.tt-verdict', {}, VERDICT_LABEL[a.verdict]),
    ),
    el('div.tt-headline', {}, a.headline),
    c.review ? el(`div.tt-decision.rv-${c.review.decision}`, {}, `Judge: ${decisionLabel(c.review.decision)}`) : null,
    reviewTextOf(c) ? el('div.tt-suggestion', {}, el('b', {}, 'Suggestion: '), reviewTextOf(c)) : null,
    a.pressure_test.length ? el('ul', {}, a.pressure_test.slice(0, 3).map((q) => el('li', {}, q))) : null,
    top ? el('div.tt-source', {}, `${top.relation === 'contradicts' ? 'Contradicted by' : 'See'} ${sourceLabel(c.passages, top.passage_id)}`) : null,
  );
}

function showTooltip(mark, x, y) {
  const cs = claimsFor(mark);
  if (!cs.length) return;
  tooltip.className = `tooltip h-${highlightOf(cs[0])}`;
  const parts = [];
  cs.forEach((c, i) => {
    if (i) parts.push(el('hr'));
    parts.push(tooltipSection(c));
  });
  parts.push(el('div.tt-hint', {}, 'Click for full analysis and sources'));
  tooltip.replaceChildren(...parts);
  tooltip.hidden = false;
  positionTooltip(x, y);
}

function positionTooltip(x, y) {
  const pad = 14;
  const { offsetWidth: w, offsetHeight: h } = tooltip;
  let left = x + pad;
  let top = y + pad;
  if (left + w > innerWidth - 8) left = Math.max(8, x - w - pad);
  if (top + h > innerHeight - 8) top = Math.max(8, y - h - pad);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

const docEl = $('#document');
docEl.addEventListener('mouseover', (e) => {
  const mark = e.target.closest('mark');
  if (mark) showTooltip(mark, e.clientX, e.clientY);
});
docEl.addEventListener('mousemove', (e) => {
  if (!tooltip.hidden) positionTooltip(e.clientX, e.clientY);
});
docEl.addEventListener('mouseout', (e) => {
  if (!e.relatedTarget?.closest?.('mark')) tooltip.hidden = true;
});
docEl.addEventListener('focusin', (e) => {
  const mark = e.target.closest('mark');
  if (!mark) return;
  const r = mark.getBoundingClientRect();
  showTooltip(mark, r.left, r.bottom);
});
docEl.addEventListener('focusout', () => (tooltip.hidden = true));
docEl.addEventListener('click', (e) => {
  const bubble = e.target.closest('.sbubble');
  if (bubble) {
    selectClaim(bubble.dataset.claim, { scrollList: true });
    return;
  }
  const mark = e.target.closest('mark');
  if (!mark) return;
  const items = claimsFor(mark);
  // Open the claim under the highlight; a citation outside any claim opens its entry on the Summary tab.
  const claim = items.find((c) => c.kind !== 'citation') ?? current.claims.find((c) => items[0]?.claimIds?.includes(c.id));
  if (claim) selectClaim(claim.id, { scrollList: true });
  else if (items[0]) {
    docTab = 'summary';
    renderDocument();
  }
});
docEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('mark')) e.target.click();
});

// ---- wiring ---------------------------------------------------------------------------

function dropzone(zone, input, onFiles) {
  input.addEventListener('change', () => {
    onFiles([...input.files]);
    input.value = '';
  });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    zone.classList.add('over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    zone.classList.remove('over');
    onFiles([...e.dataTransfer.files]);
  });
}

dropzone($('#guideline-drop'), $('#guideline-input'), uploadGuidelines);
dropzone($('#motion-drop'), $('#motion-input'), ([file]) => {
  if (!file || !ownKeyReady()) return;
  const form = new FormData();
  form.append('motion', file);
  runAnalysis(form, file.name);
});

$('#paste-run').addEventListener('click', () => {
  const text = $('#motion-text').value.trim();
  if (!text || !ownKeyReady()) return;
  const form = new FormData();
  form.append('text', text);
  $('#motion-text').value = '';
  runAnalysis(form, 'Pasted motion');
});

// Running reviews keep going in the background; this only changes the view.
$('#brand-home')?.addEventListener('click', (e) => {
  e.preventDefault();
  navigate(null);
});
$('#new-review').addEventListener('click', () => showUpload());

$('#filters').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-filter]');
  if (!btn) return;
  filter = btn.dataset.filter;
  for (const b of $('#filters').children) b.classList.toggle('active', b === btn);
  renderClaims();
  renderDocument();
});

function initFontScaler() {
  const SIZES = [14, 15.5, 17, 19, 21.5];
  let currentIdx = parseInt(localStorage.getItem('doc_font_idx') ?? '1', 10);
  if (isNaN(currentIdx) || currentIdx < 0 || currentIdx >= SIZES.length) currentIdx = 1;

  function applySize() {
    const sz = SIZES[currentIdx];
    document.documentElement.style.setProperty('--doc-font-size', `${sz}px`);
    localStorage.setItem('doc_font_idx', String(currentIdx));
    const resetBtn = $('#font-reset');
    if (resetBtn) resetBtn.textContent = currentIdx === 1 ? '100%' : `${Math.round((sz / 15.5) * 100)}%`;
  }

  $('#font-dec')?.addEventListener('click', () => {
    if (currentIdx > 0) { currentIdx--; applySize(); }
  });
  $('#font-inc')?.addEventListener('click', () => {
    if (currentIdx < SIZES.length - 1) { currentIdx++; applySize(); }
  });
  $('#font-reset')?.addEventListener('click', () => {
    currentIdx = 1;
    applySize();
  });

  applySize();
}

api('/api/config').then((c) => {
  if (c.thresholds) thresholds = c.thresholds;
  Object.assign(features, c.features ?? {}, { homeJurisdiction: c.homeJurisdiction });
  if (current) {
    renderSummary();
    renderClaims();
  }
});
// Clicking the model pill goes to the picker on the upload page.
$('#model-pill').addEventListener('click', async () => {
  if (current) await navigate(null);
  $('#model-picker').scrollIntoView({ behavior: 'smooth', block: 'center' });
});
loadModels();
loadGuidelines();
loadAnalyses();
const linked = location.hash.match(/^#review\/([0-9a-f-]{36})$/);
navigate(linked ? linked[1] : null, { push: false });
initTour();

// ---- first-visit notice ----------------------------------------------------------------
// What the tool is and isn't, and where the motion goes. Shown once per browser.
const NOTICE_KEY = 'motion_review_notice_seen';
const notice = $('#notice');
// Esc would skip it unread; it closes only with the button.
notice.addEventListener('cancel', (e) => e.preventDefault());
$('#notice-ok').addEventListener('click', () => {
  store(localStorage, NOTICE_KEY, '1');
  notice.close();
});
if (!stored(localStorage, NOTICE_KEY)) notice.showModal();
initFontScaler();

// ---- PDF report ----------------------------------------------------------------------------
// The browser's print dialog does the PDF ("Save as PDF"), so the review never leaves this computer.

$('#save-pdf').addEventListener('click', () => {
  if (!current) return;
  $('#print-report').replaceChildren(
    buildReport(current, { el, VERDICT_LABEL, CATEGORY_LABEL, citationStatusLabel, decisionLabel, sourceLabel, highlightOf, thresholds, motionNodes, bubbleText }),
  );
  // The PDF's suggested filename comes from the page title.
  const title = document.title;
  document.title = `${(current.name || 'motion').replace(/\.[a-z0-9]+$/i, '')} - review`;
  window.addEventListener('afterprint', () => { document.title = title; }, { once: true });
  window.print();
});
