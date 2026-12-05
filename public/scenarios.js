export const SCENARIOS = Object.freeze([
  Object.freeze({
    id: 'active-threat-toa-payoh',
    number: 1,
    shortTitle: 'Active Threat + Location Correction',
    title: 'Active Threat + Post-Dispatch Location Correction',
    locationLabel: 'Toa Payoh Central · HDB',
    category: 'Urgent Dispatch',
    tone: 'critical',
    summary:
      'Door forced-entry threat starting with an approximate area, suspect description, Toa Payoh NPC dispatch, and a mid-call block correction.',
    expectedNpc: 'Toa Payoh NPC',
    beats: Object.freeze([
      Object.freeze({
        id: 'tp-beat-1',
        type: 'caller',
        beatNumber: 1,
        stage: 'Opening · Approximate area & urgency',
        line: "Hello, please help! Someone is shouting and banging aggressively on my flat door in Toa Payoh. I'm really scared he's going to force his way in.",
        tip: 'Starts with an approximate area ("Toa Payoh") — triggers Initial area on OneMap and records stated fear ("really scared").',
      }),
      Object.freeze({
        id: 'tp-beat-2',
        type: 'caller',
        beatNumber: 2,
        stage: 'Clarification · Exact block, injuries & whereabouts',
        line: "I'm locked inside my flat at Block 183 Toa Payoh Central, Lift Lobby B. Nobody is hurt yet, I'm alone inside.",
        tip: 'Clarifies Blk 183 Toa Payoh Central — pins OneMap Clarified view and surfaces Toa Payoh NPC (~0.16 km away).',
      }),
      Object.freeze({
        id: 'tp-beat-3',
        type: 'caller',
        beatNumber: 3,
        stage: 'Suspect details · Quiet-voice cue tip',
        line: "I saw him through the peephole — he's wearing a red cap, a navy hoodie, and tan trousers. Wait… he's still pounding on the door.",
        tip: 'Populates the Other person SVG clothing figure. Speak softly on the final sentence if on mic to demonstrate the tentative quiet-voice cue.',
      }),
      Object.freeze({
        id: 'tp-op-1',
        type: 'operator',
        checkpointNumber: 1,
        stage: 'Operator Checkpoint · Approve urgent dispatch',
        guidance:
          'Switch to Operator → review critical Ongoing Threat alert & SVG → click Toa Payoh NPC → Send simulated dispatch (~5 min ETA) → listen to Gemini brief the caller.',
      }),
      Object.freeze({
        id: 'tp-beat-4',
        type: 'caller',
        beatNumber: 4,
        stage: 'Post-dispatch · Location correction',
        line: "Wait, sorry — I panicked! I looked at the block sign outside the window, it's Block 185 Toa Payoh Central, Lift Lobby B, not Block 183!",
        tip: 'Triggers critical "Location changed after dispatch" alert while preserving the original Blk 183 dispatch snapshot.',
      }),
      Object.freeze({
        id: 'tp-op-2',
        type: 'operator',
        checkpointNumber: 2,
        stage: 'Operator Checkpoint · Send updated dispatch',
        guidance:
          'Review critical conflict alert → click Toa Payoh NPC → Send updated dispatch → hear Gemini confirm the corrected Block 185 address.',
      }),
    ]),
  }),

  Object.freeze({
    id: 'witness-breakin-bugis',
    number: 2,
    shortTitle: 'Third-Party Break-In Witness',
    title: 'Third-Party Break-In / Property Crime Witness',
    locationLabel: 'Bugis · 200 Victoria Street',
    category: 'Priority Patrol',
    tone: 'warning',
    summary:
      'Witness calling from across the road near Bugis, separating caller location from incident location and populating both clothing tabs.',
    expectedNpc: 'Rochor NPC',
    beats: Object.freeze([
      Object.freeze({
        id: 'bg-beat-1',
        type: 'caller',
        beatNumber: 1,
        stage: 'Opening · Ambiguous third-party report',
        line: "Hi, I'm calling from a coffee shop near Bugis. I think someone is trying to break into a shuttered shopfront across the road.",
        tip: 'Ambiguous third-party opening near Bugis — prompts Gemini to separate caller whereabouts from the incident location.',
      }),
      Object.freeze({
        id: 'bg-beat-2',
        type: 'caller',
        beatNumber: 2,
        stage: 'Clarification · Caller vs. incident location & threat check',
        line: "I'm safely inside the kopitiam at Raffles Hospital side, across from Bugis Junction, 200 Victoria Street. The man is still there prying the back shutter with a metal bar — I don't see anyone injured or any gun or knife.",
        tip: 'Separates Caller location from Incident location at 200 Victoria Street — pins Bugis Junction & Rochor NPC (~0.96 km).',
      }),
      Object.freeze({
        id: 'bg-beat-3',
        type: 'caller',
        beatNumber: 3,
        stage: 'Descriptions · Both suspect and caller clothing',
        line: "He's wearing a black cap, a grey jacket, and dark jeans. In case officers look for me as a witness, I'm wearing a green shirt and white shoes by the entrance.",
        tip: 'Populates BOTH Other person and Caller SVG clothing tabs in Person description.',
      }),
      Object.freeze({
        id: 'bg-op-1',
        type: 'operator',
        checkpointNumber: 1,
        stage: 'Operator Checkpoint · Approve Priority Patrol',
        guidance:
          'Review separate witness/incident locations + both SVG tabs → click Rochor NPC → approve Priority Patrol dispatch → hear Gemini give safe witness next steps.',
      }),
      Object.freeze({
        id: 'bg-beat-4',
        type: 'caller',
        beatNumber: 4,
        stage: 'Post-dispatch · Witness update',
        line: "Understood, I'll stay back inside the coffee shop and won't approach him. He just stepped into the side alley heading toward North Bridge Road.",
        tip: 'Confirms witness safety and records live suspect movement toward North Bridge Road.',
      }),
    ]),
  }),

  Object.freeze({
    id: 'scam-fraud-guidance',
    number: 3,
    shortTitle: 'Suspected Scam / Financial Fraud',
    title: 'Non-Emergency Police Matter: Suspected Scam / Financial Fraud',
    locationLabel: 'Tampines · Routine SPF Guidance',
    category: 'No Dispatch',
    tone: 'information',
    summary:
      'Non-emergency PayNow impersonation scam with zero physical danger; Operator approves SPF guidance with zero emergency units dispatched.',
    expectedNpc: null,
    beats: Object.freeze([
      Object.freeze({
        id: 'sc-beat-1',
        type: 'caller',
        beatNumber: 1,
        stage: 'Opening · Uncertain police query',
        line: "Hi, sorry to bother — someone claiming to be an SPF officer and bank investigator just called me on WhatsApp and asked me to verify my account. Is that real?",
        tip: 'Non-emergency opening — Gemini first confirms immediate physical safety before clarifying fraud details.',
      }),
      Object.freeze({
        id: 'sc-beat-2',
        type: 'caller',
        beatNumber: 2,
        stage: 'Clarification · Safe at home & PayNow transfer',
        line: "No, I'm completely safe at home in Tampines, nobody is hurt or threatening me in person. I'm worried because I actually transferred $4,800 via PayNow from my DBS account about ten minutes ago before I got suspicious.",
        tip: 'Confirms zero physical danger/injuries and captures transfer amount ($4,800), bank (DBS PayNow), and recency (~10 mins).',
      }),
      Object.freeze({
        id: 'sc-beat-3',
        type: 'caller',
        beatNumber: 3,
        stage: 'Fraud details · Evidence & Singpass check',
        line: "I didn't hand over my Singpass password, just the PayNow transfer, and I still have the caller's number and transaction screenshot. What should I do right now?",
        tip: 'Captures preserved evidence and Singpass status — prompts Operator Routine SPF Guidance without emergency patrol dispatch.',
      }),
      Object.freeze({
        id: 'sc-op-1',
        type: 'operator',
        checkpointNumber: 1,
        stage: 'Operator Checkpoint · Approve SPF guidance (No dispatch)',
        guidance:
          'Verify zero physical threat / no emergency unit needed → inside Dispatch help, click Approve SPF guidance (No dispatch) → verify zero units dispatched + hear Gemini calmly walk caller through bank kill-switch, SPF e-Report, and 1799 ScamShield.',
      }),
      Object.freeze({
        id: 'sc-beat-4',
        type: 'caller',
        beatNumber: 4,
        stage: 'Closure · Caller acknowledgement',
        line: "Okay, thank you so much — I'll activate my DBS kill-switch right now, file the SPF e-Report with the screenshots, and check 1799 ScamShield.",
        tip: 'Clean non-emergency closure confirming bank kill-switch, SPF e-Report, and 1799 ScamShield.',
      }),
    ]),
  }),
]);

export const SCENARIO_IDS = Object.freeze(SCENARIOS.map((scenario) => scenario.id));

export function getScenarioById(scenarioId) {
  if (typeof scenarioId !== 'string' || !scenarioId) return null;
  return SCENARIOS.find((scenario) => scenario.id === scenarioId) ?? null;
}

function createSvgElement(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, String(value));
  }
  return el;
}

function createChevronIcon() {
  const svg = createSvgElement('svg', {
    'aria-hidden': 'true',
    width: 14,
    height: 14,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: 'scenario-chevron',
  });
  svg.append(createSvgElement('path', { d: 'M4 6l4 4 4-4' }));
  return svg;
}

function createSparkleListIcon() {
  const svg = createSvgElement('svg', {
    'aria-hidden': 'true',
    width: 15,
    height: 15,
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.7,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: 'scenario-trigger-icon',
  });
  svg.append(createSvgElement('path', { d: 'M4 5.5h12M4 10h12M4 14.5h8' }));
  return svg;
}

function createCheckIcon() {
  const svg = createSvgElement('svg', {
    'aria-hidden': 'true',
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  svg.append(createSvgElement('path', { d: 'M3.5 8.5 6.5 11.5 12.5 4.8' }));
  return svg;
}

function createSendIcon() {
  const svg = createSvgElement('svg', {
    'aria-hidden': 'true',
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.7,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  svg.append(createSvgElement('path', { d: 'M14 2 7.2 8.8M14 2l-4.2 12-2.6-5.2L2 6.2 14 2Z' }));
  return svg;
}

function createSpeakerOnIcon() {
  const svg = createSvgElement('svg', {
    'aria-hidden': 'true',
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.65,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: 'cue-audio-icon',
  });
  svg.append(
    createSvgElement('path', { d: 'M2.2 6.2v3.6h2.7L8.4 13V3L4.9 6.2H2.2Z' }),
    createSvgElement('path', { d: 'M11 5.6a3.4 3.4 0 0 1 0 4.8' }),
    createSvgElement('path', { d: 'M12.9 3.8a5.8 5.8 0 0 1 0 8.4' }),
  );
  return svg;
}

function createSpeakerOffIcon() {
  const svg = createSvgElement('svg', {
    'aria-hidden': 'true',
    width: 13,
    height: 13,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.65,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: 'cue-audio-icon',
  });
  svg.append(
    createSvgElement('path', { d: 'M2.2 6.2v3.6h2.7L8.4 13V3L4.9 6.2H2.2Z' }),
    createSvgElement('path', { d: 'M11 6l3.2 4M14.2 6 11 10' }),
  );
  return svg;
}

const CALLER_AUDIO_STORAGE_KEY = 'atlas-caller-audio-enabled';

function readCallerAudioPreference() {
  try {
    const raw = sessionStorage.getItem(CALLER_AUDIO_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function writeCallerAudioPreference(enabled) {
  try {
    sessionStorage.setItem(CALLER_AUDIO_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
}

function detectBrowserSpeechSupport() {
  return Boolean(
    typeof window !== 'undefined' &&
      typeof window.speechSynthesis?.speak === 'function' &&
      typeof window.speechSynthesis?.cancel === 'function' &&
      typeof window.SpeechSynthesisUtterance === 'function',
  );
}

/**
 * Compact top-bar Scenarios dropdown/popover launcher.
 * Starts a fresh session pre-loaded with local Presenter Cue Cards only —
 * never leaks scenario scripts or upcoming answers to Gemini or Operator state.
 */
export function createScenarioLauncher({
  onSelectScenario = () => {},
  getActiveScenarioId = () => null,
  container = null,
} = {}) {
  const root = container ?? document.createElement('div');
  root.classList.add('scenario-launcher');
  if (!root.id) root.id = 'scenario-launcher';
  root.replaceChildren();

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.id = 'scenario-launcher-btn';
  trigger.className = 'secondary scenario-trigger';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', 'scenario-menu');

  const triggerLabel = document.createElement('span');
  triggerLabel.className = 'scenario-trigger-label';
  triggerLabel.textContent = 'Scenarios';

  const activePill = document.createElement('span');
  activePill.className = 'scenario-trigger-badge';
  activePill.hidden = true;

  trigger.append(createSparkleListIcon(), triggerLabel, activePill, createChevronIcon());

  const menu = document.createElement('div');
  menu.id = 'scenario-menu';
  menu.className = 'scenario-menu';
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', 'Singapore Police Force demo scenarios');
  menu.hidden = true;

  const menuHeader = document.createElement('div');
  menuHeader.className = 'scenario-menu-header';
  const menuTitle = document.createElement('strong');
  menuTitle.textContent = 'SPF Demo Scenarios';
  const menuSub = document.createElement('p');
  menuSub.textContent =
    'Starts a fresh session with local Caller Presenter Cue Cards only (never sent to Gemini).';
  menuHeader.append(menuTitle, menuSub);

  const optionList = document.createElement('div');
  optionList.className = 'scenario-option-list';

  const optionButtons = [];
  for (const scenario of SCENARIOS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'scenario-option';
    btn.dataset.scenarioId = scenario.id;
    btn.dataset.tone = scenario.tone;

    const topRow = document.createElement('span');
    topRow.className = 'scenario-option-top';

    const numBadge = document.createElement('span');
    numBadge.className = 'scenario-option-number';
    numBadge.textContent = `Scenario ${scenario.number}`;

    const catBadge = document.createElement('span');
    catBadge.className = 'scenario-option-tag';
    catBadge.dataset.tone = scenario.tone;
    catBadge.textContent = scenario.category;

    const activeTag = document.createElement('span');
    activeTag.className = 'scenario-option-active';
    activeTag.append(createCheckIcon(), document.createTextNode('Active'));
    activeTag.hidden = true;

    topRow.append(numBadge, catBadge, activeTag);

    const titleEl = document.createElement('strong');
    titleEl.className = 'scenario-option-title';
    titleEl.textContent = scenario.shortTitle;

    const metaEl = document.createElement('span');
    metaEl.className = 'scenario-option-meta';
    metaEl.textContent = scenario.locationLabel;

    const descEl = document.createElement('span');
    descEl.className = 'scenario-option-desc';
    descEl.textContent = scenario.summary;

    btn.append(topRow, titleEl, metaEl, descEl);
    btn.addEventListener('click', () => handleSelect(scenario));

    optionButtons.push({ scenario, btn, activeTag });
    optionList.append(btn);
  }

  const menuFooter = document.createElement('div');
  menuFooter.className = 'scenario-menu-footer';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'scenario-clear-btn';
  clearBtn.textContent = 'Clear active cue card';
  clearBtn.hidden = true;
  clearBtn.addEventListener('click', () => handleSelect(null));

  const menuError = document.createElement('p');
  menuError.className = 'scenario-menu-error';
  menuError.setAttribute('role', 'alert');
  menuError.hidden = true;

  menuFooter.append(clearBtn, menuError);
  menu.append(menuHeader, optionList, menuFooter);
  root.append(trigger, menu);

  let isOpen = false;
  let isBusy = false;
  let isDisabled = false;

  function syncState() {
    const activeId = getActiveScenarioId?.() ?? null;
    const activeScenario = getScenarioById(activeId);

    trigger.disabled = isDisabled || isBusy;
    trigger.setAttribute('aria-expanded', String(isOpen));
    root.dataset.open = isOpen ? 'true' : 'false';
    root.dataset.active = activeScenario ? 'true' : 'false';

    if (activeScenario) {
      activePill.textContent = `#${activeScenario.number}`;
      activePill.hidden = false;
      trigger.title = `Active scenario: ${activeScenario.shortTitle}`;
    } else {
      activePill.textContent = '';
      activePill.hidden = true;
      trigger.title = 'Choose an SPF demo scenario';
    }

    for (const { scenario, btn, activeTag } of optionButtons) {
      const selected = Boolean(activeScenario && activeScenario.id === scenario.id);
      btn.setAttribute('aria-pressed', String(selected));
      btn.classList.toggle('is-active', selected);
      btn.disabled = isBusy || isDisabled;
      activeTag.hidden = !selected;
    }

    clearBtn.hidden = !activeScenario;
    clearBtn.disabled = isBusy || isDisabled;
    menuFooter.hidden = clearBtn.hidden && menuError.hidden;
  }

  function open() {
    if (isDisabled || isBusy) return;
    isOpen = true;
    menu.hidden = false;
    menuError.hidden = true;
    menuError.textContent = '';
    syncState();
    const activeBtn = optionButtons.find(({ btn }) => btn.classList.contains('is-active'))?.btn;
    const focusTarget = activeBtn ?? optionButtons[0]?.btn;
    if (focusTarget) focusTarget.focus();
  }

  function close({ restoreFocus = false } = {}) {
    if (!isOpen) return;
    isOpen = false;
    menu.hidden = true;
    syncState();
    if (restoreFocus) trigger.focus();
  }

  function toggle() {
    if (isOpen) {
      close({ restoreFocus: true });
    } else {
      open();
    }
  }

  async function handleSelect(scenario) {
    if (isBusy || isDisabled) return;
    isBusy = true;
    menuError.hidden = true;
    menuError.textContent = '';
    syncState();
    try {
      await onSelectScenario(scenario);
      isBusy = false;
      close({ restoreFocus: true });
      syncState();
    } catch (error) {
      isBusy = false;
      menuError.textContent = error?.message || 'Could not start the selected scenario.';
      menuError.hidden = false;
      syncState();
    }
  }

  function onTriggerClick() {
    toggle();
  }

  function onDocumentPointerDown(event) {
    if (!isOpen) return;
    if (!root.contains(event.target)) {
      close({ restoreFocus: false });
    }
  }

  function onDocumentKeyDown(event) {
    if (!isOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close({ restoreFocus: true });
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const focusables = [
        ...optionButtons.map(({ btn }) => btn),
        ...(clearBtn.hidden ? [] : [clearBtn]),
      ].filter((el) => !el.disabled);
      if (focusables.length === 0) return;

      const currentIndex = focusables.indexOf(document.activeElement);
      if (currentIndex === -1 && !menu.contains(document.activeElement)) return;

      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = (currentIndex + delta + focusables.length) % focusables.length;
      focusables[nextIndex].focus();
    }
  }

  trigger.addEventListener('click', onTriggerClick);
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeyDown);

  syncState();

  function update() {
    syncState();
  }

  function setBusy(nextBusy) {
    isBusy = Boolean(nextBusy);
    syncState();
  }

  function setDisabled(nextDisabled) {
    isDisabled = Boolean(nextDisabled);
    if (isDisabled) close({ restoreFocus: false });
    syncState();
  }

  function destroy() {
    trigger.removeEventListener('click', onTriggerClick);
    document.removeEventListener('pointerdown', onDocumentPointerDown);
    document.removeEventListener('keydown', onDocumentKeyDown);
  }

  return {
    element: root,
    trigger,
    menu,
    update,
    open,
    close,
    toggle,
    setBusy,
    setDisabled,
    destroy,
  };
}

/**
 * Quick-start SPF scenario cards shown on the initial setup screen alongside "Start demo session".
 */
export function createSetupScenarioCards({
  onSelectScenario = () => {},
  container = null,
} = {}) {
  const root = container ?? document.createElement('div');
  root.classList.add('setup-scenario-grid');
  root.replaceChildren();

  let isBusy = false;
  let isDisabled = false;
  const buttons = [];

  for (const scenario of SCENARIOS) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'setup-scenario-card';
    card.dataset.scenarioId = scenario.id;
    card.dataset.tone = scenario.tone;

    const topRow = document.createElement('span');
    topRow.className = 'scenario-option-top';

    const numBadge = document.createElement('span');
    numBadge.className = 'scenario-option-number';
    numBadge.textContent = `Scenario ${scenario.number}`;

    const catBadge = document.createElement('span');
    catBadge.className = 'scenario-option-tag';
    catBadge.dataset.tone = scenario.tone;
    catBadge.textContent = scenario.category;

    topRow.append(numBadge, catBadge);

    const titleEl = document.createElement('strong');
    titleEl.className = 'scenario-option-title';
    titleEl.textContent = scenario.shortTitle;

    const metaEl = document.createElement('span');
    metaEl.className = 'scenario-option-meta';
    metaEl.textContent = scenario.locationLabel;

    const descEl = document.createElement('span');
    descEl.className = 'scenario-option-desc';
    descEl.textContent = scenario.summary;

    const ctaEl = document.createElement('span');
    ctaEl.className = 'setup-scenario-cta';
    ctaEl.textContent = 'Start scenario →';

    card.append(topRow, titleEl, metaEl, descEl, ctaEl);
    card.addEventListener('click', async () => {
      if (isBusy || isDisabled) return;
      isBusy = true;
      sync();
      try {
        await onSelectScenario(scenario);
      } catch {
        // Caller handles surfacing any session creation error.
      } finally {
        isBusy = false;
        sync();
      }
    });

    buttons.push(card);
    root.append(card);
  }

  function sync() {
    for (const btn of buttons) {
      btn.disabled = isBusy || isDisabled;
    }
  }

  function setBusy(nextBusy) {
    isBusy = Boolean(nextBusy);
    sync();
  }

  function setDisabled(nextDisabled) {
    isDisabled = Boolean(nextDisabled);
    sync();
  }

  return {
    element: root,
    setBusy,
    setDisabled,
  };
}

/**
 * Collapsible Caller Presenter Cue Card drawer.
 * Displays spoken caller beats (with "Read live" prompts and one-click "Send line" failsafe)
 * clearly separated from Operator checkpoint cues (presenter guidance only).
 * Strictly local UI ergonomics — never sends any text to Gemini or Operator unless
 * the presenter explicitly clicks "Send line" on a caller beat.
 */
export function createCallerCueCard({
  onSendLine = async () => {},
  getScenarioId = () => null,
  canSendLine = null,
  callerAudioSupported = detectBrowserSpeechSupport(),
  onCallerAudioToggle = null,
  container = null,
} = {}) {
  const root = container ?? document.createElement('aside');
  root.classList.add('panel', 'cue-card');
  if (!root.id) root.id = 'caller-cue-card';
  root.setAttribute('aria-labelledby', 'cue-card-title');
  root.hidden = true;
  root.replaceChildren();

  const speechSupported = Boolean(callerAudioSupported);
  let callerAudioEnabled = readCallerAudioPreference();
  let currentScenarioId = null;
  let currentSessionKey = null;
  let collapsed = false;
  let callActive = false;
  let callEnded = false;
  let sendingBeatId = null;
  let sendingPhase = null;
  let lastRenderSignature = null;
  const completedBeats = new Set();
  const sentBeats = new Set();
  const beatErrors = new Map();

  // Header
  const header = document.createElement('header');
  header.className = 'cue-card-header';

  const headerTop = document.createElement('div');
  headerTop.className = 'cue-card-header-top';

  const headingGroup = document.createElement('div');
  headingGroup.className = 'cue-card-heading';

  const eyebrowRow = document.createElement('div');
  eyebrowRow.className = 'cue-card-eyebrow-row';

  const eyebrow = document.createElement('span');
  eyebrow.className = 'cue-card-eyebrow';
  eyebrow.textContent = 'Presenter cue card';

  const privacyBadge = document.createElement('span');
  privacyBadge.className = 'cue-card-local-badge';
  privacyBadge.textContent = 'Local only';
  privacyBadge.title = 'Never sent to Gemini or Operator until you speak or click Send line.';

  eyebrowRow.append(eyebrow, privacyBadge);

  const titleEl = document.createElement('h2');
  titleEl.id = 'cue-card-title';
  titleEl.className = 'cue-card-title';

  const subtitleEl = document.createElement('p');
  subtitleEl.className = 'cue-card-subtitle';

  headingGroup.append(eyebrowRow, titleEl, subtitleEl);

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.id = 'cue-card-toggle';
  toggleBtn.className = 'secondary cue-card-toggle';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('aria-controls', 'cue-card-body');

  const toggleLabel = document.createElement('span');
  toggleLabel.textContent = 'Hide cues';
  toggleBtn.append(toggleLabel, createChevronIcon());

  headerTop.append(headingGroup, toggleBtn);

  const headerControls = document.createElement('div');
  headerControls.className = 'cue-card-controls';

  const progressPill = document.createElement('span');
  progressPill.className = 'cue-card-progress-pill';

  const audioToggleBtn = document.createElement('button');
  audioToggleBtn.type = 'button';
  audioToggleBtn.id = 'cue-caller-audio-toggle';
  audioToggleBtn.className = 'secondary cue-audio-toggle';

  const audioIconHost = document.createElement('span');
  audioIconHost.className = 'cue-audio-icon-host';
  audioIconHost.setAttribute('aria-hidden', 'true');

  const audioToggleLabel = document.createElement('span');
  audioToggleBtn.append(audioIconHost, audioToggleLabel);

  headerControls.append(progressPill, audioToggleBtn);
  header.append(headerTop, headerControls);

  // Body
  const body = document.createElement('div');
  body.id = 'cue-card-body';
  body.className = 'cue-card-body';

  const metaBar = document.createElement('div');
  metaBar.className = 'cue-card-meta-bar';

  const callHint = document.createElement('p');
  callHint.className = 'cue-card-call-hint';

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'cue-card-reset';
  resetBtn.textContent = 'Reset checkmarks';
  resetBtn.hidden = true;

  metaBar.append(callHint, resetBtn);

  const progressTrack = document.createElement('div');
  progressTrack.className = 'cue-progress-track';
  progressTrack.setAttribute('aria-hidden', 'true');

  const beatList = document.createElement('ol');
  beatList.className = 'cue-beat-list';
  beatList.setAttribute('aria-label', 'Scenario beats and checkpoints');

  const statusLive = document.createElement('p');
  statusLive.className = 'sr-only';
  statusLive.setAttribute('role', 'status');

  body.append(metaBar, progressTrack, beatList, statusLive);
  root.append(header, body);

  function isSendAllowed() {
    if (typeof canSendLine === 'function') {
      return Boolean(canSendLine());
    }
    return !callEnded;
  }

  function announce(message) {
    statusLive.textContent = '';
    if (message) {
      statusLive.textContent = message;
    }
  }

  function findNextBeatId(scenario) {
    if (!scenario) return null;
    for (const beat of scenario.beats) {
      if (!completedBeats.has(beat.id)) {
        return beat.id;
      }
    }
    return null;
  }

  async function handleSendBeat(scenario, beat) {
    if (beat.type !== 'caller' || sendingBeatId) return;
    if (!isSendAllowed()) {
      beatErrors.set(
        beat.id,
        callEnded
          ? 'This call has ended. Start a new scenario session to run again.'
          : 'Unable to send line right now.',
      );
      render();
      return;
    }

    const speakAloud = Boolean(speechSupported && callerAudioEnabled);
    sendingBeatId = beat.id;
    sendingPhase = speakAloud ? 'speaking' : 'sending';
    beatErrors.delete(beat.id);
    render();

    try {
      const result = await onSendLine(beat.line, {
        scenarioId: scenario.id,
        beatId: beat.id,
        beatNumber: beat.beatNumber,
        speakAloud,
        setPhase(nextPhase) {
          if (sendingBeatId !== beat.id) return;
          if (sendingPhase === nextPhase) return;
          sendingPhase = nextPhase;
          render();
        },
      });
      if (sendingBeatId !== beat.id || result?.cancelled) {
        return;
      }
      sentBeats.add(beat.id);
      completedBeats.add(beat.id);
      announce(`Sent Beat ${beat.beatNumber} to live call.`);
    } catch (error) {
      if (sendingBeatId === beat.id) {
        beatErrors.set(beat.id, error?.message || 'Could not send line to live call.');
      }
    } finally {
      if (sendingBeatId === beat.id) {
        sendingBeatId = null;
        sendingPhase = null;
        render();
      }
    }
  }

  function render() {
    const resolvedId = currentScenarioId ?? getScenarioId?.() ?? null;
    const scenario = getScenarioById(resolvedId);
    const sendAllowed = isSendAllowed();
    const audioActive = Boolean(speechSupported && callerAudioEnabled);

    const nextSignature = scenario
      ? JSON.stringify([
          scenario.id,
          currentSessionKey,
          collapsed,
          callActive,
          callEnded,
          sendAllowed,
          audioActive,
          speechSupported,
          sendingBeatId,
          sendingPhase,
          [...completedBeats].sort(),
          [...sentBeats].sort(),
          [...beatErrors.entries()].sort(([a], [b]) => a.localeCompare(b)),
        ])
      : 'empty';

    if (nextSignature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = nextSignature;

    if (!scenario) {
      root.hidden = true;
      root.removeAttribute('data-scenario-id');
      return;
    }

    // Capture keyboard focus inside beatList before rebuilding so focus never drops to BODY.
    let focusedTarget = null;
    const activeEl = document.activeElement;
    if (activeEl && beatList.contains(activeEl)) {
      const beatRow = activeEl.closest('[data-beat-id]');
      if (beatRow) {
        focusedTarget = {
          beatId: beatRow.dataset.beatId,
          kind: activeEl.classList.contains('cue-send-btn') ? 'send' : activeEl.type === 'checkbox' ? 'checkbox' : null,
        };
      }
    }

    root.hidden = false;
    root.dataset.scenarioId = scenario.id;
    root.classList.toggle('is-collapsed', collapsed);

    toggleBtn.setAttribute('aria-expanded', String(!collapsed));
    toggleLabel.textContent = collapsed ? 'Show cues' : 'Hide cues';
    body.hidden = collapsed;

    audioToggleBtn.disabled = !speechSupported;
    audioToggleBtn.setAttribute('aria-pressed', String(audioActive));
    audioToggleBtn.dataset.state = audioActive ? 'on' : 'off';
    audioToggleBtn.dataset.supported = speechSupported ? 'true' : 'false';
    audioIconHost.replaceChildren(audioActive ? createSpeakerOnIcon() : createSpeakerOffIcon());
    audioToggleLabel.textContent = audioActive ? 'Caller audio: On' : 'Caller audio: Off';
    audioToggleBtn.title = !speechSupported
      ? 'Browser speech synthesis is unavailable; Send line will send text silently.'
      : audioActive
        ? 'Simulated Caller voice speaks aloud before sending to Gemini Live. Click for silent text injection.'
        : 'Silent text injection is active. Click to speak Caller lines aloud.';

    titleEl.textContent = `${scenario.number}. ${scenario.shortTitle}`;
    subtitleEl.textContent = `${scenario.locationLabel} · ${scenario.category}`;

    const callerBeats = scenario.beats.filter((beat) => beat.type === 'caller');
    const completedCallerCount = callerBeats.filter((beat) => completedBeats.has(beat.id)).length;
    progressPill.textContent = `${completedCallerCount} / ${callerBeats.length} beats`;

    callHint.textContent = callEnded
      ? 'Call ended — choose a scenario from the top bar to start a fresh run.'
      : callActive
        ? audioActive
          ? 'Call live — read a beat aloud into your mic, or click Send line to play the caller voice & send.'
          : 'Call live — read a beat aloud into your mic, or click Send line for silent text injection.'
        : audioActive
          ? 'Tap Start call to speak aloud, or click Send line to connect, play caller voice & send.'
          : 'Tap Start call to speak aloud, or click Send line to connect & send directly to Gemini Live.';
    callHint.dataset.live = callActive && !callEnded ? 'true' : 'false';

    resetBtn.hidden = completedBeats.size === 0 && sentBeats.size === 0;

    // Segmented progress track
    progressTrack.replaceChildren();
    for (const beat of callerBeats) {
      const seg = document.createElement('span');
      seg.className = 'cue-progress-seg';
      if (completedBeats.has(beat.id)) {
        seg.classList.add('is-done');
      }
      progressTrack.append(seg);
    }

    const nextBeatId = findNextBeatId(scenario);
    beatList.replaceChildren();

    for (const beat of scenario.beats) {
      const isDone = completedBeats.has(beat.id);
      const isCurrent = nextBeatId === beat.id;
      const li = document.createElement('li');
      li.dataset.beatId = beat.id;
      li.dataset.beatType = beat.type;
      if (isCurrent) li.dataset.current = 'true';
      if (isDone) li.dataset.done = 'true';

      if (beat.type === 'operator') {
        li.className = 'cue-item cue-checkpoint';

        const top = document.createElement('div');
        top.className = 'cue-item-top';

        const badge = document.createElement('span');
        badge.className = 'cue-checkpoint-badge';
        badge.textContent = `Operator checkpoint ${beat.checkpointNumber} · Presenter only`;

        const checkLabel = document.createElement('label');
        checkLabel.className = 'cue-check-toggle';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = isDone;
        checkbox.setAttribute('aria-label', `Mark operator checkpoint ${beat.checkpointNumber} done`);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) {
            completedBeats.add(beat.id);
          } else {
            completedBeats.delete(beat.id);
          }
          render();
        });
        const checkText = document.createElement('span');
        checkText.textContent = isDone ? 'Done' : 'Mark done';
        checkLabel.append(checkbox, checkText);

        top.append(badge, checkLabel);

        const stageEl = document.createElement('strong');
        stageEl.className = 'cue-item-stage';
        stageEl.textContent = beat.stage;

        const guidanceEl = document.createElement('p');
        guidanceEl.className = 'cue-checkpoint-text';
        guidanceEl.textContent = beat.guidance;

        li.append(top, stageEl, guidanceEl);
      } else {
        li.className = 'cue-item cue-beat';

        const top = document.createElement('div');
        top.className = 'cue-item-top';

        const leftBadges = document.createElement('div');
        leftBadges.className = 'cue-beat-badges';

        const beatBadge = document.createElement('span');
        beatBadge.className = 'cue-beat-number';
        beatBadge.textContent = `Beat ${beat.beatNumber}`;

        const readLiveTag = document.createElement('span');
        readLiveTag.className = 'cue-read-live';
        readLiveTag.textContent = isDone ? (sentBeats.has(beat.id) ? 'Sent' : 'Spoken') : 'Read live';
        if (isDone) readLiveTag.dataset.state = sentBeats.has(beat.id) ? 'sent' : 'spoken';

        leftBadges.append(beatBadge, readLiveTag);

        const stageEl = document.createElement('span');
        stageEl.className = 'cue-beat-stage';
        stageEl.textContent = beat.stage;

        top.append(leftBadges, stageEl);

        const quote = document.createElement('blockquote');
        quote.className = 'cue-beat-line';
        quote.textContent = `“${beat.line}”`;

        const tip = document.createElement('p');
        tip.className = 'cue-beat-tip';
        tip.textContent = beat.tip;

        const actions = document.createElement('div');
        actions.className = 'cue-beat-actions';

        const spokenLabel = document.createElement('label');
        spokenLabel.className = 'cue-check-toggle';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = isDone;
        checkbox.setAttribute('aria-label', `Mark beat ${beat.beatNumber} spoken`);
        checkbox.addEventListener('change', () => {
          if (checkbox.checked) {
            completedBeats.add(beat.id);
          } else {
            completedBeats.delete(beat.id);
            sentBeats.delete(beat.id);
          }
          render();
        });
        const spokenText = document.createElement('span');
        spokenText.textContent = isDone ? 'Completed' : 'Mark spoken';
        spokenLabel.append(checkbox, spokenText);

        const sendBtn = document.createElement('button');
        sendBtn.type = 'button';
        sendBtn.className = 'cue-send-btn';
        sendBtn.dataset.beatId = beat.id;
        const isThisSending = sendingBeatId === beat.id;
        const alreadySent = sentBeats.has(beat.id);
        sendBtn.disabled = Boolean(sendingBeatId) || !sendAllowed;
        if (isThisSending && sendingPhase) {
          sendBtn.dataset.phase = sendingPhase;
        }
        if (!sendAllowed) {
          sendBtn.title = callEnded
            ? 'This call has ended.'
            : 'Session unavailable.';
        } else if (audioActive) {
          sendBtn.title = 'Play this caller line aloud, then send it to Gemini 4 Live.';
        } else {
          sendBtn.title = 'Send this line directly into the active Gemini 4 Live session.';
        }

        const sendLabel = document.createElement('span');
        if (isThisSending) {
          if (sendingPhase === 'connecting') {
            sendLabel.textContent = 'Connecting…';
          } else if (sendingPhase === 'speaking') {
            sendLabel.textContent = 'Speaking…';
          } else {
            sendLabel.textContent = 'Sending…';
          }
        } else if (alreadySent) {
          sendLabel.textContent = 'Send again';
        } else {
          sendLabel.textContent = 'Send line';
        }
        sendBtn.append(createSendIcon(), sendLabel);
        sendBtn.addEventListener('click', () => handleSendBeat(scenario, beat));

        actions.append(spokenLabel, sendBtn);
        li.append(top, quote, tip, actions);

        const errMsg = beatErrors.get(beat.id);
        if (errMsg) {
          const errEl = document.createElement('p');
          errEl.className = 'cue-beat-error';
          errEl.setAttribute('role', 'alert');
          errEl.textContent = errMsg;
          li.append(errEl);
        }
      }

      beatList.append(li);
    }

    if (focusedTarget && !collapsed) {
      const selector =
        focusedTarget.kind === 'send'
          ? `button.cue-send-btn[data-beat-id="${focusedTarget.beatId}"]`
          : focusedTarget.kind === 'checkbox'
            ? `[data-beat-id="${focusedTarget.beatId}"] input[type="checkbox"]`
            : null;
      const restored = selector ? beatList.querySelector(selector) : null;
      if (restored && !restored.disabled) {
        restored.focus({ preventScroll: true });
      }
    }
  }

  function onToggleClick() {
    collapsed = !collapsed;
    render();
  }

  function onAudioToggleClick() {
    if (!speechSupported) return;
    callerAudioEnabled = !callerAudioEnabled;
    writeCallerAudioPreference(callerAudioEnabled);
    onCallerAudioToggle?.(callerAudioEnabled);
    announce(callerAudioEnabled ? 'Caller audio turned on.' : 'Caller audio turned off.');
    render();
  }

  function onResetClick() {
    completedBeats.clear();
    sentBeats.clear();
    beatErrors.clear();
    announce('Cue card progress cleared.');
    render();
  }

  toggleBtn.addEventListener('click', onToggleClick);
  audioToggleBtn.addEventListener('click', onAudioToggleClick);
  resetBtn.addEventListener('click', onResetClick);

  function setScenario(scenarioId, { resetProgress = false, sessionKey = null } = {}) {
    const normalized = typeof scenarioId === 'string' && scenarioId ? scenarioId : null;
    const sessionChanged = sessionKey !== null && sessionKey !== currentSessionKey;
    if (resetProgress || sessionChanged || normalized !== currentScenarioId) {
      completedBeats.clear();
      sentBeats.clear();
      beatErrors.clear();
      sendingBeatId = null;
      sendingPhase = null;
    }
    if (sessionKey !== null) {
      currentSessionKey = sessionKey;
    }
    currentScenarioId = normalized;
    render();
  }

  function update({ scenarioId, sessionKey, isCallActive, isCallEnded } = {}) {
    if (typeof isCallActive === 'boolean') {
      callActive = isCallActive;
    }
    if (typeof isCallEnded === 'boolean') {
      callEnded = isCallEnded;
    }
    if (scenarioId !== undefined) {
      setScenario(scenarioId, { sessionKey: sessionKey ?? null });
      return;
    }
    const polledId = getScenarioId?.() ?? null;
    if (polledId !== currentScenarioId || (sessionKey !== undefined && sessionKey !== currentSessionKey)) {
      setScenario(polledId, { sessionKey: sessionKey ?? null });
      return;
    }
    render();
  }

  function setCallActive(nextActive) {
    callActive = Boolean(nextActive);
    if (callActive) {
      beatErrors.clear();
    }
    render();
  }

  function setCallEnded(nextEnded) {
    callEnded = Boolean(nextEnded);
    render();
  }

  function setCollapsed(nextCollapsed) {
    collapsed = Boolean(nextCollapsed);
    render();
  }

  function markBeatCompleted(beatId, completed = true) {
    if (!beatId) return;
    if (completed) {
      completedBeats.add(beatId);
    } else {
      completedBeats.delete(beatId);
      sentBeats.delete(beatId);
    }
    render();
  }

  function setCallerAudioEnabled(nextEnabled) {
    callerAudioEnabled = Boolean(nextEnabled);
    writeCallerAudioPreference(callerAudioEnabled);
    render();
  }

  function reset() {
    completedBeats.clear();
    sentBeats.clear();
    beatErrors.clear();
    sendingBeatId = null;
    sendingPhase = null;
    render();
  }

  function destroy() {
    toggleBtn.removeEventListener('click', onToggleClick);
    audioToggleBtn.removeEventListener('click', onAudioToggleClick);
    resetBtn.removeEventListener('click', onResetClick);
  }

  // Initial render if getScenarioId already has a value
  const initialId = getScenarioId?.() ?? null;
  if (initialId) {
    currentScenarioId = initialId;
  }
  render();

  return {
    element: root,
    setScenario,
    update,
    setCallActive,
    setCallEnded,
    setCollapsed,
    setCallerAudioEnabled,
    isCallerAudioEnabled: () => Boolean(speechSupported && callerAudioEnabled),
    markBeatCompleted,
    reset,
    destroy,
  };
}
