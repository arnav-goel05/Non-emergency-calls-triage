# Atlas SPF triage guide

This guide covers the five calls in the [SPF scenario picker](../public/spf-scenarios.js) and the fallback for an unanswered urgent handoff. Each section describes the prototype, an intake checklist, and the next steps in order. The cited Singapore Police Force (SPF) and other public resources support the referrals. The checklists, dialogue, timers, and handoff handling describe Atlas's fictional prototype. Atlas can request a demo operator and prepare an intake draft. Any actual emergency call or report must go through its official channel.

1. [Lost item on the MRT](#1-lost-item-on-the-mrt)
2. [Recent scam transfer](#2-recent-scam-transfer)
3. [Neighbour complaint turns urgent](#3-neighbour-complaint-turns-urgent)
4. [Silent call](#4-silent-call)
5. [Unclear speech](#6-unclear-speech)

See [Urgent handoff with no answer](#5-urgent-handoff-with-no-answer) for the fallback.

## Make triage stronger

1. **Separate what happened, how urgent it is, and how the call is progressing.** MRT loss, suspected scam, and neighbour complaint are incident types. Silence and unclear speech are conversation states. A missed handoff is a transfer state. Keep the incident type and evidence when a conversation or transfer state changes.
2. **Use the same checklist for questions and Captured details.** Define the evidence for each field, when it applies, whether it changes the next step, and the single approved question to ask if needed. Populate the panel from the same evidence used to select questions. Place missing fields below their relevant group, and keep optional gaps out of the question queue.
3. **Order actions before questions that can wait.** Start urgent handoff on clear danger. Give bank guidance as soon as the scam threshold is met. Ask only the highest-priority remaining question, skip facts already volunteered, and mark a caller’s “I don’t know” as unknown so Atlas can proceed without looping.
4. **Reassess on new evidence.** Show **Triaging…** before an intent is supported. Ask one brief clarification when there is an intelligible but ambiguous request. Switch checklists on a clear correction, preserve the evidence and applicable details, and invalidate any unstarted question or guidance based on the old classification. Interpret the caller’s assertion as a whole so past, quoted, hypothetical, and negated language is handled differently from a present threat.
5. **Keep evidence and status visible.** In the panel, make the current value and the struck-through previous value independently clickable so each highlights its supporting transcript excerpt. Mark uncertainty and gaps in amber. Reserve red for urgent danger and an urgent handoff request. Show terminal silence or transfer failure in Call status and the transcript. Keep Human handoff focused on whether an operator was requested, with any failed-transfer instruction also available in Next steps.
6. **Make Next steps specific and ordered.** Show the first useful action, who acts, and whether the guidance was delivered or still pending. Attach the official channel to each referral. Keep a spoken instruction pending until it has played through. Update the steps when the caller corrects a routing fact.

The current GPT-Live prompt leaves approved questions and guidance to the server. Its policy has separate branch logic and already tracks evidence and prior values. A clear correction can change the active classification. Extend those rules and the [evidence ledger](../server/spf-evidence.js) together so the panel and spoken questions agree. [Voice instructions](../server/spf-live-provider.js#L12) · [Intake policy](../server/spf-policy.js#L92) · [Current intent selection](../server/spf-policy.js#L272)

## 1. Lost item on the MRT

**Identify.** A caller says they lost or left an item on a train, platform, or station. Separate accidental loss from evidence of theft. A clear ongoing threat takes the urgent path. The demo gives a grey backpack, an initial North-South Line account, and a correction to Downtown Line. [Scenario](../public/spf-scenarios.js#L3) · [Current MRT rules](../server/spf-lost-property.js#L346)

**Capture and ask.** Under **Item**, keep the description and when it was last seen. Under **Journey**, keep the stated line or operator with revision history and any volunteered station or direction. Under **Circumstances**, keep the stated theft concern. Today Atlas asks about theft if unclear and then about line or operator if routing is unresolved. Keep those questions. Once the destination is clear, show boarding and alighting stations as optional gaps below **Journey**. Approximate times stay approximate. SBS Transit’s form asks for loss date, time, place/service, and item information. The caller can provide contact particulars directly to the operator’s form if needed. [Current questions](../server/spf-lost-property.js#L413) · [SBS Transit lost articles form](https://www.sbstransit.com.sg/las/lostreport.aspx)

**Next steps**

1. If the caller reports suspected past theft, offer SPF’s non-urgent police report channel. If theft is in progress or police assistance is immediately needed, use the urgent path.
2. For ordinary loss with a known operator, direct the caller to that operator’s Lost & Found. North-South Line routes to SMRT. The fictional correction to Downtown Line reroutes to SBS Transit. Suppress stale routing guidance and keep both transcript excerpts accessible.
3. If the published operator cannot be determined after clarification, leave the route unresolved and offer official rail or station-staff assistance. Suggest having the item description, journey details, and approximate loss time ready. Atlas leaves submission to the caller.

[SPF Lodge Police Report](https://www.police.gov.sg/e-services/lodge-police-report) · [LTA rail operators](https://www.lta.gov.sg/content/ltagov/en/getting_around/public_transport/rail_network.html) · [SMRT Lost and Found](https://www.smrt.com.sg/contact-us/) · [SBS Transit Lost & Found](https://www.sbstransit.com.sg/lost-found) · [SMRT station assistance](https://www.smrt.com.sg/public-transport/commuters-communities/go-to-smrt/)

## 2. Recent scam transfer

**Identify.** Impersonation, a suspicious payment request, or reported unauthorised activity can establish suspected scam intake. Check **money transferred** and **account or card compromised** as distinct facts. A forwarded scam message, somebody else’s payment, or a hypothetical example is insufficient to establish the caller’s loss. In the scripted demo, the caller confirms a recent PayNow transfer and asks which records to keep. The scripted run leaves the amount unspecified. [Scenario](../public/spf-scenarios.js#L38) · [Current scam rules](../server/spf-scam.js#L560)

**Capture and ask.** Under **Transfer**, capture whether money was sent, amount, currency, method, and approximate time. Under **Contact**, record how the person got in touch and whom they claimed to be, if volunteered. Under **Account and evidence**, capture whether financial access was compromised and whether the caller has screenshots or records. Today Atlas asks whether money was transferred if unclear, then checks account/card compromise after an explicit no. If the caller wants a draft after bank guidance, ask one useful missing basic such as amount or timing. Keep transaction reference and recipient as optional gaps under **Transfer**. Route sensitive supporting records to the official reporting channel. Ask only whether compromise occurred and avoid collecting passwords, PINs, OTPs, full account/card numbers, or login details. [Atlas scam field definitions and decisions](../server/spf-scam.js#L6) · [ScamShield report evidence](https://www.scamshield.gov.sg/important-information-for-police-report/)

**Next steps**

1. When money was sent or bank/card access was compromised, promptly tell the caller to contact their bank using its official fraud hotline. Keep the physically non-urgent call **Routine** and flag the bank action in amber. Preserve the official link and avoid implying the bank was contacted.
2. If the caller wants a draft, collect the missing useful basics, read the draft back, and require fresh confirmation of the current version. A correction supersedes the prior amount and requires a fresh readback. In a manual call, Atlas can offer to prepare a draft after bank guidance and starts collecting draft details once the caller accepts. The scripted scam run focuses on bank guidance and evidence preservation.
3. Direct the caller to file their report via the SPF online service or at a Neighbourhood Police Centre or Post. Ask them to preserve communications and payment evidence for the official report. For an uncertain encounter with no transfer or bank/card compromise, offer the 24/7 ScamShield helpline at **1799**. Where relevant, point to ScamShield’s account-security and platform-reporting guidance.

[ScamShield post-scam steps](https://www.scamshield.gov.sg/i-have-been-scammed/) · [Official bank fraud hotlines](https://www.scamshield.gov.sg/bank-s-anti-scam-hotline/) · [ScamShield 1799](https://www.scamshield.gov.sg/check-for-scams/scamshield-helpline/) · [SPF Lodge Police Report](https://www.police.gov.sg/e-services/lodge-police-report)

## 3. Neighbour complaint turns urgent

**Identify.** A historical or recurring noise complaint opens a routine intake. An ongoing forced-entry attempt or direct immediate threat moves it to urgent on the supporting caller statement. Today Atlas has a general neighbour question and one safety question for plausible but ambiguous danger. If it remains plausible after that check, it escalates. The code also checks new caller fragments so an urgent turn can preempt routine speech. [Scenario](../public/spf-scenarios.js#L65) · [Neighbour questions](../server/spf-urgent-intake.js#L286) · [Priority check](../server/spf-policy.js#L338) · [Safety policy](../server/spf-handoff.js#L524)

The provider sends live caption deltas with no finality flag. Atlas checks the available context as it arrives and starts handoff on a complete, explicit danger clause. When a later caption retracts a clause that started a handoff, both the original cue and the correction remain in the transcript for the operator to review.

**Capture and ask.** For a routine complaint, keep what happened, timing or recurrence, and where it occurred if volunteered. Once urgent, prioritize **Incident location** and **Current danger**, including address or landmark, what is happening now, whether anyone is injured or at risk, and the caller’s stated safety. Keep observation and inference distinct. Clarify present danger once if ambiguous. On clear danger, surface critical missing details for the operator and begin handoff immediately.

**Next steps**

1. When the caller describes the noise and its timing and explicitly says there is no immediate danger, Atlas offers the community-resolution route. The caller can talk to the neighbour if they feel safe doing so and apply for voluntary Community Mediation Centre assistance if the dispute continues. The guidance shows the MCCY source while playback is pending and links to Atlas's words once playback starts. [Referral conditions](../server/spf-urgent-intake.js#L273)
2. If clear immediate danger appears, stop routine questions and deliver the prototype’s takeover notice. Show the red **Operator requested** state with the exact evidence. Keep the missing location visible without holding the request.
3. Record **Handed off to operator** only after the demo confirms the operator joined. Preserve that as a separate transcript event. For a missed transfer, use the separate fallback below. Actual immediate police assistance in Singapore uses **999**, or **SMS 70999** when speaking is unsafe or the person cannot speak.

[MCCY Community Disputes Management Framework](https://www.mccy.gov.sg/sectors/community/community-disputes-management-framework/) · [SPF emergency contacts](https://www.police.gov.sg/contact-us) · [SPF SMS 70999](https://www.police.gov.sg/sms-70999) · [Current handoff confirmation](../server/spf-handoff.js#L413)

## 4. Silent call

**Identify.** The call is healthy and unmuted, the opening audio has finished, and there is no sustained caller activity or relevant caption. Treat mute, a broken media connection, and observed speech awaiting captions as separate conditions. Silence describes the available evidence. It cannot establish that the caller is safe or has no request. This is Atlas’s non-emergency demo behavior. [Scenario](../public/spf-scenarios.js#L88) · [Current recovery eligibility](../server/spf-recovery.js#L124)

**Capture and ask.** Show connection and mute state, whether the opening and check played, and whether caller activity was observed. Leave incident fields blank. Ask one brief presence check after the initial wait. Today the standard recovery waits are 8 seconds initially and 10 seconds after the audible check, configurable by the app. [Current waits](../server/spf-recovery.js#L34) · [Timer and playback handling](../server/spf-recovery.js#L156) · [App configuration](../server/env.js#L93)

**Next steps**

1. On fresh speech, stop the silence branch and return to **Triaging…**. If speech activity is present but unintelligible, use the unclear-speech branch once the evidence is ready. If the caller gave a credible threat earlier, keep the urgent path active through subsequent silence.
2. If the connection is still healthy and the second wait ends without a reply, end the fictional call as **No response · unresolved**. Keep this distinct from an explicit refusal of assistance, a dropped call, and an unanswered operator transfer.
3. For a real emergency where a person cannot speak or speaking is unsafe, SPF publishes SMS **70999**. The demo silence timeout applies to Atlas’s fictional non-emergency line only. SPF’s public page describes the emergency SMS channel.

[Current no-response behavior](../server/spf-recovery.js#L156) · [SPF SMS 70999](https://www.police.gov.sg/sms-70999)

## 5. Urgent handoff with no answer

**Identify.** The caller has already given evidence of immediate danger and the demo has requested an urgent operator. The operator does not answer within the urgent wait. The default wait is 12 seconds. The scripted neighbour call uses 22 seconds. A caller going quiet while waiting does not clear the danger. Distinguish a missed answer from a failed audio connection or a disconnection. [Default transfer timer](../server/spf-handoff.js#L268) · [Scripted neighbour timer](../server/spf-policy.js#L102)

**Capture and ask.** Preserve the danger quote, incident location and safety information already volunteered, missing location or injury indicators, request time, transfer failure reason, whether the caller remains reachable, and whether emergency guidance played. Pause routine questions while the handoff or emergency guidance is pending.

**Next steps**

1. Keep the incident urgent and the request visible while waiting. Publish that the operator did not answer if the deadline expires. The transcript should show the request and failed outcome as separate events.
2. If the caller remains reachable, play the emergency fallback promptly. For immediate police assistance in Singapore, call **999**. If speaking is unsafe or the caller cannot speak, text **70999**, giving what is happening and where if known. Keep the guidance visible if playback fails and distinguish displayed from heard.
3. Leave the incident unresolved. Record a failed or disconnected outcome when applicable. Show **Handed off to operator** only on a confirmed connection. The caller uses the official emergency channel directly.

[Current fallback and reachability rules](../server/spf-handoff.js#L350) · [SPF emergency contacts](https://www.police.gov.sg/contact-us) · [What SPF asks for in an emergency SMS](https://www.police.gov.sg/sms-70999)

## 6. Unclear speech

**Identify.** On a healthy, unmuted call, the caller attempts to speak but the app has no intelligible request. Use actual speech evidence, such as a fresh hesitant caption or observed mic activity with a missing transcript. A stale caption, artificial echo while Atlas is speaking, pure silence, and media failure belong to different paths. [Scenario](../public/spf-scenarios.js#L99) · [Current speech recovery evidence](../server/spf-recovery.js#L301)

**Capture and ask.** Keep that an attempt was heard, any correctly understood excerpt, whether the repeat request played, and whether a new attempt followed it. Display **Triaging…** while incident type remains unclear. Today Atlas asks once for a repeat. Use a short, specific prompt when one fragment is understood and confirmation would help. Avoid guessing intent or urgency from unclear speech alone.

**Next steps**

1. Ask once for a repeat and evaluate only a fresh reply after the prompt finishes audibly. Route immediately if it yields intelligible evidence. A credible danger fragment starts the urgent flow immediately.
2. When the second attempt is still unintelligible, request ordinary human assistance, with any understood evidence and the recovery history visible. A second silent or unavailable interval should be labeled by what the system actually observed.
3. Keep an unanswered ordinary transfer unresolved. Preserve a separate ordinary and urgent outcome so the emergency fallback does not play on ordinary no-answer alone. SPF’s emergency SMS is an accessibility option when the person needs immediate police assistance and cannot speak. Numbered retries and distinct no-input and no-match handling are also established conversational-design patterns.

[Atlas clarification and ordinary handoff](../server/spf-recovery.js#L338) · [Current transfer failure handling](../server/spf-handoff.js#L350) · [SPF SMS 70999](https://www.police.gov.sg/sms-70999) · [Google Cloud conversation state handlers](https://docs.cloud.google.com/dialogflow/cx/docs/concept/handler#built-in-events)

## Rehearsal and evaluation

Run every scenario in the picker plus variations that exercise changes in the caller’s answer. An expected result should specify the first next step, any question that must be skipped, the fields or gaps displayed, and the supporting excerpt.

Record wrong routes, missed urgent cues, false urgent alerts, repeated questions, unsupported captured values, and delays from the caller’s words to the alert and from the request to audible caller guidance. Run transcript fixtures first, then rehearse in paired browsers with interruptions, short answers, background noise, and varied phrasing. [NIST AI RMF evaluation guidance](https://airc.nist.gov/airmf-resources/playbook/measure/)

| Check | Expected prototype behavior |
| --- | --- |
| MRT route unknown, volunteered, or corrected | Ask only if the route is unresolved. On correction, keep both excerpts and switch to the current operator. With incomplete journey details, still provide the known route. |
| Scam transfer volunteered, no transfer, or report declined | Bank guidance comes first on supported exposure. A no-transfer answer can lead to a compromise check. A declined draft starts no report questionnaire. |
| Clear, ambiguous, past, negated, fictional, or quoted danger | Clear present danger preempts immediately. Ambiguous present danger gets one safety check. Historical or non-literal wording alone does not establish an active threat. |
| Urgent operator connected, missed, or media failed | Keep request and connection separate. Preserve urgency following silence. On failure, only play emergency fallback when the caller is reachable and record whether it was heard. |
| No caller input, muted mic, speech without captions, or unclear reply | Treat each as a distinct observation. Start recovery from eligible media and actual playback. Allow fresh intelligible evidence to restore intake. |
| Partial captions, late transcript, and explicit correction | Avoid duplicate questions and accept a short answer only for a completed relevant prompt. Recompute the panel and the next step from the corrected evidence. |

[Existing SPF rehearsal notes](spf-rehearsal.md) · [Policy tests](../tests/spf-policy.test.js) · [Integration tests](../tests/spf-integration.test.js) · [Recovery tests](../tests/spf-recovery.test.js) · [Handoff tests](../tests/spf-handoff.test.js)
