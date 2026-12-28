import ui from '@opencode/ui'
import {
  canRetry,
  decisionKey,
  matchesDecision,
  type Decision,
  type DecisionInteraction,
  type DecisionSelection,
} from './decision'

type Controls = {
  interaction: DecisionInteraction | undefined
  choose: (selection: DecisionSelection) => void
  confirm: (selection: DecisionSelection) => void
  cancel: (selection: DecisionSelection) => void
}

const deliveryBadge = {
  queued: { text: 'Queued · unconfirmed', variant: 'warning' },
  delivered: { text: 'Delivered', variant: 'subtle' },
  failed: { text: 'Delivery failed', variant: 'danger' },
  uncertain: { text: 'Delivery uncertain', variant: 'warning' },
} satisfies Record<NonNullable<Decision['delivery']>, UiBadgeProps>

export function decisionCard(decision: Decision, owner: string, lead: string, controls: Controls) {
  const { interaction, choose, confirm, cancel } = controls
  const selection = interaction && matchesDecision(interaction.selection, decision) ? interaction.selection : undefined
  const choice = selection?.action.action === 'answer' ? selection.action.choice : null
  const marking = selection?.action.action === 'mark'
  const sending = interaction?.phase === 'sending'
  const inbox = decision.stage === 'inbox'
  const review = decision.stage === 'review'
  const destination = review ? lead : owner
  const answer = decision.choice === null ? null : decision.choices[decision.choice]
  const secondaryAction = inbox ? 'mark' : canRetry(decision) ? 'retry' : undefined
  const secondaryLabel = inbox ? 'Mark as done' : 'Retry delivery'
  const confirmCopy = marking
    ? 'Already answered elsewhere? This clears only this request and sends nothing.'
    : choice === null
      ? `Retry delivery to ${destination}.`
      : `Record “${decision.choices[choice]}” and send it to ${destination}.`

  return ui.col({ key: decisionKey(decision), w: 'full', minW: 0, px: 8, py: 7, gap: 5 }, [
    ui.text(decision.question, { size: 13, weight: 'medium', color: 'text-strong', wrap: true, help: decision.id }),
    ui.row({ align: 'center', w: 'full', gap: 6 }, [
      ui.text(owner, { grow: 1, minW: 0, size: 12, color: 'text-weak', truncate: true, help: decision.ownerID }),
      !inbox && ui.badge(decision.delivery ? deliveryBadge[decision.delivery] : { text: 'Delivery unknown', variant: 'warning' }),
    ]),
    review && ui.text('Awaiting lead review', { size: 12, color: 'text-weak' }),
    answer !== null && ui.text(`${decision.actor === 'lead' ? 'Lead chose' : 'You chose'} “${answer}”`, {
      size: 12,
      wrap: true,
    }),
    decision.basis && ui.text(decision.basis, { size: 12, color: 'text-weak', wrap: true }),
    inbox && ui.col(
      { w: 'full', minW: 0, gap: 4 },
      decision.choices.map((text, index) => ui.radio({
        key: String(index),
        text,
        help: text,
        checked: choice === index,
        disabled: sending,
        onChange: () => choose({ decision, action: { action: 'answer', choice: index } }),
      })),
    ),
    secondaryAction && secondaryAction !== selection?.action.action && ui.row({ align: 'center' }, [
      ui.button({
        text: secondaryLabel,
        variant: 'outline',
        size: 'small',
        disabled: sending,
        onPress: () => choose({ decision, action: { action: secondaryAction } }),
      }),
    ]),
    selection && ui.col({ w: 'full', minW: 0, pad: 8, gap: 6, radius: 6, fill: 'bg-weak' }, [
      ui.text(confirmCopy, { size: 12, wrap: true, help: marking ? undefined : review ? decision.sessionID : decision.ownerID }),
      selection.action.action === 'retry' && decision.delivery !== 'failed' &&
        ui.text('Delivery has no receipt. Retrying may repeat the message.', {
          size: 12,
          color: 'status-warning',
          wrap: true,
        }),
      ui.row({ gap: 6 }, [
        ui.button({
          text: marking ? secondaryLabel : choice === null ? 'Confirm retry' : 'Confirm answer',
          size: 'small',
          variant: 'primary',
          loading: sending,
          onPress: () => confirm(selection),
        }),
        ui.button({ text: 'Cancel', size: 'small', variant: 'ghost', disabled: sending,
          onPress: () => cancel(selection) }),
      ]),
    ]),
  ])
}
