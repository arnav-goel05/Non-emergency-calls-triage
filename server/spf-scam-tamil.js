import { callerClauses } from './spf-caller-text.js';

// Interpret only caller assertions. Keep original offsets for the evidence ledger.
export const tamilBankIntro = 'வங்கி வழிமுறைகளை ஆங்கிலத்தில் சொல்கிறேன்.';
const tamilRecords = 'ஆமாம், ரெண்டையும் வச்சுக்கோங்க. வங்கி செயலியில் பணம் அனுப்பின விவரம் இருந்தா அதையும் சேமிச்சுக்கோங்க.';
export const tamilFear = /பயமா|பயமாக|பயப்படு|பயந்த|பதட்டமா/u;
const paynow = /pay[ -]?now|பே[ -]?(?:நவ்|னாவ்|நாவ்|னவ்|நௌ|னௌ)/iu;
const via = new RegExp('(?:' + paynow.source + ')(?:\\s*(?:மூலம்|மூலமா(?:க)?|வழியா(?:க)?|ல|வில்|லே))?', 'iu');
const yesVia = new RegExp(String.raw`^\s*yes[,.!…;\s]+(${via.source})$`, 'iu');
const numbers = { ஐந்து: 'five', அஞ்சு: 'five', பத்து: 'ten', பதினைந்து: 'fifteen', இருபது: 'twenty' };
const elapsed = /(?<about>ஒரு\s+|சுமார்\s+|கிட்டத்தட்ட\s+)?(?<number>ஐந்து|அஞ்சு|பத்து|பதினைந்து|இருபது|\d{1,3})\s*நிமி(?:ஷ|ட)(?:ம்|ங்கள்|ங்களுக்கு|த்துக்கு|த்திற்குப்?)?\s*(?:ஆச்சு|ஆகிறது|ஆகுது|ஆகிவிட்டது|முன்னாடி|முன்பு|முன்)/u;
const payment = /^(?:பணம்|பணத்தை|காசு|காசை)\s*/u;
const anyPayment = /^(?:(?:எந்த(?:ப்)?\s*)?பணமும்|எந்த(?:க்)?\s*காசும்|(?:பணம்|காசு)\s+(?:எதுவும்|எதையும்|ஏதும்))\s+/u;
const negative = /^(?:அனுப்ப|செலுத்த|கட்ட|மாற்ற)(?:வே(?:\s*இல்லை|யில்லை)(?:ங்க)?|(?:வே)?(?:வில்லை|ல|லை|வில்லைங்க|லே|லங்க|லையே))$/u;
const positive = /^(?:அனுப்பி|செலுத்தி|கட்டி|மாற்றி)(?:னேன்|\s*விட்டேன்|ட்டேன்|யிருக்கேன்|யிருக்கிறேன்|னோம்|ட்டோம்)$/u;
const yes = /^(?:ஆமா(?:ம்|ங்க)?|ஆம்|yes)(?:[,.!…\s]+|$)/iu;
const no = /^(?:இல்லை|இல்ல|இல்லங்க|no)(?:[,.!…\s]+|$)/iu;
const contrast = /^(?:ஆனால்|ஆனா|ஆனாலும்|இருந்தாலும்|but)[,\s]+/iu;
const adverb = /^(?:இன்னும்|இன்னமும்|இதுவரை|இதுவரைக்கும்|இதுவரையில்|இப்போ|இப்போது)\s+/u;
const correction = /^(?:தவறு|மன்னிக்கவும்|சாரி|உண்மையில்|actually|sorry|correction)[,.!…\s]+/iu;
// The reported-speech suffix ன்னு also occurs inside இன்னும் (yet).
const unsafe = /[?]|தெரிய|இருக்கலாம்|ஒருவேளை|நினைக்கி|சொன்ன|சொல்லி|என்று|ன்னு(?!ம்)|\b(?:if|maybe|think|said|claimed|whether|unsure)\b/iu;

function transferStatement(statement, answering) {
  const words = statement.replace(contrast, '').replace(correction, '');
  const body = words.replace(yes, '').replace(no, '').replace(adverb, '')
    .replace(/^(?:நான்|நாங்க|நாங்கள்)\s+/u, '').replace(adverb, '');
  const method = via.exec(body);
  // An unclear provider can precede explicit money, but cannot establish a method or imply money.
  const object = method ? body.replace(via, '').trim().replace(/,$/u, '').trimEnd()
    : body.replace(/^[\p{L}\p{M}\d-]+\s+(?:மூலம்|மூலமா(?:க)?|வழியா(?:க)?)\s+/u, '');
  const anyMoney = anyPayment.test(object);
  const verb = object.replace(anyMoney ? anyPayment : payment, '').replace(adverb, '');
  // A bare verb can answer the transfer question, but an explicit object
  // such as a screenshot must never inherit "money" from the question.
  if (anyMoney || payment.test(object) || method || (answering && object === body)) {
    if (negative.test(verb)) return { status: 'not_transferred' };
    if (!anyMoney && positive.test(verb)) return { status: 'transferred', method };
  }
  if (!answering) return;
  if (no.test(words) && !body) return { status: 'not_transferred' };
  if (yes.test(words) && !object) return { status: 'transferred', method };
}

export function tamilScamFacts(text, answering, timingReply, englishTransferStart) {
  if (!/\p{Script=Tamil}/u.test(text)) return [];
  const facts = [];
  let transfer;
  let timing;
  let detailEnd;
  let recordsFact;
  for (const clause of callerClauses(text)) {
    const source = clause.text.trim();
    if (!source) continue;
    const start = clause.start + clause.text.indexOf(source);
    const span = quote => ({ start: start + source.indexOf(quote), end: start + source.indexOf(quote) + quote.length });
    // Speech captions may join the statement and “should I keep both?” without punctuation.
    const pronoun = source.search(/\s+(?:இரண்டையும்|ரெண்டையும்|அவற்றை(?:ச்)?)\s+/u);
    const comma = source.lastIndexOf(',');
    const recordText = comma >= 0 && retain.test(source.slice(comma + 1))
      ? source.slice(0, comma).trimEnd()
      : pronoun >= 0 && retain.test(source.slice(pronoun)) ? source.slice(0, pronoun)
      : clause.question ? '' : source;
    if (!unsafe.test(recordText) && mentionsTamilRecords(recordText)) {
      const screenshot = /ஸ்கிரீன்|ஸ்க்ரீன்|screenshot/iu.test(recordText);
      const chat = /உரையாட|சாட்|மெசேஜ்|செய்தி|chat|messages?/iu.test(recordText);
      const value = chat && screenshot ? 'Chat and screenshot' : screenshot ? 'Screenshot' : chat ? 'Messages' : 'Records';
      recordsFact = { field: 'records', value, ...span(recordText) };
    }
    if (clause.question || unsafe.test(source)) continue;
    // A correction can follow the first answer without a sentence break.
    // Keep the subject and object intact so other people's actions and
    // non-payment verbs cannot be mistaken for the caller's transfer.
    let revision;
    for (const boundary of source.matchAll(/[,\s]+/gu)) {
      const tail = source.slice(boundary.index + boundary[0].length);
      if (!contrast.test(tail) && !(boundary[0].includes(',') && no.test(tail))) continue;
      if (!/\p{Script=Tamil}/u.test(tail)) continue;
      const revised = transferStatement(tail, answering);
      if (revised) revision = { ...revised, ...span(tail) };
    }
    if (revision) {
      transfer = revision;
      detailEnd = transfer.end;
      timing = undefined;
      continue;
    }
    const time = elapsed.exec(source);
    const statement = (time ? source.replace(time[0], '') : source).trim().replace(/[,\s]+$/u, '');
    // In a mixed reply, bind an English yes only to an immediately
    // following PayNow method, even across a sentence break.
    const methodReply = answering && yesVia.exec(text.slice(0, start) + statement);
    const english = englishTransferStart >= start && englishTransferStart < clause.end;
    const assertion = english ? {} : /\p{Script=Tamil}/u.test(statement) && transferStatement(statement, answering);
    const adjacent = detailEnd !== undefined && /^[.!…;\s]*$/u.test(text.slice(detailEnd, start));
    if (methodReply) {
      const at = text.search(/\S/u);
      transfer = { status: 'transferred', start: at, end: at + 'yes'.length, method: via.exec(methodReply[1]) };
      detailEnd = clause.end;
    } else if (assertion) {
      transfer = { ...assertion, ...span(source) };
      detailEnd = transfer.end;
      timing = undefined;
    } else if (adjacent && transfer.status === 'transferred' && via.exec(statement)?.[0] === statement) {
      transfer.method = via.exec(statement);
      detailEnd = clause.end;
    } else if (statement || !(adjacent || timingReply)) continue;

    if (time && transfer?.status !== 'not_transferred') {
      const { about, number } = time.groups;
      const minutes = numbers[number] ?? number;
      const value = (about ? 'about ' : '') + minutes + (minutes === '1' ? ' minute ago' : ' minutes ago');
      timing = { field: 'transferTiming', value, ...span(time[0]) };
    }
  }
  if (recordsFact) facts.push(recordsFact);
  if (transfer?.status) {
    const { status, method, start, end } = transfer;
    facts.push({ field: 'transferStatus', value: status, start, end });
    if (method) {
      const match = method[0].match(paynow)[0];
      const at = text.indexOf(match, start);
      facts.push({ field: 'transferMethod', value: 'paynow', start: at, end: at + match.length });
    }
  }
  if (timing) facts.push(timing);
  return facts;
}

const records = /whats\s?app|வாட்ஸ்|உரையாட|சாட்|மெசேஜ்|ஸ்கிரீன்|ஸ்க்ரீன்|screenshot|செய்தி|ரசீது/iu;
const retain = /(?:வச்ச[ுி]|வெச்ச[ுி]|வைத்|வைக்|சேமி|பாதுகா|சேவ்).{0,28}(?:ணுமா|ண்டுமா|னுமா|லாமா|ணும்னு|ணும்\?)/u;
export const mentionsTamilRecords = text => records.test(text) && /(?:இருக்கு|இருக்கின்றன|உள்ளது|வச்சிருக்கேன்|வெச்சிருக்கேன்)$/u.test(text.trim().replace(/[.!]+$/u, ''));
export const asksTamilRecords = (text, previous) => (previous || records.test(text)) && retain.test(text);

export function tamilRecordsAnswer(text) {
  return /(?:இரண்டையும்|ரெண்டையும்|அவற்றை)/u.test(text) ? tamilRecords : tamilRecords.replace('ரெண்டையும் ', '');
}
