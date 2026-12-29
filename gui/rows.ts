import ui from '@opencode/ui'
import type { Handoff, Project } from './project'
import { countPending, currentHandoff, latestUpdated, rowActivity, rowStatus, type Activity, type Group, type Row } from './row'

function age(now: number, updated: number) {
  const minutes = Math.floor((now - updated) / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`
  return `${Math.floor(minutes / 1440)}d`
}

function requests(count: number | null, label: string) {
  return count ? `${count} ${label}${count === 1 ? '' : 's'}` : undefined
}

const reviewLabels: Record<Handoff['reviewState'], string> = {
  pending: 'Pending',
  working: 'Working',
  review: 'For review',
  verified: 'Verified',
  closed: 'Closed',
  cancelled: 'Cancelled',
}

function report(id: string, handoff: Handoff, current: boolean) {
  const revision = `Brief ${handoff.briefRevision}`
  const label = current ? reviewLabels[handoff.reviewState] : 'Earlier brief'
  return ui.col({ key: id, ml: 30, gap: 4, pr: 8, pb: 6 }, [
    ui.text(`${label} · ${revision}`, { size: 12, color: 'text-weak' }),
    handoff.summary && ui.text(handoff.summary, { size: 12, wrap: true }),
    handoff.blocker && ui.text(handoff.blocker === 'human' ? 'Human blocker' : 'External blocker', {
      size: 12, color: 'status-warning',
    }),
    handoff.nextAction && ui.text(`Next · ${handoff.nextAction}`, { size: 12, wrap: true }),
    ...handoff.evidence.map(({ criterion, source }) => ui.text(`${criterion} · ${source}`, { size: 12, wrap: true })),
    ...handoff.gaps.map((gap) => ui.text(`Gap · ${gap}`, { size: 12, wrap: true })),
  ])
}

type RowControls = {
  section: Group
  now: number
  active: Activity
  collapsed: Set<string>
  toggle: (id: string) => void
  open: (id: string) => void
  width: number
  project: Project | null
  handoffs: Record<string, Handoff>
}

export function rows(roots: Row[], { section, now, active, collapsed, toggle, open, width, project, handoffs }: RowControls): UiNode[] {
  const out: UiNode[] = []
  function visit(row: Row, depth: number) {
    const count = row.children?.length
    const folded = collapsed.has(row.id)
    const counts = countPending(row)
    const status = rowStatus(row, active, folded)
    const activity = status.text === 'Waiting' ? rowActivity(row, active, folded) : 'Idle'
    const workersUnknown = row.children === null || !!row.childrenIncomplete
    const requestsUnknown = workersUnknown || row.forms === null || row.permissions === null || (folded && !counts.complete)
    const handoff = depth === 0 ? handoffs[row.id] : undefined
    const current = currentHandoff(handoff, project)
    const detailId = `handoff:${row.id}`
    const details = collapsed.has(detailId)
    const folder = row.directory.split(/[\\/]/).filter(Boolean).pop()
    const pending = [
      requests(row.forms, 'form'), requests(row.permissions, 'permission'),
      requests(counts.children, 'worker request'),
      activity === 'Running' && activity,
    ].filter(Boolean).join(' · ')
    const warning = [
      !row.directory && 'Session unavailable', workersUnknown && 'Workers unknown',
      requestsUnknown && 'Requests unknown',
    ].filter(Boolean).join(' · ')
    const summary = pending || current?.summary || current?.nextAction || [
      status.text, folder, count && requests(count, 'worker'),
    ].filter(Boolean).join(' · ')
    const updated = Math.max(current?.updatedAt ?? 0, folded ? latestUpdated(row) : row.updated)
    const attention = status.text === 'Waiting' || (!depth && section === 'Needs you')
    const working = status.text === 'Running' || (!depth && section === 'Working')
    const review = !depth && section === 'Ready for review'
    const icon = attention ? 'clock' : working ? 'status-active' : review ? 'checklist'
      : status.icon ?? (depth ? 'branch' : 'folder')
    const color = attention ? 'status-warning' : working ? 'text-interactive' : review ? 'status-success'
      : status.variant === 'danger' ? 'status-danger' : 'icon-weak'
    out.push(ui.row({
      key: row.id, w: 'full', pl: 8 + Math.min(depth * 18, Math.max(0, width - 290)),
      pr: 6, py: 8, gap: 6, align: 'start', radius: 5, hover: 'surface-hover',
    }, [
      ui.box({ w: 16, h: 20, center: true }, [
        ui.icon(icon, { size: 14, color }),
      ]),
      ui.col({
        grow: 1, minW: 0, gap: 3, role: 'button', label: `Open ${row.title}`,
        onPress: row.directory ? () => open(row.id) : undefined,
      }, [
        ui.row({ w: 'full', align: 'center', gap: 6 }, [
          ui.text(row.title, {
            grow: 1, minW: 0, size: 14, weight: depth ? 'regular' : 'medium', color: 'text-strong',
            truncate: true, help: `${row.title}\n${row.directory}\n${row.id}`,
          }),
          attention ? ui.box({ w: 7, h: 7, radius: 4, fill: 'status-warning' })
            : !!updated && ui.text(age(now, updated), { size: 12, color: 'text-weak' }),
        ]),
        ui.text(summary, { size: 13, color: 'text-weak', truncate: true, help: summary }),
        !!warning && ui.text(warning, { size: 12, color: 'status-warning', wrap: true }),
      ]),
      handoff && ui.iconButton({
        icon: 'file-document', variant: 'ghost', size: 'small', w: 20, h: 20,
        label: `${details ? 'Hide' : 'Show'} handoff for ${row.title}`, expanded: details,
        onPress: () => toggle(detailId),
      }),
      !!count && ui.iconButton({
        icon: folded ? 'chevron-right' : 'chevron-down', variant: 'ghost', size: 'small', w: 20, h: 20,
        label: `${folded ? 'Show' : 'Hide'} workers for ${row.title}`, expanded: !folded,
        onPress: () => toggle(row.id),
      }),
    ]))
    if (handoff && details) out.push(report(detailId, handoff, !!current))
    if (!folded) for (const child of row.children ?? []) visit(child, depth + 1)
  }
  for (const row of roots) visit(row, 0)
  return out
}
