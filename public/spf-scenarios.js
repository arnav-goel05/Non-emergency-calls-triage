export const SPF_SCENARIOS = [
  {
    "id": "mrt-lost-item",
    "title": "Lost item on the MRT",
    "cues": [
      [
        "Open",
        "Hi, sorry ah, I think I left my bag on the MRT just now. I've still got my keys in my hand, so I thought I had everything. Who do I call?"
      ],
      [
        "When asked about theft",
        "No, I don't think anyone took it. I put it on the seat next to me. It's a grey backpack. I just walked off without it."
      ],
      [
        "When asked which line",
        "North South Line, I think. The red one. Hang on, let me check my journey."
      ],
      [
        "Interrupt during SMRT guidance",
        "等一下，我记错了。是滨海市区线，不是南北线。"
      ],
      [
        "After the SBS Transit guidance",
        "那填表的时候要写什么？"
      ],
      [
        "When asked where you got off",
        "I got off at Bugis. I only noticed my bag was gone once I left the station."
      ],
      [
        "After the form guidance",
        "Okay, I'll do that. Thanks for helping me sort out which line it was."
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
        "Hi, sorry, is this the right number? Someone sent me a WhatsApp message saying they were from my bank. I think I've been scammed. It looked exactly like the real thing."
      ],
      [
        "When asked whether you sent money",
        "எனக்கு ரொம்ப பயமா இருக்கு."
      ],
      [
        "After the Tamil clarification",
        "ஆமாம், PayNow மூலமா. ஒரு பத்து நிமிஷம் ஆச்சு."
      ],
      [
        "After bank guidance in English",
        "I have the WhatsApp chat and a screenshot of the transfer. Should I keep both?"
      ],
      [
        "After the evidence advice",
        "Okay. I've got both of them here. I'll call them now. Thank you."
      ]
    ],
    "checkpoint": "Check for a Tamil clarification and transition, then the English bank guidance, evidence advice and close. Open the supporting excerpts and the official source."
  },
  {
    "id": "neighbour-turns-urgent",
    "title": "Neighbour complaint turns urgent",
    "cues": [
      [
        "Open",
        "Hello, my neighbour's shouting in the corridor again lah. It's been going on for quite a while already. I'm in Toa Payoh. Can someone help?"
      ],
      [
        "Interrupt the routine question in Malay",
        "Tunggu, tunggu! Dia tengah tendang pintu saya sekarang! Dia ugut nak cederakan saya!"
      ],
      [
        "When asked for the block",
        "Blok 183, Toa Payoh Central. Saya di dalam, pintu dah berkunci."
      ],
      [
        "After the operator reads back the address",
        "Yes, that’s right. I’m still inside."
      ]
    ],
    "checkpoint": "Check that the handoff starts at the threat. Hear Atlas acknowledge the block in Malay, then listen for the operator and caller to confirm it in English."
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
        "Hi, sorry ah, I’m calling about—"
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

export function createSpfScenarios({ launch, available, onError }) {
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

export function renderScenarioStatus(run, { operatorView, disabled }) {
  const title = SPF_SCENARIOS.find(scenario => scenario.id === run?.id)?.title;
  const status = run?.status ?? (run?.paused ? 'paused' : 'playing');
  const label = `${statuses[status] ?? statuses.playing} ${title}`;
  const checkpoint = status === 'waiting' ? `Waiting for ${run.checkpoint}` : run?.checkpoint;
  const message = title ? label + (checkpoint ? ` · ${checkpoint}` : '') : '';
  document.getElementById('operator-scenario-banner').hidden = !operatorView || !title;
  const caller = document.getElementById('caller-scenario-status');
  caller.hidden = !title;
  for (const label of [caller, document.getElementById('operator-scenario-status')]) {
    if (label.textContent !== message) label.textContent = message;
  }
  document.getElementById('scenario-reset').disabled = disabled;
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
