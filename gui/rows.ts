import ui from '@opencode/ui'
import { countPending, rowStatus, type Row } from './row'

function pending(count: number | null, label: string) {
  if (count === 0) return null
  const text = count === null ? `${label}s ?` : `${count} ${label}${count === 1 ? '' : 's'}`
  return ui.badge({
    text,
    variant: count === null ? 'subtle' : 'warning',
    help: count === null ? 'Count unavailable' : 'Open this session to review',
  })
}

export function rows(
  roots: Row[],
  active: Record<string, unknown> | null,
  collapsed: Set<string>,
  toggle: (id: string) => void,
  open: (id: string) => void,
  width: number,
): UiNode[] {
  const out: UiNode[] = []
  function visit(row: Row, depth: number) {
    const count = row.children?.length
    const folded = collapsed.has(row.id)
    const counts = countPending(row)
    const project = row.directory.split(/[\\/]/).filter(Boolean).pop() ?? 'Unknown project'
    const detail = [project]
    if (depth && row.agent) detail.push(row.agent)
    if (count === undefined) detail.push('Workers unknown')
    else if (count) detail.push(`${count} ${count === 1 ? 'worker' : 'workers'}`)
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
                ui.badge(rowStatus(row, active, folded)),
              ]),
              ui.row({ w: 'full', align: 'center', gap: 5 }, [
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
                folded &&
                  counts.children > 0 &&
                  ui.badge({
                    text: `${counts.children} in workers`,
                    variant: 'warning',
                    help: 'Expand to review worker requests',
                  }),
              ]),
            ],
          ),
        ],
      ),
    )
    if (!folded) for (const child of row.children ?? []) visit(child, depth + 1)
  }
  for (const row of roots) visit(row, 0)
  return out
}
