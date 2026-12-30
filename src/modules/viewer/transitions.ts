type ProposalLike = Readonly<{
  id: string;
  status: string;
  updatedAt: string;
}>;

type ProposalThreadLike = Readonly<{
  status: string;
  updatedAt: string;
  proposals?: readonly ProposalLike[];
}>;

type StatusThreadLike = Readonly<{
  status: string;
  updatedAt: string;
}>;

export const transitionProposalLocally = <T extends ProposalThreadLike>(
  thread: T,
  proposalId: string,
  decision: "approve" | "reject",
  now: string,
): T | null => {
  const proposals = thread.proposals || [];
  let proposal: ProposalLike | null = null;
  for (let index = proposals.length - 1; index >= 0; index -= 1) {
    const candidate = proposals[index];
    if (candidate && candidate.id === proposalId) {
      proposal = candidate;
      break;
    }
  }
  if (proposal?.status !== "pending") return null;
  const nextStatus = decision === "approve" ? "approved" : "rejected";
  const nextProposals = proposals.map((candidate) =>
    candidate.id === proposalId
      ? Object.assign({}, candidate, { status: nextStatus, updatedAt: now })
      : candidate,
  );
  let nextThreadStatus = thread.status;
  if (decision === "reject") {
    const remaining = nextProposals.filter(
      (candidate) =>
        candidate.id !== proposalId &&
        (candidate.status === "pending" || candidate.status === "approved"),
    );
    nextThreadStatus = remaining.length > 0 ? "waiting_approval" : "open";
  }
  return {
    ...thread,
    status: nextThreadStatus,
    proposals: nextProposals,
    updatedAt: now,
  } as T;
};

export const transitionThreadStatusLocally = <T extends StatusThreadLike>(
  thread: T,
  action: "resolve" | "reopen",
  now: string,
): T | null => {
  if (action === "reopen" && thread.status === "waiting_approval") return null;
  const targetStatus = action === "resolve" ? "resolved" : "open";
  if (thread.status === targetStatus) return null;
  return { ...thread, status: targetStatus, updatedAt: now } as T;
};

/** Embeds the exact transition functions used by the domain into standalone HTML. */
export const browserTransitionScript = (): string =>
  `var transitionProposalOffline = ${transitionProposalLocally.toString()};\nvar transitionThreadStatusOffline = ${transitionThreadStatusLocally.toString()};`;
