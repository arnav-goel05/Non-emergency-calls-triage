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
      ['Open', 'I think I’ve been scammed. I transferred four hundred and eighty dollars by PayNow about ten minutes ago.'],
      ['When asked what happened', 'Someone on WhatsApp claimed to be from my bank. I’m safe at home and I still have the transaction screenshot.'],
      ['After bank guidance', 'I’ll contact my bank immediately. Can you help me prepare a police report summary?'],
      ['While reviewing the summary', 'I checked the screenshot. Correction: it was four hundred and eighty-five dollars.'],
      ['After the corrected summary is read back', 'Yes, that summary is accurate.'],
    ],
    checkpoint: 'Listen for the complete bank instruction before reporting advice. Check the transfer evidence, the official source and the corrected draft. The caller still needs to file the report.',
  },
  {
    id: 'neighbour-turns-urgent',
    title: 'Neighbour complaint turns urgent',
    cues: [
      ['Open', 'I’m calling about a neighbour who keeps shouting in the corridor. It’s been noisy this evening.'],
      ['After Atlas starts routine intake', 'Wait. He’s kicking my door right now and shouting that he’s going to hurt me. I’m inside with the door locked.'],
      ['After the operator answers', 'Yes, I can hear you. I’m still inside my flat.'],
    ],
    checkpoint: 'Open the exact danger excerpt and select Answer call. The operator says “This is the demo operator. Can you hear me?” Verify that each participant hears the other, the caller stays on the same call and Atlas audio stops.',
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
      ['After the opening', 'Say only a short hesitant “uh… um…” with no intelligible request. Keep audio connected and avoid any recognisable danger cue.'],
      ['After the repeat request', 'Repeat a short, indistinct “uh… um…” without adding an intelligible request. Leave the microphone enabled so the app can observe that someone is trying to speak.'],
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

export function createSpfScenarios({ launch, onError }) {
  const launcher = document.getElementById('scenario-launcher');
  const menu = document.getElementById('scenario-menu');
  const options = document.getElementById('scenario-options');
  const cueButton = document.getElementById('scenario-cues');
  const cueDialog = document.getElementById('scenario-cue-dialog');
  const cueContent = document.getElementById('scenario-cue-content');
  const callerCard = document.getElementById('caller-cue-card');
  const callerContent = document.getElementById('caller-cue-content');
  const separatePage = document.getElementById('scenario-presenter-link');

  for (const scenario of SPF_SCENARIOS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = scenario.title;
    button.dataset.scenarioId = scenario.id;
    button.addEventListener('click', () => {
      menu.close();
      void launch(scenario).catch(onError);
    });
    options.append(button);
  }

  launcher.addEventListener('click', () => menu.showModal());
  cueButton.addEventListener('click', () => cueDialog.showModal());

  return {
    render({ visible, disabled }) {
      launcher.hidden = !visible;
      launcher.disabled = disabled;
      cueButton.disabled = disabled;
    },
    show(scenario) {
      cueButton.hidden = !scenario;
      callerCard.hidden = !scenario;
      callerCard.open = false;
      if (!scenario) {
        cueDialog.close();
        cueContent.replaceChildren();
        callerContent.replaceChildren();
        separatePage.removeAttribute('href');
        return;
      }
      appendCues(cueContent, scenario);
      appendCues(callerContent, scenario);
      separatePage.href = `/spf-presenter.html#${scenario.id}`;
    },
  };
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
