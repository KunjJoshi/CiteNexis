// Side panel: the main interface. Three tabs:
//   My plan — a short intake, then a step-by-step filing plan
//   Check   — reads the court form on screen and flags likely mistakes
//   Ask     — chatbot that answers using the text of the current court page

import { h, clear, renderMarkdown } from './dom.js';
import { MSG, CHAT_PORT } from '../lib/messages.js';
import { getSettings, saveSettings, getCase, saveCase, resetCase, caseContext } from '../lib/storage.js';
import { getProfile, resolveDeadlineRule } from '../data/court-profiles.js';
import { visibleQuestions, buildPlan, DOCUMENTS } from '../data/workflows.js';
import { computeAnswerDeadline, formatFriendlyDate } from '../lib/deadlines.js';
import { validateForm } from '../lib/validators.js';
import { checkPacket } from '../lib/document-checker.js';

const panels = {
  guide: document.getElementById('panel-guide'),
  check: document.getElementById('panel-check'),
  chat: document.getElementById('panel-chat'),
};

const state = {
  tab: 'guide',
  settings: null,
  profile: null,
  caseState: null,
  intakeIndex: 0,
  openStep: null,
  check: { running: false, result: null, packet: null, error: null },
  chat: { history: [], items: [], busy: false, port: null },
};

// ---------------------------------------------------------------- setup

async function init() {
  state.settings = await getSettings();
  state.profile = getProfile(state.settings.courtProfile);
  state.caseState = await getCase();

  for (const button of document.querySelectorAll('[role="tab"]')) {
    button.addEventListener('click', () => selectTab(button.id.replace('tab-', '')));
    button.addEventListener('keydown', onTabKeydown);
  }

  chrome.storage.onChanged.addListener(async (changes) => {
    if (changes.settings) {
      state.settings = await getSettings();
      state.profile = getProfile(state.settings.courtProfile);
      render();
    }
  });

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.type === MSG.PAGE_UPDATED && state.tab === 'check' && state.check.result) {
      activeTabId().then((tabId) => {
        if (sender.tab?.id === tabId) runCheck({ quiet: true });
      });
    }
  });

  // A different page means old check results no longer apply.
  chrome.tabs.onActivated.addListener(() => resetCheck());
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'complete' && tabId === state.check.tabId) resetCheck();
  });

  render();
}

function resetCheck() {
  state.check = { running: false, result: null, packet: null, error: null };
  if (state.tab === 'check') renderCheck();
}

function selectTab(name) {
  state.tab = name;
  for (const [key, panel] of Object.entries(panels)) {
    panel.hidden = key !== name;
    document.getElementById(`tab-${key}`).setAttribute('aria-selected', String(key === name));
  }
  render();
  if (name === 'check' && !state.check.result && !state.check.running) runCheck();
}

function onTabKeydown(event) {
  const order = ['guide', 'check', 'chat'];
  const current = order.indexOf(event.currentTarget.id.replace('tab-', ''));
  let next = null;
  if (event.key === 'ArrowRight') next = order[(current + 1) % order.length];
  if (event.key === 'ArrowLeft') next = order[(current + order.length - 1) % order.length];
  if (next) {
    selectTab(next);
    document.getElementById(`tab-${next}`).focus();
  }
}

function render() {
  if (state.tab === 'guide') renderGuide();
  if (state.tab === 'check') renderCheck();
  if (state.tab === 'chat') renderChat();
}

async function activeTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

async function updateCase(patch) {
  state.caseState = await saveCase(patch);
}

function deadlineInfo() {
  const answers = state.caseState.answers;
  if (answers.papers !== 'summons') return null;
  const rule = resolveDeadlineRule(state.profile, answers.caseDetails || {});
  return { rule, result: computeAnswerDeadline(answers.servedDate, rule) };
}

// ---------------------------------------------------------------- My plan

function renderGuide() {
  const panel = clear(panels.guide);
  if (!state.caseState.intakeDone) {
    panel.append(renderIntake());
    return;
  }
  panel.append(renderPlan());
}

function renderIntake() {
  const answers = state.caseState.answers;
  const questions = visibleQuestions(answers);
  state.intakeIndex = Math.min(state.intakeIndex, questions.length - 1);
  const question = questions[state.intakeIndex];
  const position = state.intakeIndex + 1;

  const next = async (patch) => {
    const updated = { ...state.caseState.answers, ...patch };
    await updateCase({ answers: updated });
    const remaining = visibleQuestions(updated);
    if (state.intakeIndex + 1 >= remaining.length) {
      await updateCase({ intakeDone: true });
      state.intakeIndex = 0;
    } else {
      state.intakeIndex += 1;
    }
    renderGuide();
    panels.guide.querySelector('h2, button')?.focus();
  };

  const body = h('div', { class: 'card' },
    state.intakeIndex === 0 ? h('p', { class: 'muted' }, 'A few quick questions so we can show only the steps that apply to you. Your answers stay on this computer.') : null,
    h('div', { class: 'progress' }, `Question ${position} of ${questions.length}`),
    h('div', { class: 'progress-bar', 'aria-hidden': 'true' }, h('span', { style: `width:${(position / questions.length) * 100}%` })),
    h('h2', { tabindex: '-1' }, question.prompt),
    question.help ? h('p', { class: 'muted' }, question.help) : null,
    renderQuestionInput(question, answers, next),
  );

  const nav = h('div', { class: 'row row--between' },
    state.intakeIndex > 0
      ? h('button', { class: 'btn btn--link', onClick: () => { state.intakeIndex -= 1; renderGuide(); } }, '← Back')
      : h('span'),
  );
  return h('div', {}, body, nav);
}

function renderQuestionInput(question, answers, next) {
  if (question.type === 'choice') {
    return h('div', { class: 'choice-list' },
      question.options.map((option) => h('button', {
        class: 'choice',
        'aria-pressed': String(answers[question.id] === option.value),
        onClick: () => next({ [question.id]: option.value }),
      }, h('strong', {}, option.label), option.hint ? h('span', {}, option.hint) : null)),
    );
  }

  if (question.type === 'multi') {
    const selected = new Set(answers[question.id] || []);
    return h('div', {},
      h('div', { class: 'choice-list' },
        question.options.map((option) => h('label', { class: 'choice' },
          h('input', {
            type: 'checkbox',
            checked: selected.has(option.value),
            onChange: (e) => (e.target.checked ? selected.add(option.value) : selected.delete(option.value)),
          }),
          h('strong', {}, option.label),
          option.hint ? h('span', {}, option.hint) : null,
        )),
      ),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--primary', onClick: () => next({ [question.id]: [...selected] }) }, 'Continue'),
        h('button', { class: 'btn', onClick: () => next({ [question.id]: [] }) }, 'None of these'),
      ),
    );
  }

  if (question.type === 'date') {
    const input = h('input', { type: 'date', id: 'intake-date', value: answers[question.id] || '', max: new Date().toISOString().slice(0, 10) });
    return h('div', {},
      h('label', { for: 'intake-date', class: 'visually-hidden' }, question.prompt),
      input,
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--primary', onClick: () => next({ [question.id]: input.value }) }, 'Continue'),
        h('button', { class: 'btn', onClick: () => next({ [question.id]: '' }) }, "I don't know"),
      ),
    );
  }

  if (question.type === 'details') {
    const values = { ...(answers.caseDetails || {}) };
    return h('div', {},
      question.fields.map((field) => h('div', { class: 'field' },
        h('label', { for: `detail-${field.id}` }, field.label),
        h('input', {
          id: `detail-${field.id}`,
          type: field.inputType || 'text',
          value: values[field.id] || '',
          autocomplete: 'off',
          onInput: (e) => { values[field.id] = e.target.value; },
        }),
      )),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn--primary', onClick: () => next({ caseDetails: values }) }, 'Save and see my plan'),
        h('button', { class: 'btn', onClick: () => next({}) }, 'Skip for now'),
      ),
    );
  }
  return h('p', {}, 'Unknown question type.');
}

function renderDeadlineCard() {
  const info = deadlineInfo();
  if (!info) return null;
  const { rule, result } = info;

  if (result.status === 'unknown') {
    return h('div', { class: 'card deadline' },
      h('h2', {}, 'Your deadline'),
      h('p', {}, !state.caseState.answers.servedDate
        ? 'Add the day you got the court papers and we will count your deadline.'
        : 'Your summons says how many days you have to respond. Add that number in "Your details" and we will count it for you.'),
      h('button', { class: 'btn', onClick: () => editIntake('caseDetails') }, 'Add details'),
    );
  }

  const messages = {
    ok: `${result.daysLeft} days left`,
    soon: `Only ${result.daysLeft} day${result.daysLeft === 1 ? '' : 's'} left`,
    today: 'Today is the last day',
    passed: 'The usual deadline may have passed',
  };
  return h('div', { class: `card deadline deadline--${result.status}`, role: result.status === 'ok' ? null : 'alert' },
    h('div', { class: 'muted small' }, 'Estimated last day to file your Answer'),
    h('div', { class: 'deadline__big' }, formatFriendlyDate(result.deadline)),
    h('p', {}, h('strong', {}, messages[result.status]),
      ` — ${rule.days} ${rule.countType === 'court' ? 'court days (weekdays, not counting court holidays)' : 'days'} after ${formatFriendlyDate(result.served)}.`),
    result.status === 'passed'
      ? h('p', {}, 'Please still file as soon as you can, and contact the court self-help center or legal aid today — you may still have options.')
      : null,
    h('p', { class: 'muted small' }, state.profile.verifyNote),
  );
}

function editIntake(questionId) {
  const questions = visibleQuestions(state.caseState.answers);
  state.intakeIndex = Math.max(0, questions.findIndex((q) => q.id === questionId));
  updateCase({ intakeDone: false }).then(renderGuide);
}

function renderPlan() {
  const answers = state.caseState.answers;
  const plan = buildPlan(answers, state.profile);
  const stepsDone = state.caseState.stepsDone;
  const doneCount = plan.steps.filter((s) => stepsDone[s.id]).length;
  if (state.openStep === null) state.openStep = plan.steps.find((s) => !stepsDone[s.id])?.id;

  const steps = plan.steps.map((step, index) => {
    const done = !!stepsDone[step.id];
    const open = state.openStep === step.id;
    const bodyId = `step-body-${step.id}`;
    return h('div', { class: `card step${done ? ' step--done' : ''}${step.urgent && !done ? ' step--urgent' : ''}` },
      h('button', {
        class: 'step__head',
        'aria-expanded': String(open),
        'aria-controls': bodyId,
        onClick: () => { state.openStep = open ? '' : step.id; renderGuide(); },
      },
      h('span', { class: 'step__num', 'aria-hidden': 'true' }, done ? '✓' : String(index + 1)),
      h('span', { class: 'step__title' }, step.title),
      step.urgent && !done ? h('span', { class: 'pill pill--warning' }, 'Important') : null),
      open ? h('div', { class: 'step__body', id: bodyId },
        h('p', {}, step.body),
        step.actions?.length ? h('ul', {}, step.actions.map((a) => h('li', {}, a))) : null,
        step.docs?.length ? renderDocChecklist(step.docs) : null,
        h('div', { class: 'row' },
          h('button', {
            class: done ? 'btn' : 'btn btn--primary',
            onClick: async () => {
              await updateCase({ stepsDone: { ...stepsDone, [step.id]: !done } });
              state.openStep = done ? step.id : plan.steps.find((s) => !state.caseState.stepsDone[s.id])?.id;
              renderGuide();
            },
          }, done ? 'Mark as not done' : 'I did this'),
          h('button', { class: 'btn', onClick: () => askAbout(`Can you help me with this step: "${step.title}"? What exactly do I do on this page?`) }, 'Ask about this step'),
          step.id === 'check' ? h('button', { class: 'btn', onClick: () => selectTab('check') }, 'Open Check') : null,
        ),
      ) : null,
    );
  });

  return h('div', {},
    h('div', { class: 'card' },
      h('p', {}, h('strong', {}, plan.summary)),
      h('p', { class: 'muted small' }, `${doneCount} of ${plan.steps.length} steps done`),
    ),
    renderDeadlineCard(),
    steps,
    h('div', { class: 'row' },
      h('button', { class: 'btn btn--link', onClick: () => editIntake('caseDetails') }, 'Edit my details'),
      h('button', {
        class: 'btn btn--link',
        onClick: async () => {
          if (!confirm('Start over? This clears your answers and progress on this computer.')) return;
          state.caseState = await resetCase();
          state.intakeIndex = 0;
          state.openStep = null;
          renderGuide();
        },
      }, 'Start over'),
    ),
  );
}

function renderDocChecklist(docIds) {
  const checklist = state.caseState.checklist;
  return h('div', {},
    h('h3', {}, 'Papers for this step'),
    h('ul', { class: 'doc-list' }, docIds.map((id) => {
      const doc = DOCUMENTS[id];
      const inputId = `doc-${id}-${Math.random().toString(36).slice(2, 7)}`;
      return h('li', {},
        h('input', {
          type: 'checkbox',
          id: inputId,
          checked: !!checklist[id],
          onChange: (e) => updateCase({ checklist: { ...state.caseState.checklist, [id]: e.target.checked } }),
        }),
        h('div', {},
          h('label', { for: inputId }, doc.title, doc.optional ? h('span', { class: 'muted' }, ' (if you have it)') : null),
          h('div', { class: 'muted small' }, doc.why),
        ),
      );
    })),
  );
}

// ---------------------------------------------------------------- Check

async function runCheck({ quiet = false } = {}) {
  if (!quiet) {
    state.check.running = true;
    renderCheck();
  }
  try {
    const tabId = await activeTabId();
    const snapshot = tabId ? await chrome.runtime.sendMessage({ type: MSG.GET_SNAPSHOT, tabId }) : null;
    if (!snapshot) {
      state.check = { running: false, result: null, packet: null, error: "We can't read this page. Open your court's e-filing website in this tab and try again." };
      renderCheck();
      return;
    }
    const info = deadlineInfo();
    const ctx = caseContext(state.caseState, state.profile, info?.rule);
    const result = validateForm(snapshot.fields, ctx);
    const packet = checkPacket({
      answers: state.caseState.answers,
      files: snapshot.files,
      checklist: state.caseState.checklist,
      profile: state.profile,
    });
    state.check = { running: false, result, packet, error: null, tabId };
    syncHighlights();
  } catch (error) {
    console.error(error);
    state.check = { running: false, result: null, packet: null, error: 'Something went wrong while checking this page. Please try again.' };
  }
  renderCheck();
}

function allIssues() {
  const { result, packet } = state.check;
  if (!result) return [];
  const issues = [...result.issues, ...(packet?.fileIssues || [])];
  if (packet?.leadMissing) {
    issues.push({ fieldKey: null, label: 'Your Answer', severity: 'warning',
      message: 'We see files attached, but none of them look like your Answer form.',
      fix: 'Make sure your signed Answer is attached, usually as the main (lead) document. Naming the file "Answer.pdf" helps.' });
  }
  return issues;
}

function syncHighlights() {
  const tabId = state.check.tabId;
  if (!tabId) return;
  const message = state.settings.highlightOnPage
    ? { type: MSG.HIGHLIGHT, issues: allIssues().filter((i) => i.severity !== 'info') }
    : { type: MSG.CLEAR_HIGHLIGHTS };
  chrome.tabs.sendMessage(tabId, message).catch(() => {});
}

function renderCheck() {
  const panel = clear(panels.check);
  const { running, result, packet, error } = state.check;

  panel.append(h('div', { class: 'row', style: 'margin-top:0;margin-bottom:12px' },
    h('button', { class: 'btn btn--primary', onClick: () => runCheck(), disabled: running }, running ? 'Checking…' : result ? 'Check again' : 'Check this page'),
    h('label', { class: 'toggle' },
      h('input', {
        type: 'checkbox',
        checked: state.settings.highlightOnPage,
        onChange: async (e) => {
          state.settings = await saveSettings({ highlightOnPage: e.target.checked });
          syncHighlights();
        },
      }),
      'Mark problems on the page'),
  ));

  if (error) {
    panel.append(h('div', { class: 'card banner banner--warning' }, h('span', { class: 'banner__icon', 'aria-hidden': 'true' }, 'ℹ️'), h('p', {}, error)));
    return;
  }
  if (!result) {
    panel.append(h('div', { class: 'card' },
      h('p', {}, 'Open your court\'s e-filing page, fill it in, then press "Check this page".'),
      h('p', { class: 'muted' }, 'We look for empty required boxes, typos in your case number, name, email, and dates, wrong choices (like picking "Plaintiff"), and file problems such as locked PDFs. Nothing is changed or submitted.'),
    ));
    return;
  }

  const issues = allIssues();
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const tips = issues.filter((i) => i.severity === 'info');

  let banner;
  if (errors.length) {
    banner = h('div', { class: 'card banner banner--error', role: 'status' },
      h('span', { class: 'banner__icon', 'aria-hidden': 'true' }, '✋'),
      h('div', {}, h('strong', {}, `${errors.length} thing${errors.length === 1 ? '' : 's'} to fix before you submit.`),
        h('p', { class: 'small', style: 'margin:4px 0 0' }, 'These are common and easy to fix. Tap one to jump to it.')));
  } else if (warnings.length) {
    banner = h('div', { class: 'card banner banner--warning', role: 'status' },
      h('span', { class: 'banner__icon', 'aria-hidden': 'true' }, '👀'),
      h('div', {}, h('strong', {}, 'No must-fix problems found.'),
        h('p', { class: 'small', style: 'margin:4px 0 0' }, `Please double-check ${warnings.length} thing${warnings.length === 1 ? '' : 's'} below.`)));
  } else {
    banner = h('div', { class: 'card banner banner--ok', role: 'status' },
      h('span', { class: 'banner__icon', 'aria-hidden': 'true' }, '✅'),
      h('div', {}, h('strong', {}, 'Looks good — we did not find any problems.'),
        h('p', { class: 'small', style: 'margin:4px 0 0' }, `We checked ${result.checkedFields} boxes. Read everything over once more before you press Submit.`)));
  }
  panel.append(banner);

  panel.append(...[
    issueGroup('Must fix', errors),
    issueGroup('Please double-check', warnings),
    issueGroup('Tips', tips),
  ].filter(Boolean));

  if (packet) panel.append(renderPacket(packet));

  const deadline = deadlineInfo();
  if (deadline?.result.deadline) {
    panel.append(h('p', { class: 'muted small' }, `Reminder: file by ${formatFriendlyDate(deadline.result.deadline)} (estimate).`));
  }
}

function issueGroup(title, issues) {
  if (!issues.length) return null;
  return h('div', { class: 'issue-group' },
    h('h3', {}, title),
    issues.map((item) => h('button', {
      class: `issue issue--${item.severity}`,
      onClick: () => item.fieldKey && state.check.tabId && chrome.tabs.sendMessage(state.check.tabId, { type: MSG.FOCUS_FIELD, key: item.fieldKey }).catch(() => {}),
    },
    h('span', { class: 'issue__label' }, item.label),
    h('span', {}, item.message),
    item.fix ? h('span', { class: 'issue__fix' }, item.fix) : null,
    item.fieldKey ? h('span', { class: 'issue__go' }, 'Show me on the page →') : null)),
  );
}

function renderPacket(packet) {
  const statusPill = {
    attached: h('span', { class: 'pill pill--ok' }, 'Attached'),
    ready: h('span', { class: 'pill pill--info' }, 'Ready'),
    optional: h('span', { class: 'pill pill--info' }, 'If you have it'),
    missing: h('span', { class: 'pill pill--warning' }, 'Not yet'),
  };
  const upload = packet.documents.filter((d) => d.attach);
  const evidence = packet.documents.filter((d) => !d.attach);

  const row = (doc) => h('li', {},
    h('div', { style: 'flex:1' },
      h('div', {}, doc.title),
      doc.attached.length ? h('div', { class: 'muted small' }, `Found: ${doc.attached.join(', ')}`) : h('div', { class: 'muted small' }, doc.why)),
    statusPill[doc.status]);

  return h('div', { class: 'card' },
    h('h2', {}, 'Your filing packet'),
    upload.length ? h('div', {},
      h('h3', {}, 'Upload to the court website'),
      h('ul', { class: 'doc-list' }, upload.map(row))) : null,
    evidence.length ? h('div', {},
      h('h3', {}, 'Proof to bring to your hearing'),
      h('p', { class: 'muted small' }, 'Usually you do not upload these now. Check them off in "My plan" when you have them.'),
      h('ul', { class: 'doc-list' }, evidence.map(row))) : null,
  );
}

// ---------------------------------------------------------------- Ask

const SUGGESTIONS = [
  'What does this page want me to do?',
  'Which filing type should I pick?',
  'How do I attach my photos of the repairs?',
  'What happens if I miss my deadline?',
  'What does this error message mean?',
];

function situationSummary() {
  const answers = state.caseState.answers;
  if (!state.caseState.intakeDone || !answers.papers) return 'They have not answered the intake questions yet.';
  const parts = [];
  const papers = {
    summons: 'They were served a Summons and Complaint (an eviction case is open).',
    notice: 'They received a landlord notice; no court case yet.',
    judgment: 'They have a judgment or lockout notice (urgent).',
    unsure: 'They are not sure what papers they received.',
  };
  parts.push(papers[answers.papers]);
  if (answers.issues?.length) parts.push(`Issues they reported: ${answers.issues.join(', ')}.`);
  if (answers.feeHelp === 'yes') parts.push('Paying the filing fee would be hard for them.');
  const deadline = deadlineInfo();
  if (deadline?.result.deadline) parts.push(`Estimated answer deadline: ${deadline.result.deadline} (${deadline.result.daysLeft} days from today).`);
  parts.push(`Court profile: ${state.profile.label}.`);
  const plan = buildPlan(answers, state.profile);
  const nextStep = plan.steps.find((s) => !state.caseState.stepsDone[s.id]);
  if (nextStep) parts.push(`Their next step in the plan: "${nextStep.title}".`);
  return parts.join(' ');
}

function askAbout(question) {
  selectTab('chat');
  sendQuestion(question);
}

function connectChat() {
  if (state.chat.port) return state.chat.port;
  const port = chrome.runtime.connect({ name: CHAT_PORT });
  port.onMessage.addListener(onChatMessage);
  port.onDisconnect.addListener(() => {
    state.chat.port = null;
    if (state.chat.busy) finishTurn({ kind: 'error', text: 'The connection was interrupted. Please ask again.' });
  });
  state.chat.port = port;
  return port;
}

let pendingUserTurn = null;
let pendingSources = [];

function onChatMessage(message) {
  const current = state.chat.items[state.chat.items.length - 1];
  switch (message.type) {
    case 'context':
      pendingUserTurn = message.userTurn;
      pendingSources = message.sources;
      break;
    case 'delta':
      current.text += message.text;
      updateStreamingBubble(current);
      break;
    case 'done':
      // Keep history append-only: the exact user turn we sent, then Claude's full reply.
      state.chat.history.push(pendingUserTurn, message.assistantTurn);
      current.sources = pendingSources;
      finishTurn();
      break;
    case 'refused':
      finishTurn({ kind: 'notice', text: message.notice });
      break;
    case 'offline':
      finishTurn({ kind: 'offline', passages: message.passages });
      break;
    case 'error':
      finishTurn({ kind: 'error', text: message.message, passages: message.passages });
      break;
    case 'cancelled':
      finishTurn({ kind: 'notice', text: current.text ? '(Stopped.)' : 'Stopped.' });
      break;
    default:
      break;
  }
}

function finishTurn(replacement) {
  const current = state.chat.items[state.chat.items.length - 1];
  current.streaming = false;
  if (replacement) {
    // Failed or partial turns are shown but not kept in the AI's history.
    if (!current.text || replacement.kind !== 'notice') Object.assign(current, { text: '', ...replacement });
    else current.note = replacement.text;
  }
  state.chat.busy = false;
  pendingUserTurn = null;
  renderChat();
}

async function sendQuestion(text) {
  const question = text.trim();
  if (!question || state.chat.busy) return;
  state.chat.items.push({ role: 'user', text: question });
  state.chat.items.push({ role: 'assistant', text: '', streaming: true, kind: 'answer' });
  state.chat.busy = true;
  renderChat();

  connectChat().postMessage({
    type: 'ask',
    question,
    history: state.chat.history,
    tabId: await activeTabId(),
    situation: situationSummary(),
  });
}

function updateStreamingBubble(item) {
  const bubble = panels.chat.querySelector('[data-streaming]');
  if (!bubble) return renderChat();
  clear(bubble).append(renderMarkdown(item.text));
  bubble.classList.add('typing');
  const log = panels.chat.querySelector('.chat-log');
  log.scrollTop = log.scrollHeight;
}

function renderChatItem(item) {
  if (item.role === 'user') return h('div', { class: 'bubble bubble--user' }, item.text);

  if (item.kind === 'offline' || (item.kind === 'error' && item.passages?.length)) {
    return h('div', { class: `bubble bubble--${item.kind === 'error' ? 'error' : 'notice'}` },
      h('p', {}, item.kind === 'error' ? item.text : 'The AI helper is not set up yet (add an API key in Settings).'),
      item.passages?.length
        ? h('div', {}, h('p', {}, 'Here is what this page and our guide say that may help:'),
          item.passages.map((p) => h('div', { class: 'card', style: 'margin:8px 0 0;padding:10px' },
            h('div', { class: 'muted small' }, p.source === 'page' ? `On this page${p.heading ? ` — ${p.heading}` : ''}` : `Guide — ${p.heading}`),
            h('div', {}, p.text.length > 500 ? `${p.text.slice(0, 500)}…` : p.text))))
        : h('p', {}, 'We could not find anything about that on this page.'),
    );
  }
  if (item.kind === 'error') return h('div', { class: 'bubble bubble--error' }, item.text);
  if (item.kind === 'notice') return h('div', { class: 'bubble bubble--notice' }, item.text);

  const bubble = h('div', { class: `bubble bubble--assistant${item.streaming ? ' typing' : ''}`, 'data-streaming': item.streaming || null },
    item.text ? renderMarkdown(item.text) : h('span', { class: 'muted' }, 'Reading the page…'));
  const wrapper = h('div', {}, bubble);
  if (item.note) bubble.append(h('p', { class: 'muted small' }, item.note));
  if (item.sources?.length) {
    bubble.append(h('details', { class: 'sources' },
      h('summary', {}, 'Where this came from'),
      h('ul', {}, item.sources.map((s) => h('li', {}, s.source === 'page' ? `This page${s.heading ? `: ${s.heading}` : ''}` : `Guide: ${s.heading}`)))));
  }
  return wrapper;
}

function renderChat() {
  const draft = panels.chat.querySelector('#chat-input')?.value || '';
  const panel = clear(panels.chat);
  const log = h('div', { class: 'chat-log', 'aria-live': 'polite', 'aria-busy': String(state.chat.busy) },
    h('div', { class: 'bubble bubble--assistant' },
      h('p', {}, 'Hi. I can read this court page with you and explain any part of it.'),
      h('p', {}, 'Ask anything — there are no silly questions.')),
    state.chat.items.length === 0 ? h('div', { class: 'chips' },
      SUGGESTIONS.map((s) => h('button', { class: 'chip', onClick: () => sendQuestion(s) }, s))) : null,
    state.chat.items.map(renderChatItem),
  );

  const input = h('textarea', {
    id: 'chat-input',
    rows: 2,
    placeholder: 'Type your question…',
    value: draft,
    onKeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitInput();
      }
    },
  });

  const submitInput = () => {
    if (state.chat.busy || !input.value.trim()) return;
    const text = input.value;
    input.value = '';
    sendQuestion(text);
  };

  const composer = h('div', { class: 'composer' },
    h('label', { for: 'chat-input', class: 'visually-hidden' }, 'Your question'),
    input,
    state.chat.busy
      ? h('button', { class: 'btn', onClick: () => state.chat.port?.postMessage({ type: 'cancel' }) }, 'Stop')
      : h('button', { class: 'btn btn--primary', onClick: () => submitInput() }, 'Send'),
  );

  const footer = h('div', {},
    composer,
    h('p', { class: 'muted small privacy-note' },
      'To answer, the text of this court page is sent to an AI service. What you typed into the court form is not sent. Please don\'t type Social Security or bank numbers here.'),
    state.chat.history.length >= 20
      ? h('button', { class: 'btn btn--link small', onClick: () => { state.chat = { history: [], items: [], busy: false, port: state.chat.port }; renderChat(); } }, 'Start a new conversation')
      : null,
  );

  panel.append(log, footer);
  log.scrollTop = log.scrollHeight;
  if (!state.chat.busy) input.focus();
}

init();
