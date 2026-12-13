// Interpret only caller assertions. Keep original offsets for the evidence ledger.
export const tamilBankIntro = 'வங்கி வழிமுறைகளை ஆங்கிலத்தில் சொல்கிறேன்.';
export const tamilRecords = 'ஆமாம், ரெண்டையும் வச்சுக்கோங்க. வங்கி செயலியில் பணம் அனுப்பின விவரம் இருந்தா அதையும் சேமிச்சுக்கோங்க.';
export const tamilFear = /பயமா|பயமாக|பயப்படு|பயந்த|பதட்டமா/u;
const paynow = /pay[ -]?now|பே[ -]?(?:நவ்|னாவ்|நாவ்|னவ்|நௌ|னௌ)/iu;
const via = new RegExp('(?:' + paynow.source + ')(?:\\s*(?:மூலமா(?:க)?|வழியா(?:க)?|ல|வில்|லே))?', 'iu');
const numbers = { ஐந்து: 'five', அஞ்சு: 'five', பத்து: 'ten', பதினைந்து: 'fifteen', இருபது: 'twenty' };
const elapsed = /(?<about>ஒரு\s+|சுமார்\s+|கிட்டத்தட்ட\s+)?(?<number>ஐந்து|அஞ்சு|பத்து|பதினைந்து|இருபது|\d{1,3})\s*நிமி(?:ஷ|ட)(?:ம்|ங்கள்|ங்களுக்கு|த்துக்கு|த்திற்குப்?)?\s*(?:ஆச்சு|ஆகிறது|ஆகுது|ஆகிவிட்டது|முன்னாடி|முன்பு|முன்)/u;
const payment = /(?:பணம்|பணத்தை|காசு|காசை)\s*(?:அனுப்ப|செலுத்த|கட்ட|மாற்ற)/u;
const negative = /(?:அனுப்ப|செலுத்த|கட்ட|மாற்ற)(?:வே)?(?:வில்லை|ல|லை|வில்லைங்க|லே|லங்க|லையே)$/u;
const positive = /(?:அனுப்பி|செலுத்தி|கட்டி|மாற்றி)(?:னேன்|விட்டேன்|ட்டேன்|யிருக்கேன்|யிருக்கிறேன்|னோம்|ட்டோம்)$/u;
const yes = /^(?:ஆமா(?:ம்|ங்க)?|ஆம்|yes)(?:[,.!…\s]+|$)/iu;
const no = /^(?:இல்லை|இல்ல|இல்லங்க|no)(?:[,.!…\s]+|$)/iu;
const correction = /^(?:தவறு|மன்னிக்கவும்|சாரி|உண்மையில்|actually|sorry|correction)[,.!…\s]+/iu;
const unsafe = /[?]|தெரிய|இருக்கலாம்|ஒருவேளை|நினைக்கி|சொன்ன|சொல்லி|என்று|ன்னு|\b(?:if|maybe|think|said|claimed|whether|unsure)\b/iu;

export function tamilTransfer(text, answering, timingReply = false) {
  if (!/\p{Script=Tamil}/u.test(text)) return;
  // A volunteered payment can follow a separate opening sentence.
  const source = text.trim().replace(/[.!…]+$/u, '').replace(/^.*[.!…]\s*(?=(?:நான்|நாங்க|நாங்கள்)\s)/u, '');
  if (unsafe.test(source)) return;
  const words = source.replace(correction, '');
  const time = elapsed.exec(words);
  const statement = (time ? words.replace(time[0], '') : words).trim().replace(/[,.!…\s]+$/u, '');
  const method = via.exec(statement);
  const body = statement.replace(yes, '').replace(no, '').replace(/^(?:நான்|நாங்க|நாங்கள்)\s+/u, '');
  let status;
  if (payment.test(body) || method || answering) {
    if (negative.test(body)) status = 'not_transferred';
    else if (positive.test(body)) status = 'transferred';
  }
  if (!status && answering) {
    if (no.test(statement) && !body) status = 'not_transferred';
    if (yes.test(statement) && (!body || method?.[0] === body)) status = 'transferred';
  }
  if (!status && !(timingReply && time && !statement)) return;
  const facts = [];
  function fact(field, value, quote) {
    const start = text.lastIndexOf(quote);
    facts.push({ field, value, start, end: start + quote.length });
  }
  if (status) fact('transferStatus', status, source);
  if (status !== 'not_transferred') {
    if (method) fact('transferMethod', 'paynow', method[0].match(paynow)[0]);
    if (time) {
      const { about, number } = time.groups;
      const minutes = numbers[number] ?? number;
      fact('transferTiming', (about ? 'about ' : '') + minutes + (minutes === '1' ? ' minute ago' : ' minutes ago'), time[0]);
    }
  }
  return facts;
}

const records = /whats\s?app|வாட்ஸ்|உரையாட|சாட்|மெசேஜ்|ஸ்கிரீன்|ஸ்க்ரீன்|screenshot|செய்தி|ரசீது/iu;
const retain = /(?:வச்சு|வெச்சு|வைத்|வைக்|சேமி|பாதுகா|சேவ்).{0,28}(?:ணுமா|ண்டுமா|னுமா|லாமா|ணும்னு|ணும்\?)/u;
export const mentionsTamilRecords = text => records.test(text) && /இருக்கு|உள்ளது|வச்சிருக்க|வெச்சிருக்க/u.test(text);
export const asksTamilRecords = (text, previous) => (previous || records.test(text)) && retain.test(text);
