import ui from '@opencode/ui'
import type { Pin, Project } from './project'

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

export type CrewTab = 'threads' | 'context'

export function crewHeader(
  tab: CrewTab,
  select: (tab: CrewTab) => void,
  waiting: number | undefined,
  refreshing: boolean,
  refresh: () => void,
) {
  return ui.row({ px: 12, py: 8, gap: 8, align: 'center' }, [
    ui.tabs({
      grow: 1,
      items: [
        { id: 'threads', label: 'Threads', badge: waiting ? String(waiting) : undefined },
        { id: 'context', label: 'Context' },
      ],
      value: tab,
      variant: 'underline',
      onChange: ({ value }) => {
        if (value === 'threads' || value === 'context') select(value)
      },
    }),
    ui.iconButton({
      icon: 'refresh', label: refreshing ? 'Refreshing Crew' : 'Refresh Crew',
      variant: 'ghost', size: 'small', disabled: refreshing, onPress: refresh,
    }),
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

export function projectBrief(title: string, project: Project | null, controls: BriefControls) {
  const { draft, saving, error, edit, cancel, save, redraw, archive } = controls
  const version = projectVersion(project)
  const stale = draft && (draft.revision !== version.revision || draft.updatedAt !== version.updatedAt)
  return ui.col({ w: 'full', px: 8, py: 8, gap: 14 }, [
    ui.row({ gap: 8, align: 'center' }, [
      ui.text(project?.title || title, { grow: 1, minW: 0, wrap: true, size: 16, weight: 'semibold', color: 'text-strong' }),
      !draft && ui.button({ text: 'Edit brief', variant: 'ghost', size: 'small', disabled: saving, onPress: edit }),
    ]),
    error && ui.text(error, { color: 'status-danger', size: 12, wrap: true }),
    draft ? ui.col({ gap: 8 }, [
      ui.text('Goal', { size: 12, color: 'text-weak' }),
      ui.field({ w: 'full', label: 'Goal', editor: draft.goal, multiline: true, readOnly: saving }),
      ui.text('Instructions', { size: 12, color: 'text-weak' }),
      ui.field({ w: 'full', label: 'Instructions', editor: draft.instructions, multiline: true, readOnly: saving }),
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
        ui.field({ w: 'full', editor: pin.source, label: `Pin ${index + 1} source`, placeholder: 'Path or URL', readOnly: saving }),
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
    ]) : project && (project.goal || project.instructions || project.pins.length) ? ui.col({ gap: 16 }, [
      project.goal && briefText('Goal', project.goal),
      project.instructions && briefText('Instructions', project.instructions),
      project.pins.length > 0 && ui.col({ gap: 3 }, [
        ui.text('Pinned references', { size: 12, color: 'text-weak' }),
        ...project.pins.map(({ label, source }) => ui.row({ align: 'start', gap: 6, py: 3 }, [
          ui.icon('file-document', { size: 15, color: 'icon-weak' }),
          ui.col({ grow: 1, minW: 0, gap: 2 }, [
            ui.text(label, { size: 13, weight: 'medium', wrap: true }),
            ui.text(source, { size: 12, color: 'text-weak', wrap: true }),
          ]),
        ])),
      ]),
    ]) : ui.text('Edit the brief to add a goal, instructions or pinned references.', { wrap: true, color: 'text-weak', size: 13 }),
    project && !draft && ui.row({ gap: 8, align: 'center' }, [
      ui.text(`Brief revision ${version.revision}`, { grow: 1, size: 12, color: 'text-weak' }),
      ui.button({
        text: project.archived ? 'Unarchive' : 'Archive', variant: 'ghost', size: 'small',
        disabled: saving, onPress: archive,
      }),
    ]),
  ])
}

function briefText(label: string, value: string) {
  return ui.col({ gap: 2 }, [
    ui.text(label, { size: 12, color: 'text-weak' }),
    ui.text(value, { size: 14, wrap: true }),
  ])
}
