export const LEAD_AGENT = 'crew-lead'
export const LEAD_AGENTS = new Set(['crew-lead', 'op-x'])

type CrewPanelSession = {
  id: string
  agent?: string
}

export function openCrewPanel(
  session: CrewPanelSession | null | undefined,
  dismissed: (sessionId: string) => boolean,
  state: PanelState,
  open: (sessionId: string) => void,
) {
  if (!session || session.agent !== LEAD_AGENT || dismissed(session.id) || state !== 'closed') return
  open(session.id)
}
