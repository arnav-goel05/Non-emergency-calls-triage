import { asksMandarinForm } from './spf-mrt-mandarin.js';
import { asksTamilRecords, mentionsTamilRecords, tamilRecordsAnswer } from './spf-scam-tamil.js';
import { callerAssertions } from './spf-caller-text.js';

const informationRequest = /\b(?:what (?:does|should|do|can|will|information|details?|time)|(?:can|could|will) (?:i|you)|how (?:can|do|should)|where (?:can|do|should)|do i (?:have|need)|should i (?:keep|save)|who (?:do|should|can))\b/i;

const recordsStatement = /\bi(?: (?:still have|have|saved|kept|took)|'ve got) (?:the |a |my |some )?(?:(?:whatsapp|transfer|transaction|payment) )?(?:chats?|screenshots?|messages?|records?)\b/i;
const recordsFollowUp = /^\s*(?:and |so )?should i (?:keep|save) (?:both|it|them|those)[?.!\s]*$/i;

export function mentionsScamRecords(assertions) {
  return recordsStatement.test(assertions) || mentionsTamilRecords(assertions);
}

const guidance = [
  {
    domain: 'neighbour',
    matches: /\b(?:what (?:can|should) i do|how (?:can|do|should) i (?:deal|handle|resolve)|can i talk to someone)\b.*\b(?:noise|noisy|neighbou?r|loud music)\b/i,
    answer: referral => referral && { id: referral.id, source: referral.officialSource.url, text: referral.text },
  },
  {
    domain: 'lost',
    matches: /\b(?:lost (?:property|and found)|form)\b.*\b(?:form|details|prepare|ask|need|require|include)\b|\b(?:what|which)\b.*\b(?:form|details|prepare|include)\b/i,
    answer(next) {
      if (next?.route !== 'sbs-transit') return;
      return {
        source: 'https://www.sbstransit.com.sg/las/lostreport.aspx',
        text: 'The SBS Transit Lost & Found form asks for the date and time, where the item was lost or the service used, and an item description.',
      };
    },
  },
  {
    domain: 'scam',
    followUp: recordsFollowUp,
    matches: /\b(?:what (?:evidence|details|records|screenshots)|(?:evidence|records|screenshots) (?:should|do|can) i|should i (?:keep|save) (?:(?:the|my|a) )?(?:(?:whatsapp|transfer|transaction|payment) )?(?:chats?|screenshots?|messages?|records?)|(?:chat|screenshot|transfer record).*\bshould i keep (?:both|it|them)|what should i (?:include|prepare|keep))\b/i,
    answer: () => ({
      source: 'https://www.scamshield.gov.sg/important-information-for-police-report/',
      text: 'Keep the messages and any screenshots. If the transaction is still visible in your banking app, keep that record too so you have it when you speak to your bank.',
    }),
  },
  {
    matches: /\b(?:can|could|will) you (?:file|lodge|submit|send)\b.*\b(?:report|draft)\b/i,
    answer: () => ({
      source: 'https://www.police.gov.sg/e-services/lodge-police-report',
      text: 'Atlas is a simulation. It can help prepare a draft, and the caller files any actual report through the official channel.',
    }),
  },
];

export function asksForVoiceGuidance(text) {
  return informationRequest.test(text);
}

export function voiceGuidanceForQuestion(text, domain, next, previousRecords = false) {
  if (domain === 'scam' && asksTamilRecords(callerAssertions(text, { omitReportedClaims: true }), previousRecords)) {
    return { source: 'https://www.scamshield.gov.sg/important-information-for-police-report/', text: tamilRecordsAnswer(text), tamil: true };
  }
  if (domain === 'lost' && asksMandarinForm(callerAssertions(text))) return guidance.find(entry => entry.domain === 'lost').answer(next);
  if (!asksForVoiceGuidance(text)) return;
  for (const entry of guidance) {
    if (entry.domain && entry.domain !== domain) continue;
    if (entry.matches.test(text) || previousRecords && entry.followUp?.test(text)) {
      const answer = entry.answer(next);
      if (answer) return answer;
    }
  }
}
