export const ATLAS_DISCLOSURE = 'Hello, I’m Atlas, an AI assistant for non-emergency police enquiries. How can I help you today?';

function normalise(text) {
  return text.toLowerCase().replace(/\bseven[ -]+zero[ -]+nine[ -]+nine[ -]+nine\b/g, '70999')
    .replace(/\bnine[ -]+nine[ -]+nine\b/g, '999')
    .replace(/\bpolice inquiries\b/g, 'police enquiries').replace(/[^a-z0-9]/g, '');
}

export function verifiedDisclosure(text) {
  return normalise(text) === normalise(ATLAS_DISCLOSURE);
}

// Evaluate the requested content independently of any leading listening cue.
function withoutListeningCue(text) {
  return text.trim().replace(/[’‘]/g, "'").replace(/^(?:(?:m+[ -]?hm+|mm+|uh[ -]?huh|okay|alright|got it|understood|i (?:hear you|understand)|i'm (?:here )?with you|take your time|that sounds (?:hard|difficult|stressful)|i'm sorry(?: to hear that)?)\b[\s,.!…—-]*)+/i, '');
}

export function substantiveLiveSpeech(text) {
  return withoutListeningCue(text).split(/\s+/).filter(Boolean).length >= 4;
}

export function usesFixedLiveWording(id) {
  return /^scam-bank-first(?:$|:)/.test(id) || id === 'scam-bank-language-transition' ||
    id === 'demo-disclosure' || id === 'recovery-silence-check' || id === 'handoff-emergency-fallback' || id.startsWith('scam-report-review-');
}

function exactWords(text) {
  return text.normalize('NFC').toLowerCase().replace(/[\p{P}\s]/gu, '');
}

export function verifiesLiveSpeech(id, expected, heard) {
  if (id === 'demo-disclosure') return verifiedDisclosure(heard);
  if (id === 'recovery-silence-check' || id === 'scam-bank-language-transition' || /^scam-bank-first(?:$|:)/.test(id)) {
    return Boolean(exactWords(expected)) && exactWords(heard) === exactWords(expected);
  }
  const caption = heard.replace(/[’‘]/g, "'");
  // A brief acknowledgment can precede the requested Live readout.
  // Require the complete, unmodified critical message after it.
  const readout = caption.replace(/^\s*(?:(?:okay|alright|got it|understood|sure|mm[ -]?hmm|mhm|uh[ -]?huh|thanks(?:[ ,—-]+that's helpful| for correcting that)?|i understand|i'm with you|i'll (?:take that down|help with that|(?:update|correct|check|note) that)(?: now)?)\b[\s,.!—-]*)+/i, '');
  if (id.startsWith('scam-report-review-')) return normaliseDraft(readout) === normaliseDraft(expected);
  return normalise(readout) === normalise(expected);
}

// A topic can occur in an acknowledgement too. Require the question or
// recommendation in one clause, even before Live emits final punctuation.
const statusQuestion = /^(?:(?:and|so|just to (?:check|confirm|clarify))\s+)?(?:did|have|has|was|were|is|are|do|can|could)\b/i;
const scamQuestions = {
  'scam-check-transfer': [
    statusQuestion,
    /\b(?:send|sent|transfer|transferred|pay|paid|payment)\b/i,
    /\b(?:money|funds|cash|anything|payment|pay them|paid them|a (?:bank )?transfer|transfer (?:go|gone) through)\b/i,
  ],
  'scam-check-account': [
    statusQuestion,
    /\b(?:account|card|banking|bank)\b/i,
    /\b(?:(?:get|gain|have|got|gained|has|had) access|access(?:ed)? (?:to|your|any|the)|accessed|compromised|shared?|exposed|taken over|used)\b/i,
  ],
  'scam-offer-report-draft': [/^(?:would|do|shall|can|could|may) (?:you|i|we)\b/i, /\b(?:draft|report)\b/i],
  'scam-report-amount': [
    /^(?:about |roughly |approximately )?(?:how much|what (?:was the )?(?:amount|sum))\b/i,
    /\b(?:transfer(?:red)?|send|sent|pay|paid|payment|amount|sum|money|was (?:it|that))\b/i,
  ],
  'scam-report-timing': [
    /^(?:about |roughly |approximately )?(?:when|what time|how long ago)\b/i,
    /\b(?:transfer(?:red)?|send|sent|pay|paid|payment|happen(?:ed)?|take place|was (?:it|that))\b/i,
  ],
  'scam-report-correction': [
    /^(?:what|which|how)\b/i,
    /\b(?:correct(?:ed|ing)?|change[ds]?|changing|updated?|fix(?:ed)?|wrong|incorrect)\b/i,
  ],
};

const scamAdvice = {
  'scamshield-check': /^(?:call|contact|phone|ring|reach)\b.*\b(?:scam\s?shield|1799|one seven nine nine)\b/i,
  'scam-report-ready': /^(?:file|submit|lodge|make)\b.*\breport\b/i,
  'scam-bank-first': /^(?:call|contact|phone|ring|reach(?: out to)?|get in touch with)\b.*\b(?:bank|fraud hotline)\b/i,
  'scam-evidence-answer': /^(?:keep|save|preserve|hold on to)\b.*\b(?:chats?|messages?|records?|screenshots?|evidence|receipts?|conversations?|proof|details|them|both|it)\b/i,
};

// Require a question about sending money. A listening cue, the word
// "money", or an unfinished verb cannot settle the requested question.
function tamilTransferQuestion(clause) {
  const subject = /^(?:நீங்க(?:ள்)?\s+)?(?:உங்க(?:ள்)?\s+கணக்கிலிருந்து\s+)?(?:யாரு?க்காவது\s+)?(?:ஏதாவது\s+|ஏதும்\s+)?(?:பணம்|பணத்தை|காசு|தொகை)\s+/u;
  const ending = /^(?:அனுப்பி(?:னீங்களா|னீர்களா|யிருக்கிறீர்களா|யிருக்கீங்களா|ட்டீங்களா|விட்டீர்களா|விட்டீங்களா)|செலுத்தினீர்களா|மாற்றினீர்களா|பரிமாற்றம் செய்தீர்களா)$/u;
  return subject.test(clause) && ending.test(clause.replace(subject, '').trim());
}

function matchesScamClause(route, clause) {
  if (route === 'scam-check-transfer' && tamilTransferQuestion(clause)) return true;
  const question = scamQuestions[route];
  if (question) {
    const request = route.startsWith('scam-report-')
      ? clause.replace(/^(?:can|could) you (?:please )?(?:tell me|confirm|remember|recall)\s+/i, '') : clause;
    return clause.split(/\s+/).length >= 3 && question.every(pattern => pattern.test(request));
  }
  // An explicit recommendation can introduce an imperative. Match the
  // subject and predicate so intervening words need no phrase-by-phrase list.
  const recommendation = clause.replace(/^(?:the|your) (?:first|next|most important) (?:thing|step|action|priority)\b.*?\bis (?:to )?/i, '');
  const action = recommendation.replace(/^(?:(?:first(?: of all)?|yes|now|please|do|immediately|you (?:still )?(?:should|need to|must|can)|i recommend(?: you)?)\s+)+/i, '');
  return scamAdvice[route].test(action);
}

// Caller answers cover the lost form, report filing and the unverified
// answer fallback. Require an answer or offer even after a long listening cue.
const callerAnswers = [
  /\b(?:can|could|try|consider)\b.*\b(?:mediation|talk(?:ing)? to your neighbou?r|speak(?:ing)? to your neighbou?r)\b/i,
  /\b(?:asks? for|requires?|include|provide|need)\b.*\b(?:date|location|description|station|where)\b/i,
  /\b(?:can|can't|cannot|need to|must|should|will|(?:atlas|it) helps?)\b.*\b(?:draft|file|submit|lodge)\b/i,
  /\b(?:can't|cannot|couldn't|could not|unable to) (?:verify|confirm|check|answer)\b/i,
  /\b(?:would you|can i|you can|i can)\b.*\boperator\b/i,
];

// A comma can introduce the caller's quoted question. Check for reported
// speech before splitting it off or stripping a leading listening cue.
// A standalone “I understand,” can still introduce actual guidance.
const callerRecap = /\b(?:i (?:hear you|understand|see|know)(?=\s+\w)|you(?:'re| are| were)? (?:asking|wondering|asked|said|mentioned|want to know))\b/i;

function hasDelivery(text, matches, final = false) {
  return text.replace(/[’‘]/g, "'").split(/[.!?…;]+|\bbut\b/i).some((sentence, index, sentences) => {
    if (callerRecap.test(sentence)) return false;
    const complete = final || index < sentences.length - 1;
    return sentence.split(/[,—:]+/).some((part, i, parts) =>
      matches(withoutListeningCue(part), complete && i === parts.length - 1));
  });
}

function repeatRequest(clause, endsSentence) {
  // Every English request can still acquire a deferral such as “later”.
  // Require a complete action at punctuation or measured playback completion.
  if (endsSentence) {
    const action = clause.replace(/^would you mind (repeat|say|try)ing\b/i, '$1')
      .replace(/^(?:(?:can|could|would|will) you )?(?:please )?/i, '')
      .replace(/ (?:please|now)$/i, '');
    if (/^try again$/i.test(action)) return true;
    if (/^go over (?:it|that|this) (?:again|once more|one more time)$/i.test(action)) return true;
    if (/^repeat(?: (?:it|that|this|(?:your|the) (?:last )?(?:sentence|question|answer|message|part|words|request|details)))?(?: (?:once|again|once more|one more time))?$/i.test(action)) return true;
    if (/^say (?:it|that|this) (?:again|once (?:more|again)|one more time|(?:a (?:bit|little) )?(?:slower|louder|more (?:clearly|slowly))(?: once more)?)$/i.test(action)) return true;
  }

  const mandarin = clause.replace(/\s/g, '');
  if (/^(?:请问|麻烦|请)?(?:您|你)?(?:能不能|能否|可以|能|可不可以)?(?:请|麻烦)?(?:您|你)?(?:再(?:说|讲|說|講)(?:一遍|一次|一下)|再?(?:重复|重複)(?:一遍|一次|一下))/.test(mandarin)) return true;
  if (/^(?:boleh(?:kah)?|tolong|sila|mohon|minta) (?:(?:anda|awak|encik|puan) )?(?:tolong )?ulang(?:i|kan)?\b/i.test(clause)) return true;
  return /^(?:தயவு செய்து |தயவுசெய்து )?(?:நீங்கள் |நீங்க )?(?:மீண்டும்|மறுபடியும்|இன்னொரு முறை|மறுபடி|இன்னொரு தடவை|ஒரு முறை|திரும்ப) (?:சொல்ல(?:ுங்கள்|ுங்க| முடியுமா|லாமா)|கூற(?:ுங்கள்| முடியுமா))/u.test(clause);
}

function hasRepeatRequest(text, final) {
  // Keep hesitations and retry modifiers in the same clause as the request.
  const caption = text.normalize('NFC').replace(/[。！？]/g, '.').replace(/，/g, ',')
    .replace(/\s+/g, ' ').replace(/a (?:bit|little) more, once more/i, 'once more')
    .replace(/\s*,\s*(please|now|once more)(?=\s*(?:[.!?…;]|$))/gi, ' $1');
  // “What you said” is the object here. Keep any preceding recap intact.
  const request = caption.replace(/\b(repeat(?:ing)?|say(?:ing)?) what you (?:just )?said\b/gi, '$1 that');
  return hasDelivery(request, repeatRequest, final);
}

const promptChecks = [
  [/^lost-property:.*:clarify-theft/, /\b(?:steal|stole|stolen|theft|take|taken|took|misplaced|left (?:it |the bag )?behind)\b/i],
  [/^lost-property:.*:clarify-operator/, /\b(?:train|line|operator|route|station)\b/i],
  [/^lost-property:.*:sbs-transit/, /\bs\s*b\s*s\s+transit\b/i],
  [/^lost-property:.*:smrt/, /\bs\s*m\s*r\s*t\b/i],
  [/^lost-form-station/, /\b(?:get off|got off|alight|station|exit)\b/i],
  [/^lost-form-answer/, /\b(?:form|description|describe|bugis)\b/i],
  [/^recovery-silence/, /\b(?:still (?:there|on the line|with me|need help)|tell me|can you hear)\b/i],
  [/^handoff-notice/, /\b(?:operator|stay on the line)\b/i],
  [/^neighbour-intake/, /\b(?:happening|going on|happened|now)\b/i],
];

const localizedPromptChecks = [
  [/^lost-property:\d+:clarify-theft.*:zh(?:[:]|$)/, /被偷|偷(?:走|了|拿)|盗窃|盜竊/],
  [/^lost-property:\d+:clarify-operator.*:zh(?:[:]|$)/, /(?:哪|什么|甚麼).{0,12}(?:线|線|运营商|營運商)/],
  [/^lost-property:\d+:sbs-transit.*:zh(?:[:]|$)/, /新捷运|新捷運|\bs\s*b\s*s\s+transit\b/i],
  [/^lost-form-station:\d+:zh(?:[:]|$)/, /(?:哪里|哪裡|哪儿|哪兒|哪.{0,6}站).{0,10}(?:下[车車]|出站)|(?:下[车車]|出站).{0,10}(?:哪里|哪裡|哪儿|哪兒|哪.{0,6}站)/],
  [/^lost-form-answer:\d+:zh(?:[:]|$)/, /(?:填|写|寫|提供|注明|註明|描述).{0,25}(?:日期|时间|時間|地点|地點|路线|路線|特征|特徵|武吉士)/],
  [/^neighbour-safety:ms(?:[:]|$)/, /\b(?:bahaya|selamat|keselamatan)\b/i],
  [/^neighbour-timing:ms(?:[:]|$)/, /\b(?:bila(?:kah)?|pukul berapa|jam berapa|waktu)\b/i],
  [/^scam-evidence-answer:ta:/, /வச்சு|வைத்திரு|வைத்துக்கொள்|சேமி|பாதுகா/u],
];

export function englishFarewell(text) {
  const words = text.trim().replace(/[’‘]/g, "'").replace(/[,.!\s]+/g, ' ').trim();
  return /^(?:(?:okay|alright|you're welcome|you are welcome|thanks for calling|thank you for calling) )?(?:(?:goodbye|bye)(?: take care| bye)?|take care(?: goodbye| bye)?|have a (?:good|great|nice) (?:day|evening|night)|(?:i )?hope you (?:find|get) (?:your (?:bag|backpack|item)|it)(?: back)?(?: soon)?)$/i.test(words);
}

export function matchesLivePrompt({ id }, text, { final = false } = {}) {
  if (/^(?:lost|neighbour|scam)-close:\d+$/.test(id)) {
    return final && (englishFarewell(text) || /^you(?:['’]re| are) welcome[.!]?$/i.test(text.trim()));
  }
  const localized = localizedPromptChecks.find(([pattern]) => pattern.test(id));
  if (localized?.[1].test(text)) return true;
  if (id === 'scam-check-transfer:clarify') return hasDelivery(text, tamilTransferQuestion);
  const route = id.split(':')[0].replace(/^(scam-report-(?:ready|correction))-\d+$/, '$1');
  if (Object.hasOwn(scamQuestions, route) || Object.hasOwn(scamAdvice, route)) {
    return hasDelivery(text, clause => matchesScamClause(route, clause));
  }
  // Unknown scam steps must never be fulfilled by word count alone.
  if (route.startsWith('scam-')) return false;
  if (route === 'recovery-repeat-request') return hasRepeatRequest(text, final);
  if (id === 'handoff-demo-address-ack:ms') {
    return hasDelivery(text, (clause, complete) => complete && (
      /\bsaya (?:(?:dah|sudah|telah) )?(?:catat|mencatat|terima|menerima|rekod|merekodkan)\b.*\b(?:alamat(?:nya)?|blok)\b/i.test(clause) ||
      /\b(?:alamat(?:nya)?|blok)\b.*\b(?:dah|sudah|telah) (?:dicatat|diterima|direkodkan|saya (?:catat|terima|rekod))\b/i.test(clause)
    ), final);
  }
  if (route === 'caller-answer') {
    return hasDelivery(text, clause => callerAnswers.some(pattern => pattern.test(clause)));
  }
  const check = promptChecks.find(([pattern]) => pattern.test(id));
  if (!check) return substantiveLiveSpeech(text);
  const content = withoutListeningCue(text);
  return content.split(/\s+/).length >= 3 && check[1].test(content);
}

const spokenNumbers = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const numberWord = '(?:' + [...Object.keys(spokenNumbers), 'hundred', 'thousand'].join('|') + ')';
const spokenNumber = new RegExp('\\b' + numberWord + '(?:[ -]+(?:and[ -]+)?' + numberWord + ')*\\b', 'gi');

function normaliseDraft(text) {
  const value = text.toLowerCase()
    .replace(/\b(?:sgd|s\$)\s*([0-9,.]+)/g, '$1 singapore dollars')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/(\d)\.(?=\d)/g, '$1 decimal ')
    .replace(spokenNumber, expression => {
      const words = expression.split(/[ -]+/).filter(word => word !== 'and');
      const leading = spokenNumbers[words[0]];
      const next = spokenNumbers[words[1]];
      if (words.length > 1 && words.every(word => spokenNumbers[word] < 10)) {
        return words.map(word => spokenNumbers[word]).join('');
      }
      if ((words.length === 2 || words.length === 3 && spokenNumbers[words[2]] < 10) &&
          leading > 0 && leading < 10 && next >= 20) {
        return String(leading * 100 + next + (spokenNumbers[words[2]] ?? 0));
      }
      let sum = 0;
      let group = 0;
      for (const word of words) {
        if (word === 'thousand') {
          sum += (group || 1) * 1000;
          group = 0;
        } else if (word === 'hundred') {
          group = (group || 1) * 100;
        } else {
          group += spokenNumbers[word];
        }
      }
      return String(sum + group);
    })
    .replace(/\bis this correct\b/g, 'is that correct');
  return normalise(value);
}
