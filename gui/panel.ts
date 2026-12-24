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
  if (!session || session.agent !== 'crew-lead' || dismissed(session.id) || state !== 'closed') return
  open(session.id)
}
