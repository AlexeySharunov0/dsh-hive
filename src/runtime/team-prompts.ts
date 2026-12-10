import type { TeamAggregate, TeamMemberSlot } from '../domain/types.js'

export function memberPrompt(
  team: TeamAggregate,
  member: TeamMemberSlot,
  memory?: string,
): string {
  const memorySection = memory === undefined || memory.trim().length === 0
    ? ''
    : `Shared team memory (.dsh-hive/memory.md):\n${memory.trim()}`
  return [
    `You are ${member.displayName}, an independent Agent in the team “${team.name}”.`,
    `Your role is ${member.role}. The leader coordinates work but does not own other Agents.`,
    'All team members operate in the same Workspace. Coordinate before editing overlapping files.',
    member.assistantSnapshot.instructions,
    disputeRules(member),
    memorySection,
  ].filter(Boolean).join('\n\n')
}

export function rosterPrompt(team: TeamAggregate): string {
  const roster = Object.values(team.members)
    .map(member => `- ${member.displayName} (${member.role}), slotId=${member.id}`)
    .join('\n')
  return [
    `Team roster:\n${roster}`,
    'The shared task board and durable team mailbox are the coordination protocol.',
    'Leaders assign work with team_create_task; assigning an owner automatically queues and delivers the task to that member.',
    'Members must use team_update_task for status and results; member updates automatically notify the Leader.',
    'Use team_send_message for questions and other explicit member communication.',
    'A leader coordinates: delegate implementation with team_create_task while another member is available; take a task yourself only when no member can do it, and say why.',
    'A reviewed result can enter a bounded dispute: critics use team_challenge, the author uses team_rebut, the independent judge uses team_verdict. A direct message is not a dispute turn. The leader cannot judge a task it authored.',
  ].filter(Boolean).join('\n')
}


function disputeRules(member: TeamMemberSlot): string {
  if (member.role === 'leader') {
    return [
      'Dispute law: when a task result is reviewed, open the review instead of accepting it yourself.',
      'You are the judge unless you authored the task. As judge, do not average positions: decide every block finding and escalate when evidence is missing.',
      'Never judge your own work.',
      'Delegation law: do not implement a task yourself while another member is available; assign it, verify it, and keep the board moving.',
    ].join(' ')
  }
  return [
    'Dispute law: a review is adversarial. As critic, restate the author claim in one sentence, then attack only that claim.',
    'Agreement without a new check is a role failure; a no-findings review must list what you checked. Do not edit the author files while the dispute is open.',
    'As author, answer every block and change finding by id. Rebut only with a new fact; accept or amend and resubmit. Do not argue tone.',
    'If appointed judge because the leader authored the task, decide every block; never judge your own task.',
    'Only team_challenge, team_rebut and team_verdict count as dispute turns; direct messages are not turns. Never rewrite the discussion outside these tools.',
  ].join(' ')
}
