import type { SubmissionStatus } from "@/lib/submission-state";

const LABELS: Record<SubmissionStatus, { text: string; color: string }> = {
  pending: { text: "Pending review", color: "#b80" },
  approved: { text: "Approved", color: "#2a8" },
  rejected: { text: "Rejected", color: "#d33" },
  withdrawn: { text: "Withdrawn", color: "#888" },
  unpublished: { text: "Unpublished", color: "#d33" },
};

export default function StatusBadge({ status }: { status: SubmissionStatus }) {
  const { text, color } = LABELS[status];
  return (
    <span
      data-testid="status-badge"
      data-status={status}
      style={{ border: `1px solid ${color}`, color, borderRadius: 4, padding: "1px 6px", fontSize: 13 }}
    >
      {text}
    </span>
  );
}
