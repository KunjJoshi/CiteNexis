// The intake questions and the filing plan built from the answers.
// Wording aims for about a 6th-grade reading level: short sentences, no jargon
// without an explanation next to it.

export const INTAKE_QUESTIONS = [
  {
    id: 'papers',
    prompt: 'What papers did you get?',
    help: 'Look at the top of the first page. Court papers have the court name and a case number.',
    type: 'choice',
    options: [
      { value: 'summons', label: 'Court papers: a Summons and a Complaint', hint: 'This means your landlord started a court case.' },
      { value: 'notice', label: 'A notice from my landlord only', hint: 'For example a 3-day, 30-day, or 60-day notice. No court name or case number.' },
      { value: 'judgment', label: 'A judgment, or a lockout notice from the sheriff or marshal', hint: 'This is the most urgent situation.' },
      { value: 'unsure', label: "I'm not sure", hint: "That's okay. We'll help you figure it out." },
    ],
  },
  {
    id: 'servedDate',
    prompt: 'What day did you get the court papers?',
    help: 'Use the day they were handed to you, left at your home, or mailed. Your deadline counts from this day.',
    type: 'date',
    showIf: (a) => a.papers === 'summons',
  },
  {
    id: 'issues',
    prompt: 'Do any of these describe your situation?',
    help: 'Pick all that fit. These can become defenses — reasons the court should not evict you.',
    type: 'multi',
    showIf: (a) => a.papers === 'summons' || a.papers === 'unsure',
    options: [
      { value: 'repairs', label: 'My home needed repairs that the landlord did not make', hint: 'Mold, leaks, no heat, pests, broken locks, unsafe wiring…' },
      { value: 'retaliation', label: 'The eviction started after I complained or asked for repairs' },
      { value: 'rentPaid', label: 'I paid the rent, or tried to and the landlord refused it' },
      { value: 'noticeProblem', label: 'I never got a notice, or the notice seemed wrong' },
      { value: 'discrimination', label: 'I think I am being treated unfairly because of who I am' },
    ],
  },
  {
    id: 'feeHelp',
    prompt: 'Would paying a court filing fee be hard for you right now?',
    help: 'Many people qualify to skip the fee. Asking is free.',
    type: 'choice',
    showIf: (a) => a.papers === 'summons',
    options: [
      { value: 'yes', label: 'Yes, it would be hard' },
      { value: 'no', label: 'No, I can pay it' },
      { value: 'unsure', label: "I'm not sure" },
    ],
  },
  {
    id: 'caseDetails',
    prompt: 'Copy a few details from your court papers',
    help: 'We use these only on this computer, to catch typos before you submit. You can skip any you do not have.',
    type: 'details',
    showIf: (a) => a.papers === 'summons',
    fields: [
      { id: 'fullName', label: 'Your name, exactly as it appears on the papers' },
      { id: 'caseNumber', label: 'Case number' },
      { id: 'landlordName', label: 'Landlord or company suing you (the Plaintiff)' },
      { id: 'deadlineDaysFromSummons', label: 'Days to respond, if your summons says (for example 5 or 10)', inputType: 'number' },
    ],
  },
];

export function visibleQuestions(answers) {
  return INTAKE_QUESTIONS.filter((q) => !q.showIf || q.showIf(answers));
}

// Documents and evidence, keyed by id. `keywords` match attached file names.
export const DOCUMENTS = {
  summons: {
    title: 'Copy of the Summons and Complaint you received',
    why: 'You need the case number, names, and deadline from these papers.',
    keywords: ['summons', 'complaint'],
    attach: false,
  },
  answer: {
    title: 'Your completed Answer form (signed)',
    why: 'This is your official response. Without it, the landlord can win automatically.',
    keywords: ['answer', 'response', 'ud-105', 'ud105'],
    attach: true,
    lead: true,
  },
  feeWaiver: {
    title: 'Fee waiver request (signed)',
    why: 'Lets the court skip your filing fee if you qualify.',
    keywords: ['fee', 'waiver', 'fw-001', 'fw001'],
    attach: true,
  },
  repairRequests: {
    title: 'Your repair requests (texts, emails, letters, or notes with dates)',
    why: 'Shows the landlord knew about the problems.',
    keywords: ['repair', 'request', 'letter', 'text', 'email', 'message', 'maintenance'],
    attach: false,
  },
  conditionPhotos: {
    title: 'Dated photos or videos of the problems',
    why: 'Shows the judge what you have been living with.',
    keywords: ['photo', 'picture', 'image', 'mold', 'leak', 'pest', 'condition', 'exhibit'],
    attach: false,
  },
  inspectionReport: {
    title: 'Code inspection or health department report (if you have one)',
    why: 'An official report is strong proof of poor conditions.',
    keywords: ['inspection', 'code', 'violation', 'health', 'report'],
    attach: false,
    optional: true,
  },
  complaintRecords: {
    title: 'Proof you complained (to the landlord, city, or a tenant group) and when',
    why: 'Timing matters for a retaliation defense: complaint first, eviction after.',
    keywords: ['complaint', 'report', 'code', 'letter', 'email', 'retaliation'],
    attach: false,
  },
  rentProof: {
    title: 'Rent receipts, bank records, or money order stubs',
    why: 'Shows you paid or offered to pay.',
    keywords: ['receipt', 'rent', 'payment', 'bank', 'money order', 'ledger'],
    attach: false,
  },
  noticeCopy: {
    title: 'The notice your landlord gave you (or a note saying you never got one)',
    why: 'Mistakes in the notice can be a defense.',
    keywords: ['notice', '3-day', '30-day', '60-day', 'quit'],
    attach: false,
  },
  lease: {
    title: 'Your lease or rental agreement (if you have one)',
    why: 'Shows the rent amount and who is responsible for repairs.',
    keywords: ['lease', 'rental agreement', 'agreement'],
    attach: false,
    optional: true,
  },
};

const ISSUE_DOCS = {
  repairs: ['repairRequests', 'conditionPhotos', 'inspectionReport'],
  retaliation: ['complaintRecords', 'repairRequests'],
  rentPaid: ['rentProof'],
  noticeProblem: ['noticeCopy'],
  discrimination: [],
};

export function documentIdsFor(answers) {
  const ids = new Set(['summons', 'lease']);
  if (answers.papers === 'summons') ids.add('answer');
  if (answers.feeHelp === 'yes' || answers.feeHelp === 'unsure') ids.add('feeWaiver');
  for (const issue of answers.issues || []) {
    for (const id of ISSUE_DOCS[issue] || []) ids.add(id);
  }
  return [...ids];
}

const DEFENSE_TEXT = {
  repairs: 'Poor living conditions: check the box about the landlord not keeping the home livable (often called the "habitability" defense). List each problem and when you reported it.',
  retaliation: 'Retaliation: check the box saying the landlord is evicting you because you complained or asked for repairs. Include the dates.',
  rentPaid: 'Rent paid or offered: check the box saying you paid, or offered and the landlord refused.',
  noticeProblem: 'Notice problems: check the box saying the notice was missing, wrong, or not delivered properly.',
  discrimination: 'Discrimination: check the box about discrimination and describe what happened. A legal aid office can help a lot with this one.',
};

/**
 * Build the step-by-step plan. Each step: { id, title, body, actions[], docs[], urgent? }
 */
export function buildPlan(answers, profile) {
  if (answers.papers === 'judgment') return judgmentPlan();
  if (answers.papers === 'notice') return noticePlan(answers);
  if (answers.papers === 'unsure') return unsurePlan();
  return summonsPlan(answers, profile);
}

function summonsPlan(answers, profile) {
  const answerForm = formLabel(profile.forms.answer);
  const steps = [];

  steps.push({
    id: 'deadline',
    title: 'Know your deadline',
    body: 'You must file your response (called an "Answer") before the deadline on your summons. If you miss it, the landlord can win without a hearing. Filing on time keeps your right to tell your side.',
    actions: [
      'Find the number of days on your summons and enter it in "Your details" if you have not.',
      'Plan to file at least one day early. Websites can be slow on the last day.',
    ],
    urgent: true,
  });

  if (answers.feeHelp === 'yes' || answers.feeHelp === 'unsure') {
    steps.push({
      id: 'feeWaiver',
      title: 'Ask the court to waive your fee',
      body: `Fill out the ${formLabel(profile.forms.feeWaiver)}. You can file it at the same time as your Answer. If you get public benefits or have low income, you will likely qualify.`,
      actions: ['Have your income and monthly expenses ready.', 'Sign the form before you upload it.'],
      docs: ['feeWaiver'],
    });
  }

  const defenses = (answers.issues || []).map((issue) => DEFENSE_TEXT[issue]).filter(Boolean);
  steps.push({
    id: 'answer',
    title: `Fill out your ${answerForm}`,
    body: 'This form is where you tell the court your side. Use your name and case number exactly as they appear on the summons.',
    actions: [
      'Copy the case number and names exactly from the summons.',
      ...defenses,
      'Write facts with dates: what happened, when you told the landlord, and what they did.',
      'Sign and date the form.',
    ],
    docs: ['answer', 'summons'],
  });

  const evidenceDocs = documentIdsFor(answers).filter((id) => !['answer', 'feeWaiver', 'summons'].includes(id));
  steps.push({
    id: 'evidence',
    title: 'Gather your proof',
    body: 'Collect papers and photos that back up your side. You usually bring these to the hearing. Only upload them now if the court website asks for them.',
    actions: ['Put your photos in date order.', 'Make copies. Keep the originals safe.'],
    docs: evidenceDocs,
  });

  steps.push({
    id: 'portal',
    title: 'Fill in the court e-filing website',
    body: 'E-filing websites ask the same few things in different ways. These are the choices tenants most often get wrong.',
    actions: [
      'Choose to file into an EXISTING case. Do not start a new case — your landlord already did.',
      'Your role is "Defendant" (or "Respondent"). The landlord is the "Plaintiff".',
      'For the filing type, look for "Answer" or "Response" under eviction / unlawful detainer.',
      'Upload your Answer as the main (lead) document. Attach the fee waiver as its own document if the site allows.',
      'Upload PDF files that are not password-protected.',
    ],
    docs: ['answer'],
  });

  steps.push({
    id: 'check',
    title: 'Check everything before you press Submit',
    body: 'Open the "Check" tab. It reads the form on your screen and points out boxes that look empty or mistyped. Nothing is sent to the court until you press Submit on the court website.',
    actions: ['Fix anything marked "Must fix".', 'Look over anything marked "Please double-check".'],
  });

  steps.push({
    id: 'after',
    title: 'After you file',
    body: 'Save your confirmation. The court may reject a filing for small mistakes — if that happens, fix it and file again right away.',
    actions: [
      'Download or screenshot the filing confirmation and receipt.',
      'Check your email (and spam folder) for an "accepted" or "rejected" message.',
      `Serve the landlord (or their lawyer) a copy, and file the ${formLabel(profile.forms.proofOfService)} if your court requires it.`,
      'Write down your hearing date when you get it. Go to the hearing — bring your proof.',
    ],
  });

  return { steps, summary: 'You have a court case. Your most important job is to file an Answer before your deadline.' };
}

function noticePlan(answers) {
  return {
    summary: 'There is no court case yet, so there is nothing to e-file today. You still have rights, and acting now helps.',
    steps: [
      {
        id: 'notCourtYet',
        title: 'A notice is not an eviction',
        body: 'Only a judge can order you to leave. Your landlord cannot change the locks, remove your things, or shut off utilities to force you out.',
        actions: ['Keep the notice in a safe place.', 'Write down the date and how you received it.'],
        docs: ['noticeCopy'],
      },
      {
        id: 'documentConditions',
        title: 'Write down the repair problems',
        body: 'If your home needs repairs, ask for them in writing (text or email is fine) and keep a copy. Take dated photos.',
        actions: ['Send a short written repair request today.', 'Photograph each problem.'],
        docs: ['repairRequests', 'conditionPhotos', 'inspectionReport'],
      },
      {
        id: 'legalHelp',
        title: 'Talk to free legal help now',
        body: 'Legal aid is most helpful before a court case starts. Many areas also have a "right to counsel" program for tenants.',
        actions: ['Visit lawhelp.org to find free legal help near you.'],
      },
      {
        id: 'watchMail',
        title: 'Watch for court papers',
        body: 'If you get a Summons and Complaint, your response deadline starts that day. Come back and choose "Court papers" so we can help you file.',
        actions: [],
      },
    ],
  };
}

function judgmentPlan() {
  return {
    summary: 'This is urgent, but you may still have options. Get help today.',
    steps: [
      {
        id: 'callNow',
        title: 'Contact legal aid or the court self-help center today',
        body: 'There may be ways to pause a lockout or undo a judgment — for example asking the court to set aside the judgment or delay the lockout. These have very short deadlines.',
        actions: ['Visit lawhelp.org or call 211 for help near you.', 'Bring the judgment or lockout notice with you.'],
        urgent: true,
      },
      {
        id: 'readNotice',
        title: 'Find the lockout date',
        body: 'The lockout notice lists the earliest day the sheriff or marshal can come. Write it down.',
        actions: [],
        docs: ['noticeCopy'],
      },
      {
        id: 'portalHelp',
        title: 'If you are filing a motion online',
        body: 'Use the "Ask" tab while you are on the court website. It can explain what each box on the page means.',
        actions: ['File into your existing case using your case number.'],
      },
    ],
  };
}

function unsurePlan() {
  return {
    summary: "Let's figure out what you have.",
    steps: [
      {
        id: 'identify',
        title: 'Look at the first page of your papers',
        body: 'Court papers have the name of a court at the top and a case number. A landlord notice usually does not.',
        actions: ['If you see "Summons" or a case number, go back and choose "Court papers".', 'If not, choose "A notice from my landlord only".'],
      },
      {
        id: 'ask',
        title: 'Ask us',
        body: 'Open the "Ask" tab and describe what the paper says at the top. We will help you tell.',
        actions: [],
      },
    ],
  };
}

function formLabel(form) {
  if (!form) return 'form';
  return form.code ? `${form.name} (${form.code})` : form.name;
}
