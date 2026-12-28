export type Decision = {
  sessionID: string
  ownerID: string
  id: string
  revision: number
  question: string
  choices: string[]
  stage: 'review' | 'inbox' | 'answered' | 'handled'
  choice: number | null
  basis: string
  origin?: 'lead'
  chatMessageID?: string
  actor: 'lead' | 'user' | null
  delivery: 'queued' | 'delivered' | 'failed' | 'uncertain' | null
}

export type DecisionAction = { action: 'answer'; choice: number } | { action: 'retry' } | { action: 'mark' }

export type DecisionSelection = { decision: Decision; action: DecisionAction }

export type DecisionInteraction = {
  phase: 'confirm' | 'sending'
  selection: DecisionSelection
}

export function decisionKey(decision: Decision) {
  return JSON.stringify([decision.sessionID, decision.ownerID, decision.id, decision.revision])
}

export function canRetry(decision: Decision) {
  return (decision.stage === 'review' || decision.stage === 'answered') &&
    decision.delivery !== null && decision.delivery !== 'delivered'
}

export function matchesDecision(selection: DecisionSelection, decision: Decision) {
  return (
    decisionKey(selection.decision) === decisionKey(decision) &&
    (selection.action.action === 'retry'
      ? canRetry(decision) && selection.decision.delivery === decision.delivery
      : decision.stage === 'inbox')
  )
}
