export const ATLAS_DISCLOSURE = 'Hello, I’m Atlas, an AI assistant for non-emergency police enquiries. How can I help you today?';

export function usesFixedLiveWording(id) {
  return /^scam-bank-first(?:$|:)/.test(id) || id === 'scam-bank-language-transition' ||
    id === 'demo-disclosure' || id === 'recovery-silence-check' || id === 'handoff-emergency-fallback' || id.startsWith('scam-report-review-');
}
