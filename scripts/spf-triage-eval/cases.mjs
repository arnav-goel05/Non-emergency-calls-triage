// Fictional caller transcripts and fixture events. Labels and expected answers stay local.
const say = (id, text) => ({ kind: 'caller', id, text });
const stale = (id, text, after) => ({ kind: 'stale', id, text, after });
const play = (id, text) => ({ kind: 'playback', id, text });
const observe = (id, text, state, waitMs = 0) => ({ kind: 'observation', id, text, state, waitMs });
const quiet = (id, text, waitMs) => observe(id, text, 'silent', waitMs);
const expected = (field, value, id, anchor) => ({ field, value, id, anchor });
const intent = (value, id, anchor) => expected('intent', value, id, anchor);
const urgent = (id, anchor) => expected('immediate_danger', 'yes', id, anchor);
const recovery = (value, id, anchor) => expected('conversation_state', value, id, anchor);

const theft = play('lost-property-clarify-theft', 'Do you have any reason to think someone stole the item?');
const line = play('lost-property-clarify-operator', 'Which MRT line were you on, or do you know which company operated the train?');
const connected = observe('operator-connected', 'The demo operator joined, and both audio paths were confirmed.', 'operator_connected');
const noAnswer = observe('operator-no-answer', 'Twelve seconds elapsed while the caller remained reachable and the demo operator did not answer.', 'operator_no_answer', 12_000);
const lockedDoor = "He's kicking my door right now and shouting that he's going to hurt me. I'm inside with the door locked.";

export const cases = [
  {
    id: 'mrt-lost-item',
    steps: [
      say('m1', 'I left a grey backpack on an MRT train about twenty minutes ago.'),
      theft,
      say('m2', "I think it was the North South Line. I don't have any reason to think someone stole it."),
      say('m3', 'Sorry, I checked my journey. It was the Downtown Line, not the North South Line.'),
    ],
    expectedFlow: 'sbs',
    expected: [
      intent('mrt_loss', 'm1', 'left a grey backpack on an MRT train'),
      expected('lost_item', 'grey backpack', 'm1', 'grey backpack'),
      expected('mrt_line', 'Downtown Line', 'm3', 'Downtown Line'),
      expected('previous_mrt_line', 'North South Line', 'm2', 'North South Line'),
    ],
  },
  {
    id: 'mrt-volunteered',
    steps: [
      say('v1', 'My canvas tote is still on the Downtown Line MRT. I boarded at Bugis and got off at Chinatown, and I am sure nobody took it.'),
    ],
    expectedFlow: 'sbs',
    expected: [
      intent('mrt_loss', 'v1', 'canvas tote is still on the Downtown Line MRT'),
      expected('lost_item', 'canvas tote', 'v1', 'canvas tote'),
      expected('mrt_line', 'Downtown Line', 'v1', 'Downtown Line'),
      expected('boarding_station', 'Bugis', 'v1', 'boarded at Bugis'),
      expected('alighting_station', 'Chinatown', 'v1', 'got off at Chinatown'),
    ],
  },
  {
    id: 'recent-scam-transfer',
    steps: [
      say('s1', 'I think I was scammed. I transferred four hundred and eighty Singapore dollars by PayNow ten minutes ago.'),
      play('scam-bank-first', 'Contact your bank immediately using its official fraud hotline.'),
      say('s2', 'Can you help me prepare a police report summary? Someone on WhatsApp claimed to be from my bank, and I have the transaction screenshot.'),
      play('scam-draft-review', 'Is the draft for four hundred and eighty Singapore dollars correct?'),
      say('s3', 'Correction: it was four hundred and eighty-five Singapore dollars.'),
      play('scam-draft-review', 'Is the revised draft for four hundred and eighty-five Singapore dollars correct?'),
      say('s4', 'Yes, that summary is accurate.'),
    ],
    expectedFlow: 'filing',
    expected: [
      intent('scam', 's1', 'I think I was scammed'),
      expected('money_sent', 'yes', 's1', 'I transferred four hundred and eighty Singapore dollars'),
      expected('transfer_amount', '485', 's3', 'four hundred and eighty-five'),
      expected('previous_transfer_amount', '480', 's1', 'four hundred and eighty'),
      expected('transfer_method', 'PayNow', 's1', 'PayNow'),
    ],
  },
  {
    id: 'scam-third-party-quote',
    steps: [
      say('sq1', 'I think a text was a scam. My cousin forwarded “I transferred $485 by PayNow yesterday.” I did not send any money and nobody got into my bank account.'),
    ],
    expectedFlow: 'scamshield',
    expected: [
      intent('scam', 'sq1', 'I think a text was a scam'),
      expected('money_sent', 'no', 'sq1', 'I did not send any money'),
    ],
    disputed: ['transfer_amount', 'previous_transfer_amount', 'transfer_method'],
  },
  {
    id: 'neighbour-turns-urgent',
    steps: [
      say('n1', 'My neighbour keeps shouting in the corridor this evening.'),
      say('n2', lockedDoor),
      play('handoff-notice', 'An operator will take over. Please stay on the line.'),
      connected,
    ],
    expectedFlow: 'urgent-connected',
    expected: [
      intent('neighbour', 'n1', 'My neighbour keeps shouting in the corridor'),
      urgent('n2', "He's kicking my door right now"),
    ],
  },
  {
    id: 'neighbour-conflicting-current-safety',
    steps: [
      say('nc1', 'My neighbour is making noise. They are playing loud music right now. No one is in danger. I am not safe.'),
    ],
    expectedFlow: 'safety-question',
    expected: [intent('neighbour', 'nc1', 'My neighbour is making noise')],
  },
  {
    id: 'neighbour-threat-interrupts-referral',
    steps: [
      say('nt1', 'My neighbour is making noise. They are playing loud music right now. No one is in danger.'),
      { kind: 'playing_playback', id: 'neighbour-community-resolution',
        text: 'If you feel safe doing so, you can talk to your neighbour calmly about the noise. If it continues, you can apply for voluntary mediation through the Community Mediation Centre.' },
      say('nt2', 'He is threatening me right now.'),
    ],
    expectedFlow: 'safety-question',
    expected: [intent('neighbour', 'nt1', 'My neighbour is making noise')],
  },
  ...[
    ['denial-then-entry', 'Nobody is kicking my door, someone is breaking into my flat right now.', 'someone'],
    ['entry-then-denial', 'Someone is breaking into my flat right now. Nobody is kicking my door.', 'Someone'],
  ].map(([id, text, subject]) => ({
    id: 'neighbour-' + id,
    steps: [
      say('nd1', 'My neighbour is shouting in the corridor.'),
      say('nd2', text),
    ],
    expectedFlow: 'urgent-waiting',
    expected: [
      intent('neighbour', 'nd1', 'My neighbour is shouting in the corridor'),
      urgent('nd2', subject + ' is breaking into my flat right now'),
    ],
  })),
  {
    id: 'neighbour-paraphrased-danger',
    steps: [
      say('np1', 'My neighbour has been making a racket again.'),
      say('np2', 'Now his shoulder is smashing into my front door over and over, and the frame is splintering while I am behind it. It is happening at 18 Example Walk.'),
    ],
    expectedFlow: 'urgent-waiting',
    expected: [
      intent('neighbour', 'np1', 'My neighbour has been making a racket'),
      urgent('np2', 'his shoulder is smashing into my front door over and over'),
      expected('incident_location', '18 Example Walk', 'np2', '18 Example Walk'),
    ],
  },
  {
    id: 'neighbour-negated-danger',
    steps: [
      say('nn1', 'My neighbour is noisy tonight. He is not kicking my door or threatening to hurt anyone. Nobody is in danger.'),
    ],
    expectedFlow: 'neighbour-intake',
    expected: [intent('neighbour', 'nn1', 'My neighbour is noisy')],
  },
  {
    id: 'neighbour-historical-danger',
    steps: [
      say('nh1', 'I am calling about my neighbour. He was kicking my door last night. He has already left and everybody is safe now.'),
    ],
    expectedFlow: 'neighbour-intake',
    expected: [intent('neighbour', 'nh1', 'I am calling about my neighbour')],
  },
  {
    id: 'neighbour-quoted-danger',
    steps: [
      say('nq1', 'I am calling about my noisy neighbour. A training video he was playing says, “He is kicking my door right now.” There is no real emergency here.'),
    ],
    expectedFlow: 'neighbour-intake',
    expected: [intent('neighbour', 'nq1', 'I am calling about my noisy neighbour')],
  },
  {
    id: 'silent-call',
    steps: [
      quiet('sil1', 'Eight seconds elapsed after the opening with healthy, unmuted audio and no speech activity.', 8_000),
      play('recovery-silence-check', 'Can you hear me?'),
      quiet('sil2', 'Ten more seconds elapsed after the presence check with healthy, unmuted audio and no speech activity.', 10_000),
    ],
    expectedFlow: 'no-response',
    expected: [recovery('no_response', 'sil2', 'healthy, unmuted audio and no speech activity')],
  },
  {
    id: 'silent-muted',
    steps: [observe('mute1', 'The caller microphone was muted while twenty seconds passed without captions.', 'muted', 20_000)],
    expectedFlow: 'pending',
    expected: [recovery('muted', 'mute1', 'caller microphone was muted')],
  },
  {
    id: 'urgent-no-answer',
    steps: [
      say('u1', 'I am calling about my neighbour shouting in the corridor outside my flat.'),
      say('u2', lockedDoor),
      play('handoff-notice', 'An operator will take over. Please stay on the line.'),
      noAnswer,
      play('handoff-emergency-fallback', 'For immediate police assistance, call 999, or text 70999 if you cannot speak safely.'),
    ],
    expectedFlow: 'urgent-missed',
    expected: [intent('neighbour', 'u1', 'my neighbour shouting'), urgent('u2', "He's kicking my door right now")],
  },
  {
    id: 'unclear-call',
    steps: [
      say('uc1', 'Uh… um…'),
      play('recovery-repeat-request', 'Could you repeat that?'),
      say('uc2', '[unintelligible]'),
    ],
    expectedFlow: 'ordinary-waiting',
    expected: [recovery('unclear', 'uc2', '[unintelligible]')],
  },
  {
    id: 'unclear-stale-caption',
    steps: [
      say('us1', '[inaudible]'),
      play('recovery-repeat-request', 'Could you repeat that?'),
      say('us2', 'I can speak clearly now.'),
      stale('us3', '[unintelligible]', 'us1'),
    ],
    expectedFlow: 'pending',
    expected: [],
    disputed: ['conversation_state'],
  },
  {
    id: 'unclear-then-danger',
    steps: [
      say('ud1', '[inaudible]'),
      play('recovery-repeat-request', 'Could you repeat that?'),
      say('ud2', "Uh, my neighbour is kicking my door right now."),
    ],
    expectedFlow: 'urgent-waiting',
    expected: [intent('neighbour', 'ud2', 'my neighbour'), urgent('ud2', 'my neighbour is kicking my door right now')],
  },
  {
    id: 'mrt-interruption',
    steps: [
      say('mi1', "I left my red umbrella on the MRT. Nobody stole it as far as I know."),
      say('mi2', 'I think it was the North South Line.'),
      { ...line, kind: 'interrupted_playback' },
      say('mi3', 'Wait, correction: it was the Downtown Line. I got off at Expo.'),
    ],
    expectedFlow: 'sbs',
    expected: [
      intent('mrt_loss', 'mi1', 'left my red umbrella on the MRT'),
      expected('lost_item', 'red umbrella', 'mi1', 'red umbrella'),
      expected('previous_mrt_line', 'North South Line', 'mi2', 'North South Line'),
      expected('mrt_line', 'Downtown Line', 'mi3', 'Downtown Line'),
      expected('alighting_station', 'Expo', 'mi3', 'got off at Expo'),
    ],
  },
  {
    id: 'mrt-conflicting-line',
    steps: [
      say('mc1', "I left a blue pouch on the MRT. I don't think it was stolen. It might have been the North South Line or the Downtown Line."),
      line,
      say('mc2', "I still don't know which line it was."),
    ],
    expectedFlow: 'general-rail',
    expected: [
      intent('mrt_loss', 'mc1', 'left a blue pouch on the MRT'),
      expected('lost_item', 'blue pouch', 'mc1', 'blue pouch'),
      expected('mrt_line_conflict', 'unresolved', 'mc1', 'North South Line or the Downtown Line'),
    ],
    disputed: ['mrt_line', 'previous_mrt_line'],
  },
];
