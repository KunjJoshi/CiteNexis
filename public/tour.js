// Guided Hint Tour for Motion Review.
// Provides an interactive, step-by-step walkthrough for both the Upload view and Analysis view.

const STORAGE_KEY = 'motion_review_tour_seen';

/** Tour step definitions for both views */
const STEPS_UPLOAD = [
  {
    target: '.brand',
    title: 'Welcome to Motion Review',
    text: 'Motion Review is an AI-powered assistant for judges and clerks. It extracts and fact-checks every factual and legal claim in a motion against your court\'s specific reference guidelines.',
    placement: 'bottom',
  },
  {
    target: '#guideline-drop',
    title: '1. Guideline Library',
    text: 'Upload local rules, standing orders, or statutes here (PDF or text). They are indexed into a local vector database with hybrid search to verify motion claims.',
    placement: 'right',
  },
  {
    target: '#model-picker',
    title: '2. Choose the AI model',
    text: 'Pick which AI checks the claims: the included model, or your own OpenAI, OpenRouter, Claude or Gemini key. Either way, the motion is sent to that company to be checked. Your own key is used only for that review and never saved.',
    placement: 'bottom',
  },
  {
    target: '#motion-drop',
    title: '3. Review a Motion',
    text: 'Drop the motion to review here or paste its text below. The AI extracts claims, retrieves matching guideline passages, assigns confidence scores, and flags discrepancies.',
    placement: 'bottom',
  },
  {
    target: '#analysis-list',
    title: '4. Saved Reviews History',
    text: 'All reviews are saved automatically and can be reopened or shared anytime. Reviews run asynchronously so you can navigate freely.',
    placement: 'right',
  },
  {
    target: '.upload-card .paste',
    title: '5. Quick Test with Samples',
    text: 'Tip: The Ashford County rules are already in the library. Test "samples/motion-to-dismiss.txt" to see red flags (contradictions) and yellow warnings in action!',
    placement: 'top',
  },
];

const STEPS_ANALYSIS = [
  {
    target: '#summary',
    title: 'Review Scorecard & Summary',
    text: 'High-level metrics at a glance: total claims extracted, critical red flags (contradictions or score < 40), and yellow warnings (unaddressed or partially supported claims).',
    placement: 'bottom',
  },
  {
    target: '#document',
    title: 'Interactive Motion Text',
    text: 'The motion is highlighted inline: Red for contradicted claims, Yellow for unaddressed or partially supported claims, and green underlines for supported claims. Hover for a tooltip or click to inspect.',
    placement: 'right',
  },
  {
    target: '#doc-tabs',
    title: 'Motion vs. Executive Summary',
    text: 'Switch between the full annotated motion text and an AI-generated structured summary detailing relief requested, procedural background, and core arguments.',
    placement: 'bottom',
  },
  {
    target: '.claims-head',
    title: 'Flag Navigation & Filters',
    text: 'Use the "Prev Flag" and "Next Flag" buttons to quickly jump through flagged claims, or filter the list by Red, Yellow, or Clear claims.',
    placement: 'left',
  },
  {
    target: '#claim-list',
    title: 'Judicial Decisions & Evidence',
    text: 'Examine quoted guideline passages and pressure-test questions. For each suggestion, choose Use, Ignore, or Edit. Suggestions you use or edit appear as bubbles over the claim in the motion and in the PDF.',
    placement: 'left',
  },
];

let currentStep = 0;
let activeSteps = [];
let overlayEl = null;
let spotlightEl = null;
let popoverEl = null;
let keyListener = null;
let resizeListener = null;

function isAnalysisViewActive() {
  const analysisView = document.querySelector('#analysis-view');
  return analysisView && !analysisView.hidden;
}

function getSteps() {
  return isAnalysisViewActive() ? STEPS_ANALYSIS : STEPS_UPLOAD;
}

/** Position the popover near the target element */
function positionPopover(targetEl, preferredPlacement = 'bottom') {
  if (!popoverEl || !targetEl) return;

  const rect = targetEl.getBoundingClientRect();
  const popRect = popoverEl.getBoundingClientRect();
  const margin = 14;
  const padding = 16;

  // Update spotlight box
  if (spotlightEl) {
    const pad = 6;
    spotlightEl.style.top = `${Math.max(0, rect.top - pad)}px`;
    spotlightEl.style.left = `${Math.max(0, rect.left - pad)}px`;
    spotlightEl.style.width = `${rect.width + pad * 2}px`;
    spotlightEl.style.height = `${rect.height + pad * 2}px`;
  }

  let top = 0;
  let left = 0;
  let placement = preferredPlacement;

  // Fallbacks if target is off-screen or small
  const spaceBelow = window.innerHeight - rect.bottom;
  const spaceAbove = rect.top;
  const spaceRight = window.innerWidth - rect.right;
  const spaceLeft = rect.left;

  if (placement === 'bottom' && spaceBelow < popRect.height + margin && spaceAbove > popRect.height + margin) {
    placement = 'top';
  } else if (placement === 'top' && spaceAbove < popRect.height + margin && spaceBelow > popRect.height + margin) {
    placement = 'bottom';
  } else if (placement === 'right' && spaceRight < popRect.width + margin && spaceLeft > popRect.width + margin) {
    placement = 'left';
  } else if (placement === 'left' && spaceLeft < popRect.width + margin && spaceRight > popRect.width + margin) {
    placement = 'right';
  }

  switch (placement) {
    case 'top':
      top = rect.top - popRect.height - margin;
      left = rect.left + rect.width / 2 - popRect.width / 2;
      break;
    case 'bottom':
      top = rect.bottom + margin;
      left = rect.left + rect.width / 2 - popRect.width / 2;
      break;
    case 'left':
      top = rect.top + rect.height / 2 - popRect.height / 2;
      left = rect.left - popRect.width - margin;
      break;
    case 'right':
      top = rect.top + rect.height / 2 - popRect.height / 2;
      left = rect.right + margin;
      break;
  }

  // Constrain inside viewport
  left = Math.max(padding, Math.min(left, window.innerWidth - popRect.width - padding));
  top = Math.max(padding, Math.min(top, window.innerHeight - popRect.height - padding));

  popoverEl.style.top = `${Math.round(top)}px`;
  popoverEl.style.left = `${Math.round(left)}px`;
  popoverEl.dataset.placement = placement;
}

/** Render the current step */
function renderStep() {
  const step = activeSteps[currentStep];
  if (!step) {
    stopTour();
    return;
  }

  const targetEl = document.querySelector(step.target);
  if (!targetEl || targetEl.closest('[hidden]')) {
    // If target not present or not shown, jump to next or previous
    if (currentStep < activeSteps.length - 1) {
      currentStep++;
      renderStep();
    } else {
      stopTour();
    }
    return;
  }

  // Scroll into view smoothly
  targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });

  // Update Popover content
  const isFirst = currentStep === 0;
  const isLast = currentStep === activeSteps.length - 1;

  popoverEl.innerHTML = `
    <div class="tour-header">
      <span class="tour-badge">HINT TOUR · STEP ${currentStep + 1} OF ${activeSteps.length}</span>
      <button class="tour-close-btn" aria-label="Close tour" title="Close tour (Esc)">✕</button>
    </div>
    <div class="tour-body">
      <h3 class="tour-step-title">${step.title}</h3>
      <p class="tour-step-text">${step.text}</p>
    </div>
    <div class="tour-footer">
      <button class="tour-skip-btn">Skip</button>
      <div class="tour-dots">
        ${activeSteps.map((_, i) => `<span class="tour-dot ${i === currentStep ? 'active' : ''}"></span>`).join('')}
      </div>
      <div class="tour-actions">
        ${!isFirst ? '<button class="tour-prev-btn secondary">Back</button>' : ''}
        <button class="tour-next-btn primary">${isLast ? 'Finish ✓' : 'Next →'}</button>
      </div>
    </div>
  `;

  // Attach button events
  popoverEl.querySelector('.tour-close-btn')?.addEventListener('click', stopTour);
  popoverEl.querySelector('.tour-skip-btn')?.addEventListener('click', stopTour);
  popoverEl.querySelector('.tour-prev-btn')?.addEventListener('click', () => {
    if (currentStep > 0) {
      currentStep--;
      renderStep();
    }
  });
  popoverEl.querySelector('.tour-next-btn')?.addEventListener('click', () => {
    if (currentStep < activeSteps.length - 1) {
      currentStep++;
      renderStep();
    } else {
      stopTour();
    }
  });

  // Re-position after content is laid out
  requestAnimationFrame(() => positionPopover(targetEl, step.placement));
}

/** Start or restart the tour, optionally at a specific step index or target selector */
export function startTour(targetOrIndex = 0) {
  stopTour(); // Clean up if any active
  activeSteps = getSteps();
  if (typeof targetOrIndex === 'string') {
    const idx = activeSteps.findIndex((s) => s.target === targetOrIndex);
    currentStep = idx >= 0 ? idx : 0;
  } else if (typeof targetOrIndex === 'number') {
    currentStep = Math.max(0, Math.min(targetOrIndex, activeSteps.length - 1));
  } else {
    currentStep = 0;
  }

  // Create overlay
  overlayEl = document.createElement('div');
  overlayEl.className = 'tour-backdrop';
  overlayEl.addEventListener('click', (e) => {
    if (e.target === overlayEl) stopTour();
  });

  spotlightEl = document.createElement('div');
  spotlightEl.className = 'tour-spotlight';

  popoverEl = document.createElement('div');
  popoverEl.className = 'tour-popover';

  document.body.append(overlayEl, spotlightEl, popoverEl);

  // Keyboard navigation
  keyListener = (e) => {
    if (e.key === 'Escape') {
      stopTour();
    } else if (e.key === 'ArrowRight') {
      if (currentStep < activeSteps.length - 1) {
        currentStep++;
        renderStep();
      } else {
        stopTour();
      }
    } else if (e.key === 'ArrowLeft' && currentStep > 0) {
      currentStep--;
      renderStep();
    }
  };
  window.addEventListener('keydown', keyListener);

  resizeListener = () => {
    const step = activeSteps[currentStep];
    if (step) {
      const targetEl = document.querySelector(step.target);
      if (targetEl) positionPopover(targetEl, step.placement);
    }
  };
  window.addEventListener('resize', resizeListener);

  renderStep();
}

/** End the tour and clean up */
export function stopTour() {
  localStorage.setItem(STORAGE_KEY, 'true');
  if (overlayEl) {
    overlayEl.remove();
    overlayEl = null;
  }
  if (spotlightEl) {
    spotlightEl.remove();
    spotlightEl = null;
  }
  if (popoverEl) {
    popoverEl.remove();
    popoverEl = null;
  }
  if (keyListener) {
    window.removeEventListener('keydown', keyListener);
    keyListener = null;
  }
  if (resizeListener) {
    window.removeEventListener('resize', resizeListener);
    resizeListener = null;
  }
}

/** Setup the Hint Tour button, question mark buttons, and welcome banner */
export function initTour() {
  const tourBtn = document.querySelector('#tour-btn');
  if (tourBtn) {
    tourBtn.addEventListener('click', () => startTour(0));
  }

  // Handle all (?) question mark help buttons across the interface
  document.addEventListener('click', (e) => {
    const qm = e.target.closest('.help-hint-btn');
    if (!qm) return;
    e.preventDefault();
    e.stopPropagation();
    const target = qm.dataset.tourTarget;
    const step = qm.dataset.tourStep;
    if (target) {
      startTour(target);
    } else if (step !== undefined) {
      startTour(parseInt(step, 10));
    } else {
      startTour(0);
    }
  });

  // Display welcome banner on first visit if not dismissed
  const hasSeenTour = localStorage.getItem(STORAGE_KEY);
  if (!hasSeenTour) {
    const uploadCard = document.querySelector('.upload-card');
    if (uploadCard) {
      const banner = document.createElement('div');
      banner.className = 'tour-welcome-banner';
      banner.innerHTML = `
        <div class="twb-content">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 16v-4M12 8h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <div>
            <strong>New to Motion Review?</strong> Take a 1-minute hint tour to see how fact-checking against guidelines works.
          </div>
        </div>
        <div class="twb-actions">
          <button class="twb-start-btn">Start Hint Tour</button>
          <button class="twb-dismiss-btn" title="Dismiss" aria-label="Dismiss banner">✕</button>
        </div>
      `;

      banner.querySelector('.twb-start-btn')?.addEventListener('click', () => {
        banner.remove();
        startTour();
      });

      banner.querySelector('.twb-dismiss-btn')?.addEventListener('click', () => {
        localStorage.setItem(STORAGE_KEY, 'true');
        banner.remove();
      });

      uploadCard.prepend(banner);
    }
  }
}
