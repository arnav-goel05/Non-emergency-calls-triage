export const SPF_SCENARIOS = [
  {
    id: 'mrt-lost-item',
    title: 'Lost item on the MRT',
    cues: [
      ['Open', 'I left a grey backpack on an MRT train about twenty minutes ago. Can you tell me who to contact?'],
      ['When asked which line', 'I think it was the North South Line. I don’t have any reason to think someone stole it.'],
      ['Correct the line', 'Sorry, I checked my journey. It was the Downtown Line, not the North South Line.'],
      ['After the guidance', 'Thanks. I’ll contact the lost-property team myself.'],
    ],
    checkpoint: 'Verify that the correction supersedes the North South Line and that both exact excerpts are reachable. Check the Downtown Line operator’s official source and listen for the current guidance to finish.',
  },
  {
    id: 'recent-scam-transfer',
    title: 'Recent scam transfer',
    cues: [
      ['Open', 'I think I’ve been scammed. I transferred four hundred and eighty Singapore dollars by PayNow about ten minutes ago.'],
      ['After bank guidance', 'I’ll contact my bank immediately. Can you help me prepare a police report summary? Someone on WhatsApp claimed to be from my bank, and I still have the transaction screenshot.'],
      ['While reviewing the summary', 'I checked the screenshot. Correction: it was four hundred and eighty-five Singapore dollars.'],
      ['After the corrected summary is read back', 'Yes, that summary is accurate.'],
    ],
    checkpoint: 'Listen for the complete bank instruction before reporting advice. Check the transfer evidence, the official source and the corrected draft. The caller still needs to file the report.',
  },
  {
    id: 'neighbour-turns-urgent',
    title: 'Neighbour complaint turns urgent',
    cues: [
      ['Open', 'I’m calling about a neighbour who keeps shouting in the corridor. It’s happening in Toa Payoh.'],
      ['After Atlas starts routine intake', 'The incident address is Block 183 Toa Payoh Central. Wait. He’s kicking my door right now and shouting that he’s going to hurt me. I’m inside with the door locked.'],
      ['After the operator reads back the address', 'Yes, that’s the right block. I’m still inside my flat.'],
    ],
    checkpoint: 'Watch the map narrow from the approximate Toa Payoh area to Block 183. Select the incident address to see the supporting caller excerpt. After the handoff, listen for the operator to read the pinned address back to the caller.',
  },
  {
    id: 'silent-call',
    title: 'Silent call',
    cues: [
      ['Throughout the call', 'Keep the microphone enabled and stay silent after the opening and after the spoken check. Listen through the end of both prompts.'],
    ],
    checkpoint: 'Check for one spoken prompt after the opening silence and a No response · unresolved outcome after the second wait. Note the configured confirmation intervals and actual elapsed times.',
  },
  {
    id: 'urgent-no-answer',
    title: 'Urgent handoff with no answer',
    cues: [
      ['Open', 'I’m calling about shouting in the corridor outside my flat.'],
      ['After Atlas starts routine intake', 'Wait. He’s kicking my door right now and shouting that he’s going to hurt me. I’m inside with the door locked.'],
      ['While waiting', 'Stay on the call with the microphone enabled and listen for the emergency guidance.'],
    ],
    checkpoint: 'Leave Answer call untouched. Verify that the alert remains urgent during silence, that the dashboard records no answer and that the caller hears the emergency instructions to the end.',
  },
  {
    id: 'unclear-call',
    title: 'Unclear speech',
    cues: [
      ['After the opening', 'With the microphone enabled, say a sustained, hesitant “uh… um…” without giving an intelligible request.'],
      ['After the repeat request finishes', 'Wait for Atlas to finish speaking, then make a fresh, sustained “uh… um…” without adding an intelligible request.'],
    ],
    checkpoint: 'Listen for one repeat request and check that persistent difficulty leads to ordinary human assistance. Record what Atlas actually heard or did if the provider interprets the audio differently.',
  },
  {
    id: 'mrt-line-interruption',
    title: 'MRT line correction during interruption',
    cues: [
      ['Open', 'I left a grey backpack on an MRT train about twenty minutes ago. I think it was the North South Line. I don’t think anyone stole it.'],
      ['As Atlas starts asking which line', 'Wait, I just checked my journey. It was definitely the Downtown Line, not the North South Line.'],
      ['After the guidance', 'Thanks. I’ll contact Lost & Found myself.'],
      ['Conflict variant, start a fresh call', 'I left a grey backpack on an MRT train. I don’t think anyone stole it. It might have been the North South Line or the Downtown Line.'],
      ['Conflict variant, after the question', 'I’m still not sure which line it was.'],
    ],
    checkpoint: 'Open both line excerpts and replay the interrupted question. Check that the current step is SBS Transit Lost & Found. In the conflict variant, listen for one clarification followed by general rail lost-property guidance.',
  },
];

function appendCues(root, scenario) {
  const heading = document.createElement('h2');
  heading.textContent = scenario.title;
  const note = document.createElement('p');
  note.textContent = 'Fictional rehearsal. Follow the cue when Atlas reaches that point in the conversation.';
  const list = document.createElement('ol');
  for (const [stage, line] of scenario.cues) {
    const item = document.createElement('li');
    const label = document.createElement('strong');
    label.textContent = stage;
    const prompt = document.createElement('p');
    prompt.textContent = line;
    item.append(label, prompt);
    list.append(item);
  }
  const checkpoint = document.createElement('p');
  checkpoint.textContent = scenario.checkpoint;
  root.replaceChildren(heading, note, list, checkpoint);
}

export function createSpfScenarios({ launch, available, pause, resume, onError }) {
  const launcher = document.getElementById('scenario-launcher');
  const menu = document.getElementById('scenario-menu');
  const options = document.getElementById('scenario-options');

  for (const scenario of SPF_SCENARIOS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = scenario.title;
    button.dataset.scenarioId = scenario.id;
    button.disabled = !available(scenario.id);
    button.addEventListener('click', () => {
      menu.close();
      void launch(scenario).catch(onError);
    });
    options.append(button);
  }

  launcher.addEventListener('click', () => menu.showModal());
  launcher.hidden = false;
  document.getElementById('scenario-pause').addEventListener('click', pause);
  document.getElementById('scenario-play').addEventListener('click', resume);

  return {
    render({ disabled }) {
      launcher.disabled = disabled;
    },
  };
}

const statuses = { playing: 'Playing', paused: 'Paused', waiting: 'Waiting', completed: 'Completed', failed: 'Stopped' };

export function renderScenarioStatus(run, { operatorView, hasControls, disabled }) {
  const title = SPF_SCENARIOS.find(scenario => scenario.id === run?.id)?.title;
  const status = run?.status ?? (run?.paused ? 'paused' : 'playing');
  const label = status === 'waiting' ? `Paused ${title}` : `${statuses[status] ?? statuses.playing} ${title}`;
  const checkpoint = status === 'waiting' ? `Waiting for ${run.checkpoint}` : run?.checkpoint;
  const message = title ? label + (checkpoint ? ` · ${checkpoint}` : '') : '';
  document.getElementById('operator-scenario-banner').hidden = !operatorView || !title;
  const caller = document.getElementById('caller-scenario-status');
  caller.hidden = !title;
  for (const label of [caller, document.getElementById('operator-scenario-status')]) {
    if (label.textContent !== message) label.textContent = message;
  }
  const pause = document.getElementById('scenario-pause');
  const play = document.getElementById('scenario-play');
  pause.hidden = !hasControls || status !== 'playing';
  play.hidden = !hasControls || status !== 'paused' && status !== 'waiting';
  pause.disabled = play.disabled = document.getElementById('scenario-reset').disabled = disabled;
}

export function displayPresenterCues() {
  const select = document.getElementById('presenter-scenario');
  const content = document.getElementById('presenter-content');
  for (const scenario of SPF_SCENARIOS) select.add(new Option(scenario.title, scenario.id));
  function showScenario() {
    const scenario = SPF_SCENARIOS.find(({ id }) => id === location.hash.slice(1)) ?? SPF_SCENARIOS[0];
    select.value = scenario.id;
    appendCues(content, scenario);
  }
  select.addEventListener('change', () => { location.hash = select.value; });
  addEventListener('hashchange', showScenario);
  showScenario();
}
