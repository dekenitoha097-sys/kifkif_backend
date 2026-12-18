import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import { calculateSettlementPlan, type SettlementMember } from '@/lib/home-domain';
import pool from '@/lib/db';

type Params = { params: Promise<{ id: string }> };
type MemberRow = RowDataPacket & { id: string; display_name: string; payment_means: unknown; round_cash: number };
type ExpenseRow = RowDataPacket & { id: string; payer_id: string; user_id: string; amount_cents: number; share_cents: number };
type PaymentRow = RowDataPacket & { from_id: string; to_id: string; amount_cents: number; status: 'pending' | 'confirmed' };

function parseMeans(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
	if (typeof value !== 'string') return [];
	try { const result: unknown = JSON.parse(value); return Array.isArray(result) ? result.filter((item): item is string => typeof item === 'string') : []; }
	catch { return []; }
}

export async function GET(request: NextRequest, context: Params) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id: groupId } = await context.params;
		const [members] = await pool.execute<MemberRow[]>(
			`SELECT u.id, u.display_name, u.payment_means, g.round_cash
			 FROM group_members gm JOIN users u ON u.id = gm.user_id
				 JOIN \`groups\` g ON g.id = gm.group_id
			 WHERE gm.group_id = ? AND u.deleted_at IS NULL ORDER BY gm.joined_at, u.id`, [groupId],
		);
		if (!members.some((member) => member.id === user.id)) return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });
		const [expenseRows, paymentRows] = await Promise.all([
			pool.execute<ExpenseRow[]>(
				`SELECT e.id, e.payer_id, es.user_id, e.amount_cents, es.share_cents
				 FROM expenses e JOIN expense_shares es ON es.expense_id = e.id
				 WHERE e.group_id = ? AND e.status = 'approved' ORDER BY e.id, es.user_id`, [groupId],
			),
			pool.execute<PaymentRow[]>(
				`SELECT from_id, to_id, amount_cents, status FROM payments WHERE group_id = ? AND status IN ('confirmed', 'pending')`, [groupId],
			),
		]);
		const balances = new Map(members.map((member) => [member.id, 0]));
		let naiveCount = 0;
		const approvedExpenseIds = new Set<string>();
		for (const row of expenseRows[0]) {
			if (!approvedExpenseIds.has(row.id)) {
				approvedExpenseIds.add(row.id);
				balances.set(row.payer_id, (balances.get(row.payer_id) ?? 0) + Number(row.amount_cents));
			}
			balances.set(row.user_id, (balances.get(row.user_id) ?? 0) - Number(row.share_cents));
			if (row.user_id !== row.payer_id && Number(row.share_cents) > 0) naiveCount += 1;
		}
		const pendingPairs = new Set<string>();
		for (const payment of paymentRows[0]) {
			if (payment.status === 'pending') {
				pendingPairs.add(`${payment.from_id}:${payment.to_id}`);
				continue;
			}
			balances.set(payment.from_id, (balances.get(payment.from_id) ?? 0) + Number(payment.amount_cents));
			balances.set(payment.to_id, (balances.get(payment.to_id) ?? 0) - Number(payment.amount_cents));
		}
		const settlementMembers: SettlementMember[] = members.map((member) => ({ id: member.id, displayName: member.display_name, paymentMeans: parseMeans(member.payment_means) }));
		const roundCash = Boolean(members[0].round_cash);
		const plan = calculateSettlementPlan(settlementMembers, balances, roundCash);
		return NextResponse.json({
			balances: members.map((member, index) => ({ id: member.id, name: member.display_name, color: ['green', 'yellow', 'red'][index % 3], amount: balances.get(member.id) ?? 0 })),
			plan: plan.map((transfer) => ({
				from: transfer.from, to: transfer.to, amount: transfer.exactAmountCents, pay: transfer.amountCents,
				mean: transfer.mean, roundingDelta: transfer.amountCents - transfer.exactAmountCents,
				isPending: pendingPairs.has(`${transfer.from.id}:${transfer.to.id}`),
			})),
			planCount: plan.length, naiveCount, roundCash,
			memberCount: members.length, approvedExpenseCount: approvedExpenseIds.size,
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}
