export const SPF_SCENARIOS = [
  {
    "id": "mrt-lost-item",
    "title": "Lost item on the MRT",
    "cues": [
      [
        "Open",
        "Hi, I think I left my bag on the train. Who should I call?"
      ],
      [
        "When asked about theft",
        "I’m pretty sure I left it on the seat."
      ],
      [
        "When asked which line",
        "The North South Line, I think."
      ],
      [
        "Interrupt during SMRT guidance",
        "Hang on, I just checked my journey. It was the Downtown Line."
      ],
      [
        "After the SBS Transit guidance",
        "What do I need for the form?"
      ],
      [
        "When asked where you got off",
        "I got off at Bugis. I only realised the bag was missing after I got off."
      ],
      [
        "After the form guidance",
        "Okay, thanks. I’ll do that."
      ]
    ],
    "checkpoint": "Check the interrupted SMRT reply, the corrected SBS Transit guidance and the Bugis alighting station on the map. Open the linked excerpts and the official source."
  },
  {
    "id": "recent-scam-transfer",
    "title": "Recent scam transfer",
    "cues": [
      [
        "Open",
        "Hi, I think I’ve been scammed. Someone messaged me on WhatsApp saying they were from my bank."
      ],
      [
        "When asked whether you sent money",
        "Yeah, I sent it by PayNow about ten minutes ago."
      ],
      [
        "After bank guidance",
        "Okay. I’ve still got the WhatsApp chat and the transfer screenshot. Should I keep both?"
      ],
      [
        "After the evidence advice",
        "Got it. I’ll call them now."
      ]
    ],
    "checkpoint": "Check that Atlas asks whether money was sent, gives bank guidance and answers what records to keep. Open the supporting excerpts and the official source."
  },
  {
    "id": "neighbour-turns-urgent",
    "title": "Neighbour complaint turns urgent",
    "cues": [
      [
        "Open",
        "Hi, my neighbour’s shouting in the corridor again. It’s happening in Toa Payoh."
      ],
      [
        "Interrupt the routine question",
        "Wait, he’s kicking my door now. He’s saying he’ll hurt me."
      ],
      [
        "When asked for the block",
        "Block one hundred and eighty-three, Toa Payoh Central. I’m inside with the door locked."
      ],
      [
        "After the operator reads back the address",
        "Yes, that’s right."
      ]
    ],
    "checkpoint": "Check that the handoff starts at the threat and the map narrows from Toa Payoh to Block 183. Open the address excerpt and hear the operator confirm it on the same call."
  },
  {
    "id": "silent-call",
    "title": "Silent call",
    "cues": [
      [
        "Throughout the call",
        "Stay silent after the greeting and the presence check."
      ]
    ],
    "checkpoint": "Check for one spoken prompt and a No response · unresolved outcome after the second wait."
  },
  {
    "id": "unclear-call",
    "title": "Unclear speech",
    "cues": [
      [
        "After the greeting",
        "Hi, I’m calling about—"
      ],
      [
        "After Atlas asks you to repeat",
        "It’s about what happened at—"
      ]
    ],
    "checkpoint": "Trail off in each clip. Check for one request to repeat and an ordinary human handoff."
  }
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
  const buttons = [];

  for (const id of ['home-scenario-options', 'scenario-options']) {
    const options = document.getElementById(id);
    for (const scenario of SPF_SCENARIOS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = scenario.title;
      button.dataset.scenarioId = scenario.id;
      button.addEventListener('click', () => {
        if (menu.open) menu.close();
        void launch(scenario).catch(onError);
      });
      buttons.push(button);
      options.append(button);
    }
  }

  launcher.addEventListener('click', () => menu.showModal());
  document.getElementById('scenario-pause').addEventListener('click', pause);
  document.getElementById('scenario-play').addEventListener('click', resume);

  return {
    render({ disabled, hasSession }) {
      launcher.hidden = !hasSession;
      launcher.disabled = disabled;
      for (const button of buttons) {
        button.disabled = disabled || !available(button.dataset.scenarioId);
      }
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
