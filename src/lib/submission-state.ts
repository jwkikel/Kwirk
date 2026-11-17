// Submission status state machine (docs/02-data-model.md). Enforce transitions here and only here.

export type SubmissionStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "withdrawn"
  | "unpublished";

const transitions: Record<SubmissionStatus, readonly SubmissionStatus[]> = {
  pending: ["approved", "rejected", "withdrawn"],
  approved: ["unpublished"],
  rejected: [],
  withdrawn: [],
  unpublished: [],
};

export function canTransition(from: SubmissionStatus, to: SubmissionStatus): boolean {
  return transitions[from].includes(to);
}

export class InvalidTransitionError extends Error {
  readonly code = "invalid_transition";
  constructor(from: SubmissionStatus, to: SubmissionStatus) {
    super(`Cannot move submission from ${from} to ${to}`);
  }
}

export function assertTransition(from: SubmissionStatus, to: SubmissionStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}

/** Moderators may not decide their own submissions. */
export function canDecide(authorId: string, moderatorId: string): boolean {
  return authorId !== moderatorId;
}

/** Only approved submissions are publicly visible. Use this in every public read path. */
export function isPublic(status: SubmissionStatus): boolean {
  return status === "approved";
}
