import ui from '@opencode/ui'
import type { Handoff, Project } from './project'
import { countPending, currentHandoff, rowActivity, rowStatus, type Activity, type Row } from './row'

function pending(count: number | null, label: string) {
  if (!count) return null
  return ui.badge({
    text: `${count} ${label}${count === 1 ? '' : 's'}`,
    variant: 'warning',
    help: 'Open this session to review',
  })
}

const reviewLabels: Record<Handoff['reviewState'], string> = {
  pending: 'Pending',
  working: 'Working',
  review: 'For review',
  verified: 'Verified',
  closed: 'Closed',
  cancelled: 'Cancelled',
}

function report(id: string, handoff: Handoff, current: boolean, expanded: boolean, toggle: () => void) {
  const revision = `Brief ${handoff.briefRevision}`
  const label = current ? reviewLabels[handoff.reviewState] : 'Earlier brief'
  return ui.collapsible({
    key: id,
    ml: 30,
    title: 'Handoff',
    badge: label,
    open: expanded,
    size: 'small',
    ghost: true,
    onToggle: toggle,
  }, [
    ui.col({ gap: 4, pr: 8, pb: 6 }, [
      ui.text(revision, { size: 12, color: 'text-weak' }),
      handoff.summary && ui.text(handoff.summary, { size: 12, wrap: true }),
      handoff.blocker && ui.text(handoff.blocker === 'human' ? 'Human blocker' : 'External blocker', {
        size: 12, color: 'status-warning',
      }),
      handoff.nextAction && ui.text(`Next · ${handoff.nextAction}`, { size: 12, wrap: true }),
      ...handoff.evidence.map(({ criterion, source }) => ui.text(`${criterion} · ${source}`, { size: 12, wrap: true })),
      ...handoff.gaps.map((gap) => ui.text(`Gap · ${gap}`, { size: 12, wrap: true })),
    ]),
  ])
}

type RowControls = {
  active: Activity
  collapsed: Set<string>
  toggle: (id: string) => void
  open: (id: string) => void
  width: number
  project: Project | null
  handoffs: Record<string, Handoff>
}

export function rows(roots: Row[], { active, collapsed, toggle, open, width, project, handoffs }: RowControls): UiNode[] {
  const out: UiNode[] = []
  function visit(row: Row, depth: number) {
    const count = row.children?.length
    const folded = collapsed.has(row.id)
    const counts = countPending(row)
    const status = rowStatus(row, active, folded)
    const activity = status.text === 'Waiting' ? rowActivity(row, active, folded) : 'Idle'
    const workersUnknown = row.children === null || !!row.childrenIncomplete
    const requestsUnknown = workersUnknown || row.forms === null || row.permissions === null || (folded && !counts.complete)
    const folder = row.directory.split(/[\\/]/).filter(Boolean).pop() ?? 'Unknown project'
    const detail = [folder]
    if (depth && row.agent) detail.push(row.agent)
    if (count) detail.push(`${count} ${count === 1 ? 'worker' : 'workers'}`)
    out.push(
      ui.row(
        {
          key: row.id,
          w: 'full',
          pl: 5 + Math.min(depth * 18, Math.max(0, width - 290)),
          pr: 8,
          py: 6,
          gap: 5,
          align: 'start',
          radius: 6,
          hover: 'surface-hover',
        },
        [
          count
            ? ui.iconButton({
                icon: folded ? 'chevron-right' : 'chevron-down',
                variant: 'ghost',
                size: 'small',
                w: 20,
                h: 20,
                label: `${folded ? 'Show' : 'Hide'} workers for ${row.title}`,
                expanded: !folded,
                onPress: () => toggle(row.id),
              })
            : ui.box({ w: 20, h: 20, center: true }, [
                ui.icon(depth ? 'branch' : 'folder', { size: 13, color: 'icon-weak' }),
              ]),
          ui.col(
            {
              grow: 1,
              minW: 0,
              gap: 4,
              role: 'button',
              label: `Open ${row.title}`,
              onPress: row.directory ? () => open(row.id) : undefined,
            },
            [
              ui.row({ w: 'full', align: 'center', gap: 6 }, [
                ui.text(row.title, {
                  grow: 1,
                  minW: 0,
                  size: 13,
                  weight: depth ? 'regular' : 'medium',
                  color: 'text-strong',
                  truncate: true,
                  help: `${row.title}\n${row.id}`,
                }),
                activity !== 'Idle' && ui.badge({
                  text: activity,
                  variant: activity === 'Running' ? 'accent' : 'subtle',
                  help: activity === 'Unknown' ? 'Activity unavailable' : undefined,
                }),
                ui.badge(status),
              ]),
              ui.row({ w: 'full', align: 'center', gap: 5, wrap: true }, [
                ui.text(detail.join(' · '), {
                  grow: 1,
                  minW: 0,
                  size: 12,
                  color: 'text-weak',
                  truncate: true,
                  help: row.directory,
                }),
                pending(row.forms, 'form'),
                pending(row.permissions, 'permission'),
                requestsUnknown && ui.badge({ text: 'requests unknown', variant: 'subtle' }),
                folded &&
                  counts.children > 0 &&
                  ui.badge({
                    text: `${counts.children} in workers`,
                    variant: 'warning',
                    help: 'Expand to review worker requests',
                  }),
              ]),
              workersUnknown && ui.text('Workers unknown', { size: 12, color: 'text-weak' }),
            ],
          ),
        ],
      ),
    )
    const handoff = depth === 0 ? handoffs[row.id] : undefined
    if (handoff) {
      const id = `handoff:${row.id}`
      out.push(report(id, handoff, !!currentHandoff(handoff, project), collapsed.has(id), () => toggle(id)))
    }
    if (!folded) for (const child of row.children ?? []) visit(child, depth + 1)
  }
  for (const row of roots) visit(row, 0)
  return out
}
