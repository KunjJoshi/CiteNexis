// A printable report of one review, saved as PDF through the browser's print dialog ("Save as PDF").
// It's built from the review already on the page, so nothing is sent anywhere. Only #print-report is
// printed (see the print styles in styles.css); the app itself is hidden while printing.

const dateTime = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }) : '';

/**
 * Build the report for review `r`. `ui` supplies the page's own helpers and labels, so the report says
 * exactly what the screen says.
 */
export function buildReport(r, ui) {
  const { el, VERDICT_LABEL, CATEGORY_LABEL, citationStatusLabel, decisionLabel, sourceLabel, highlightOf, thresholds, motionNodes, bubbleText } = ui;
  const s = r.summary ?? {};
  const claims = r.claims ?? [];
  const cites = r.citations ?? [];
  const citeById = new Map(cites.map((c) => [c.id, c]));
  const byScore = (x, y) => (x.assessment?.score ?? 101) - (y.assessment?.score ?? 101);
  const group = (h) => claims.filter((c) => highlightOf(c) === h).sort(byScore);
  const red = group('red');
  const yellow = group('yellow');
  const clear = claims.filter((c) => !['red', 'yellow'].includes(highlightOf(c)));
  const scored = claims.filter((c) => c.assessment);
  const avg = scored.length ? Math.round(scored.reduce((n, c) => n + c.assessment.score, 0) / scored.length) : '–';
  const decided = claims.filter((c) => c.review).length;
  const caseCites = cites.filter((c) => c.type !== 'statute');
  const badCases = caseCites.filter((c) => c.highlight === 'red').length;

  const fact = (label, value) => (value ? el('div.rp-fact', {}, el('dt', {}, label), el('dd', {}, value)) : null);

  const claimBlock = (c) => {
    const a = c.assessment;
    const h = highlightOf(c);
    const linked = (c.citationIds ?? []).map((id) => citeById.get(id)).filter(Boolean);
    return el(`section.rp-claim.rp-${h}`, {},
      el('div.rp-claim-head', {},
        el('span.rp-score', {}, a ? String(a.score) : '–'),
        el('span.rp-verdict', {}, a ? VERDICT_LABEL[a.verdict] ?? a.verdict : c.error ? 'Check failed' : 'Not checked'),
        el('span.rp-meta', {}, [CATEGORY_LABEL[c.category] ?? c.category, c.page ? `p. ${c.page}` : null].filter(Boolean).join(' · ')),
        c.review ? el('span.rp-decision', {}, `Judge: ${decisionLabel(c.review.decision)}`) : null,
      ),
      el('p.rp-claim-text', {}, c.claim),
      c.quote ? el('blockquote.rp-quote', {}, el('span.rp-label', {}, 'Motion says: '), `“${c.quote}”`) : null,
      a?.headline ? el('p.rp-finding', {}, a.headline) : null,
      a?.reasoning ? [el('h5', {}, `Analysis · ${a.confidence} confidence`), el('p', {}, a.reasoning)] : null,
      a?.pressure_test?.length ? [el('h5', {}, 'Points to check'), el('ul', {}, a.pressure_test.map((q) => el('li', {}, q)))] : null,
      a
        ? [
            el('h5', {}, 'Guideline evidence'),
            a.evidence?.length
              ? a.evidence.map((e) =>
                  el('div.rp-evidence', {},
                    el('div.rp-src', {}, el('span.rp-rel', {}, e.relation), ` · ${sourceLabel(c.passages ?? [], e.passage_id)}`),
                    el('blockquote', {}, `“${e.excerpt}”`),
                  ),
                )
              : el('p.rp-muted', {}, 'No guideline passage spoke to this claim.'),
          ]
        : null,
      linked.length
        ? [el('h5', {}, 'Citations'), el('ul.rp-cites', {}, linked.map((x) => el('li', {}, el('b', {}, `${x.normalized} · ${citationStatusLabel(x)}: `), x.headline)))]
        : null,
      bubbleText(c)
        ? [el('h5', {}, c.review.decision === 'edited' ? 'Suggestion (edited by judge)' : 'Suggestion (used by judge)'), el('p.rp-note', {}, bubbleText(c))]
        : null,
      c.review?.note ? [el('h5', {}, "Judge's note"), el('p.rp-note', {}, c.review.note)] : null,
      c.error ? el('p.rp-muted', {}, `Check failed: ${c.error}`) : null,
    );
  };

  const claimGroup = (title, cls, list) =>
    list.length ? [el(`h3.rp-group.${cls}`, {}, `${title} (${list.length})`), list.map(claimBlock)] : null;

  const check = r.citationCheck;
  return el('div.rp', {},
    el('header.rp-head', {},
      el('div.rp-kicker', {}, 'Motion Review · report'),
      el('h1', {}, s.title || r.name || 'Motion'),
      el('dl.rp-facts', {},
        fact('Moving party', s.movingParty),
        fact('Relief sought', s.reliefSought),
        fact('File', r.name),
        fact('Reviewed', dateTime(r.createdAt)),
        fact('Checked by', r.model ? `${r.model.label} · ${r.model.model}` : ''),
        fact('Guidelines', (r.guidelines ?? []).map((g) => g.title).join(', ')),
        fact('Report printed', dateTime(new Date().toISOString())),
      ),
    ),
    r.status === 'running' ? el('p.rp-warn', {}, 'This review was still running when the report was printed, so it is incomplete.') : null,
    s.embeddedInstructions
      ? el('p.rp-warn', {}, el('b', {}, 'The motion contains text aimed at an AI reviewer, which was ignored: '), `“${s.embeddedInstructions}”`)
      : null,
    el('div.rp-stats', {},
      [
        ['Claims', claims.length],
        [`Red (< ${thresholds.redBelow})`, red.length],
        [`Yellow (${thresholds.redBelow}–${thresholds.yellowBelow - 1})`, yellow.length],
        [`Clear (≥ ${thresholds.yellowBelow})`, clear.length],
        ['Average score', avg],
        ['Decided', `${decided}/${claims.length}`],
        check?.status === 'complete' ? ['Bad citations', `${badCases} of ${caseCites.length}`] : null,
      ].filter(Boolean).map(([l, n]) => el('div', {}, el('b', {}, String(n)), el('span', {}, l))),
    ),
    el('p.rp-disclaimer', {},
      'Scores show how well the uploaded guidelines support each claim. They are a starting point for the court, not a ruling, and the model can be wrong.'),
    s.overview ? [el('h2', {}, 'Overview'), el('p', {}, s.overview)] : null,
    s.keyArguments?.length ? [el('h2', {}, 'Arguments made'), el('ol', {}, s.keyArguments.map((t) => el('li', {}, t)))] : null,
    r.text
      ? [
          el('h2', {}, 'Motion with suggestions'),
          el('p.rp-muted', {}, claims.some((c) => bubbleText(c))
            ? 'For each suggestion the judge used or edited, a bubble directly above the claim shows the finding for that claim.'
            : 'No suggestions have been used or edited yet.'),
          el('div.rp-motion', {}, motionNodes(r, { interactive: false })),
        ]
      : null,
    el('h2', {}, 'Claims'),
    claims.length ? null : el('p.rp-muted', {}, 'No claims were found.'),
    claimGroup('Issues for the court', 'rp-red', red),
    claimGroup('Needs verification', 'rp-yellow', yellow),
    claimGroup('Supported', 'rp-none', clear),
    el('h2', {}, `Citations (${cites.length})`),
    check && check.status !== 'complete' ? el('p.rp-muted', {}, check.message ?? 'The case-citation check did not finish.') : null,
    cites.length
      ? el('table.rp-table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Citation'), el('th', {}, 'Result'), el('th', {}, 'Details'))),
          el('tbody', {},
            [...cites].sort((a, b) => a.span.start - b.span.start).map((x) =>
              el(`tr.rp-${x.highlight}`, {}, el('td', {}, x.normalized), el('td', {}, citationStatusLabel(x)), el('td', {}, x.headline)),
            ),
          ),
        )
      : el('p.rp-muted', {}, 'No case or statute citations found in the motion.'),
    el('footer.rp-foot', {}, 'Cases checked against CourtListener; statutes and claims checked against the guideline library. Generated by Motion Review.'),
  );
}
