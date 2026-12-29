import ui from '@opencode/ui'
import type { Handoff, Project } from './project'
import {
  countPending, currentHandoff, latestUpdated, rowAction, rowActivity, rowStatus,
  type Activity, type Group, type ReviewAction, type Row,
} from './row'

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

function report(row: Row, handoff: Handoff, current: boolean, action: ReviewAction | undefined, controls: RowControls) {
  const label = current ? reviewLabels[handoff.reviewState] : 'Earlier brief'
  return ui.col({ key: `handoff:${row.id}`, ml: 30, gap: 7, pr: 8, pb: 10 }, [
    ui.text(`${label} · Brief revision ${handoff.briefRevision}`, { size: 12, color: 'text-weak' }),
    !!handoff.summary && ui.text(handoff.summary, { size: 13, wrap: true, selectable: true }),
    handoff.blocker && ui.text(handoff.blocker === 'human' ? 'Human blocker' : 'External blocker', {
      size: 12, color: 'status-warning',
    }),
    !!handoff.nextAction && ui.text(`Next · ${handoff.nextAction}`, { size: 13, wrap: true }),
    ...handoff.evidence.map(({ criterion, source }) => {
      const link = source.startsWith('https://') || source.startsWith('http://')
      return ui.col({ gap: 2 }, [
        ui.text(criterion, { size: 12, color: 'text-weak', wrap: true }),
        link ? ui.box({ role: 'link', label: source, onPress: () => controls.openUrl(source) }, [
          ui.text(source, { size: 13, color: 'text-interactive', wrap: true }),
        ]) : ui.text(source, { size: 13, wrap: true, selectable: true }),
      ])
    }),
    ...handoff.gaps.map((gap) => ui.text(`Gap · ${gap}`, { size: 13, color: 'status-warning', wrap: true })),
    ui.row({ gap: 6, wrap: true }, [
      action && ui.button({
        text: action === 'close' ? 'Mark done' : 'Reopen', variant: 'neutral', size: 'small',
        disabled: controls.saving, onPress: () => controls.review(row.id, handoff, action),
      }),
      !!row.directory && ui.button({
        text: 'Open session', variant: 'ghost', size: 'small', onPress: () => controls.open(row.id),
      }),
    ]),
  ])
}

type RowControls = {
  seen: Record<string, number>
  expanded: Map<string, number>
  toggleReport: (ownerID: string, handoff: Handoff, unread: boolean) => void
  review: (ownerID: string, handoff: Handoff, action: ReviewAction) => void
  openUrl: (url: string) => void
  saving: boolean
  section: Group
  now: number
  active: Activity
  expandedWorkers: Set<string>
  toggle: (id: string) => void
  open: (id: string) => void
  width: number
  project: Project | null
  handoffs: Record<string, Handoff>
}

export function rows(roots: Row[], controls: RowControls): UiNode[] {
  const { section, now, active, expandedWorkers, toggle, open, width, project, handoffs } = controls
  const out: UiNode[] = []
  function visit(row: Row, depth: number) {
    const count = row.children?.length
    const folded = !expandedWorkers.has(row.id)
    const counts = countPending(row)
    const status = rowStatus(row, active, folded)
    const activity = status.text === 'Waiting' ? rowActivity(row, active, folded) : 'Idle'
    const workersUnknown = row.children === null || !!row.childrenIncomplete
    const requestsUnknown = workersUnknown || row.forms === null || row.permissions === null || (folded && !counts.complete)
    const handoff = depth === 0 ? handoffs[row.id] : undefined
    const current = currentHandoff(handoff, project)
    const target = rowAction(row, section, handoff, controls.seen[row.id] ?? 0)
    const unread = 'unread' in target && target.unread
    const details = !unread && !!handoff && controls.expanded.get(row.id) === handoff.updatedAt
    const toggleReport = () => {
      if (handoff) controls.toggleReport(row.id, handoff, unread)
    }
    const navigate = 'sessionID' in target
    const press = navigate ? () => open(target.sessionID) : toggleReport
    const disclosure = `${details ? 'Hide' : 'Show'} handoff for ${row.title}`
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
        grow: 1, minW: 0, gap: 3, role: 'button', label: navigate ? `Open ${row.title}` : disclosure,
        onPress: row.directory ? press : undefined,
      }, [
        ui.row({ w: 'full', align: 'center', gap: 6 }, [
          ui.text(row.title, {
            grow: 1, minW: 0, size: 14, weight: depth ? 'regular' : 'medium', color: 'text-strong',
            truncate: true, help: `${row.title}\n${row.directory}\n${row.id}`,
          }),
          unread && ui.box({ w: 8, h: 8, radius: 4, fill: 'accent', role: 'img', label: 'Unread review', help: 'Unread review' }),
          attention ? ui.box({ w: 7, h: 7, radius: 4, fill: 'status-warning' })
            : !!updated && ui.text(age(now, updated), { size: 12, color: 'text-weak' }),
        ]),
        (!details || !!pending) && ui.text(summary, { size: 13, color: 'text-weak', truncate: true, help: summary }),
        !!warning && ui.text(warning, { size: 12, color: 'status-warning', wrap: true }),
      ]),
      handoff && ui.iconButton({
        icon: 'file-document', variant: 'ghost', size: 'small', w: 20, h: 20,
        label: disclosure, expanded: details, onPress: toggleReport,
      }),
      !!count && ui.iconButton({
        icon: folded ? 'chevron-right' : 'chevron-down', variant: 'ghost', size: 'small', w: 20, h: 20,
        label: `${folded ? 'Show' : 'Hide'} workers for ${row.title}`, expanded: !folded,
        onPress: () => toggle(row.id),
      }),
    ]))
    if (handoff && details) out.push(report(row, handoff, !!current, 'action' in target ? target.action : undefined, controls))
    if (!folded) for (const child of row.children ?? []) visit(child, depth + 1)
  }
  for (const row of roots) visit(row, 0)
  return out
}
