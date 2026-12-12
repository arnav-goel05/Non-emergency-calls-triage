const informationRequest = /\b(?:what (?:does|should|do|can|will|information|details|time)|(?:can|could|will) (?:i|you)|how (?:can|do|should)|where (?:can|do|should)|do i (?:have|need)|who (?:do|should|can))\b/i;

const guidance = [
  {
    domain: 'lost',
    matches: /\b(?:lost (?:property|and found)|form)\b.*\b(?:form|details|prepare|ask|need|require|include)\b|\b(?:what|which)\b.*\b(?:form|details|prepare|include)\b/i,
    answer(next) {
      if (next?.route !== 'sbs-transit') return;
      return {
        source: 'https://www.sbstransit.com.sg/las/lostreport.aspx',
        text: 'The SBS Transit Lost & Found form asks for the date and time, where the item was lost or the service used, and an item description. The caller enters their own name, phone and email on the form. They should use fictional details on this demo.',
      };
    },
  },
  {
    domain: 'scam',
    matches: /\b(?:what (?:evidence|details|records|screenshots)|(?:evidence|records|screenshots) (?:should|do|can) i|what should i (?:include|prepare|keep))\b/i,
    answer: () => ({
      source: 'https://www.scamshield.gov.sg/important-information-for-police-report/',
      text: 'For an official scam report, preserve communications such as messages, screenshots and contact details, and any transaction records. Give those to the official reporting service.',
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

export function voiceGuidanceForQuestion(text, domain, next) {
  if (!asksForVoiceGuidance(text)) return;
  for (const entry of guidance) {
    if ((!entry.domain || entry.domain === domain) && entry.matches.test(text)) {
      const answer = entry.answer(next);
      if (answer) return answer;
    }
  }
}
