export type SettlementMember = {
	id: string;
	displayName: string;
	paymentMeans: string[];
};

export type SettlementTransfer = {
	from: { id: string; displayName: string };
	to: { id: string; displayName: string };
	amountCents: number;
	exactAmountCents: number;
	mean: string;
};

export function calculateSettlementPlan(
	members: SettlementMember[],
	balances: Map<string, number>,
	roundCash: boolean,
): SettlementTransfer[] {
	const participants = members
		.map((member) => ({ member, balance: balances.get(member.id) ?? 0 }))
		.filter((participant) => participant.balance !== 0);
	const count = participants.length;
	if (count < 2) return [];

	const subsetCount = 1 << count;
	const subsetSums = new Array<number>(subsetCount).fill(0);
	const bestGroupCounts = new Array<number>(subsetCount).fill(0);
	const chosenGroups = new Array<number>(subsetCount).fill(0);

	for (let mask = 1; mask < subsetCount; mask += 1) {
		const bit = mask & -mask;
		const index = Math.log2(bit);
		subsetSums[mask] = subsetSums[mask ^ bit] + participants[index].balance;
		if (subsetSums[mask] === 0) bestGroupCounts[mask] = 1;

		const firstBit = mask & -mask;
		for (let subset = (mask - 1) & mask; subset > 0; subset = (subset - 1) & mask) {
			if ((subset & firstBit) === 0 || subsetSums[subset] !== 0) continue;
			const remainder = mask ^ subset;
			if (subset === mask || subsetSums[remainder] !== 0 || bestGroupCounts[remainder] === 0) continue;
			const candidate = bestGroupCounts[remainder] + 1;
			if (candidate > bestGroupCounts[mask]) {
				bestGroupCounts[mask] = candidate;
				chosenGroups[mask] = subset;
			}
		}
	}

	const balancedGroups: number[][] = [];
	let remainingMask = subsetCount - 1;
	while (remainingMask > 0) {
		const groupMask = chosenGroups[remainingMask] || remainingMask;
		const group: number[] = [];
		for (let index = 0; index < count; index += 1) {
			if (groupMask & (1 << index)) group.push(index);
		}
		balancedGroups.push(group);
		remainingMask ^= groupMask;
	}

	const transfers: SettlementTransfer[] = [];
	for (const group of balancedGroups) {
		const debtors = group
			.map((index) => participants[index])
			.filter((participant) => participant.balance < 0)
			.map((participant) => ({ ...participant, remaining: -participant.balance }));
		const creditors = group
			.map((index) => participants[index])
			.filter((participant) => participant.balance > 0)
			.map((participant) => ({ ...participant, remaining: participant.balance }));

		while (debtors.some((debtor) => debtor.remaining > 0) && creditors.some((creditor) => creditor.remaining > 0)) {
			const activeDebtors = debtors.filter((debtor) => debtor.remaining > 0);
			const activeCreditors = creditors.filter((creditor) => creditor.remaining > 0);
			let pair: { debtor: typeof debtors[number]; creditor: typeof creditors[number]; sharedMean: string | null } | undefined;

			for (const debtor of activeDebtors) {
				const creditor = activeCreditors.find((candidate) =>
					debtor.member.paymentMeans.some((mean) => candidate.member.paymentMeans.includes(mean)),
				);
				if (creditor) {
					pair = {
						debtor,
						creditor,
						sharedMean: debtor.member.paymentMeans.find((mean) => creditor.member.paymentMeans.includes(mean)) ?? null,
					};
					break;
				}
			}

			if (!pair) pair = { debtor: activeDebtors[0], creditor: activeCreditors[0], sharedMean: null };
			const rawAmount = Math.min(pair.debtor.remaining, pair.creditor.remaining);
			const mean = pair.sharedMean
				?? (pair.debtor.member.paymentMeans.includes('Espèces') && pair.creditor.member.paymentMeans.includes('Espèces')
					? 'Espèces'
					: 'aucun moyen commun');
		const amountCents = roundCash && mean === 'Espèces'
			? Math.max(500, Math.round(rawAmount / 500) * 500)
			: rawAmount;

			transfers.push({
				from: { id: pair.debtor.member.id, displayName: pair.debtor.member.displayName },
				to: { id: pair.creditor.member.id, displayName: pair.creditor.member.displayName },
				amountCents,
				exactAmountCents: rawAmount,
				mean,
			});
			pair.debtor.remaining -= rawAmount;
			pair.creditor.remaining -= rawAmount;
		}
	}

	return transfers;
}
