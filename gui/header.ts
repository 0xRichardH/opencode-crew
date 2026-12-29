import ui from '@opencode/ui'
import type { Pin, Project } from './project'
import type { PendingCounts } from './row'

export type ProjectChange = Partial<Pick<Project, 'goal' | 'instructions' | 'pins' | 'archived'>>
type Brief = Pick<Project, 'goal' | 'instructions' | 'pins'>
type ProjectVersion = Pick<Project, 'revision' | 'updatedAt'>
type PinDraft = { key: string; label: Editor; source: Editor }

export type BriefDraft = ProjectVersion & {
  goal: Editor
  instructions: Editor
  pins: PinDraft[]
  addPin: () => void
}

export function projectVersion(project: Project | null): ProjectVersion {
  return { revision: project?.revision ?? 0, updatedAt: project?.updatedAt ?? 0 }
}

export function createBriefDraft(project: Project | null, editor: (text: string) => Editor): BriefDraft {
  let nextKey = 0
  const pinDraft = ({ label, source }: Pin): PinDraft => ({
    key: String(nextKey++), label: editor(label), source: editor(source),
  })
  const pins = (project?.pins ?? []).map(pinDraft)
  return {
    ...projectVersion(project),
    goal: editor(project?.goal ?? ''),
    instructions: editor(project?.instructions ?? ''),
    pins,
    addPin: () => pins.push(pinDraft({ label: '', source: '' })),
  }
}

export function readBrief(draft: BriefDraft): Brief | null {
  const pins = draft.pins.map(({ label, source }) => ({ label: label.Text().trim(), source: source.Text().trim() }))
    .filter(({ label, source }) => label || source)
  if (pins.some(({ label, source }) => !label || !source)) return null
  return { goal: draft.goal.Text(), instructions: draft.instructions.Text(), pins }
}

export function crewHeader(
  title: string,
  count: number | undefined,
  pending: Pick<PendingCounts, 'total' | 'complete'> | undefined,
  refreshing: boolean,
  refresh: () => void,
) {
  return ui.col({ px: 14, py: 12, gap: 6 }, [
    ui.row({ gap: 8, align: 'center' }, [
      ui.col({ grow: 1, minW: 0, gap: 3 }, [
        ui.text(title, { truncate: true, weight: 'semibold', size: 15, color: 'text-strong' }),
        ui.text(count === undefined ? 'Assignments' : `${count} assignment${count === 1 ? '' : 's'}`, {
          size: 12, color: 'text-weak',
        }),
      ]),
      ui.iconButton({
        icon: 'refresh',
        label: refreshing ? 'Refreshing Crew' : 'Refresh Crew',
        variant: 'ghost',
        disabled: refreshing,
        onPress: refresh,
      }),
    ]),
    pending && (pending.total > 0 || !pending.complete) && ui.row({ gap: 6 }, [
      pending.total > 0 && ui.badge({
        text: `${pending.total} pending`, variant: 'warning', help: 'Native forms and permissions across all workers',
      }),
      !pending.complete && ui.badge({ text: 'requests unknown', variant: 'subtle' }),
    ]),
  ])
}

type BriefControls = {
  draft: BriefDraft | undefined
  saving: boolean
  error: string | undefined
  edit: () => void
  cancel: () => void
  save: () => void
  redraw: () => void
  archive: () => void
}

export function projectBrief(project: Project | null, controls: BriefControls) {
  const { draft, saving, error, edit, cancel, save, redraw, archive } = controls
  const version = projectVersion(project)
  const stale = draft && (draft.revision !== version.revision || draft.updatedAt !== version.updatedAt)
  return ui.col({ w: 'full', px: 8, py: 6, gap: 6 }, [
    ui.row({ gap: 8, align: 'center' }, [
      ui.text(`Brief revision ${version.revision}`, { grow: 1, size: 12, color: 'text-weak' }),
      !draft && ui.button({ text: 'Edit brief', variant: 'ghost', size: 'small', disabled: saving, onPress: edit }),
      project && ui.button({
        text: project.archived ? 'Unarchive' : 'Archive', variant: 'ghost', size: 'small',
        disabled: saving || !!draft, onPress: archive,
      }),
    ]),
    error && ui.text(error, { color: 'status-danger', size: 12, wrap: true }),
    draft ? ui.col({ gap: 5 }, [
      ui.text('Goal', { size: 12, color: 'text-weak' }),
      ui.field({ label: 'Goal', editor: draft.goal, multiline: true, readOnly: saving }),
      ui.text('Instructions', { size: 12, color: 'text-weak' }),
      ui.field({ label: 'Instructions', editor: draft.instructions, multiline: true, readOnly: saving }),
      ui.text('Pins', { size: 12, color: 'text-weak' }),
      ...draft.pins.map((pin, index) => ui.col({ key: pin.key, gap: 4 }, [
        ui.row({ gap: 5, align: 'center' }, [
          ui.field({ editor: pin.label, label: `Pin ${index + 1} label`, placeholder: 'Pin label', grow: 1, readOnly: saving }),
          ui.button({
            text: 'Remove', label: `Remove pin ${index + 1}`, variant: 'ghost', size: 'small', disabled: saving,
            onPress: () => {
              draft.pins.splice(index, 1)
              redraw()
            },
          }),
        ]),
        ui.field({ editor: pin.source, label: `Pin ${index + 1} source`, placeholder: 'Path or URL', readOnly: saving }),
      ])),
      stale && ui.text('The saved brief changed. Close the editor and open the latest brief.', {
        size: 12, color: 'status-warning', wrap: true,
      }),
      ui.row({ gap: 4 }, [
        ui.button({ text: 'Save brief', variant: 'primary', size: 'small', loading: saving, disabled: !!stale, onPress: save }),
        ui.button({ text: 'Cancel', variant: 'ghost', size: 'small', disabled: saving, onPress: cancel }),
        ui.button({
          text: 'Add pin', variant: 'ghost', size: 'small', disabled: saving,
          onPress: () => {
            draft.addPin()
            redraw()
          },
        }),
      ]),
    ]) : project && ui.col({ gap: 5 }, [
      project.goal && briefText('Goal', project.goal),
      project.instructions && briefText('Instructions', project.instructions),
      project.pins.length > 0 && ui.col({ gap: 3 }, [
        ui.text('Pins', { size: 12, color: 'text-weak' }),
        ...project.pins.map(({ label, source }) => ui.text(`${label} · ${source}`, { size: 12, wrap: true })),
      ]),
    ]),
  ])
}

function briefText(label: string, value: string) {
  return ui.col({ gap: 2 }, [
    ui.text(label, { size: 12, color: 'text-weak' }),
    ui.text(value, { size: 12, wrap: true }),
  ])
}
