export type Pin = { label: string; source: string }

export type Project = {
  title: string
  goal: string
  instructions: string
  pins: Pin[]
  revision: number
  archived: boolean
  updatedAt: number
}

export type Handoff = {
  summary: string
  evidence: { criterion: string; source: string }[]
  gaps: string[]
  blocker: 'human' | 'external' | null
  nextAction: string
  briefRevision: number
  steeringID: string
  reviewState: 'pending' | 'working' | 'review' | 'verified' | 'closed' | 'cancelled'
  updatedAt: number
}
