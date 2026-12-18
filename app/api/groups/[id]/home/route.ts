import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import { calculateSettlementPlan, type SettlementMember } from '@/lib/home-domain';
import pool from '@/lib/db';

type RouteParams = { params: Promise<{ id: string }> };

type GroupRow = RowDataPacket & {
	id: string;
	name: string;
	invite_code: string;
	round_cash: number;
};

type MemberRow = RowDataPacket & {
	id: string;
	display_name: string;
	phone: string;
	payment_means: unknown;
	joined_at: Date;
};

type ExpenseRow = RowDataPacket & {
	id: string;
	payer_id: string;
	payer_name: string;
	title: string;
	category: string;
	amount_cents: number;
	receipt_path: string | null;
	receipt_purged_at: Date | null;
	status: 'pending' | 'approved' | 'rejected';
	reject_reason: string | null;
	created_at: Date;
	share_user_id: string | null;
	share_cents: number | null;
	response: 'accepted' | 'rejected' | null;
	share_user_name: string | null;
};

type PaymentRow = RowDataPacket & {
	id: string;
	from_id: string;
	from_name: string;
	to_id: string;
	to_name: string;
	amount_cents: number;
	means: string;
	status: 'pending' | 'confirmed' | 'disputed';
	created_at: Date;
};

function parsePaymentMeans(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
	if (typeof value !== 'string') return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

function incrementBalance(balances: Map<string, number>, userId: string, delta: number) {
	balances.set(userId, (balances.get(userId) ?? 0) + delta);
}

function memberColor(index: number) {
	return ['green', 'yellow', 'red'][index % 3];
}

export async function GET(request: NextRequest, context: RouteParams) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id: groupId } = await context.params;

		const [groups] = await pool.execute<GroupRow[]>(
			`SELECT g.id, g.name, g.invite_code, g.round_cash
			 FROM \`groups\` g
			 JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = ?
			 WHERE g.id = ?
			 LIMIT 1`,
			[user.id, groupId],
		);
		if (groups.length === 0) {
			return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });
		}
		const group = groups[0];

		const [[memberRows], [expenseRows], [paymentRows]] = await Promise.all([
			pool.execute<MemberRow[]>(
				`SELECT u.id, u.display_name, u.phone, u.payment_means, gm.joined_at
				 FROM group_members gm
				 JOIN users u ON u.id = gm.user_id
				 WHERE gm.group_id = ? AND u.deleted_at IS NULL
				 ORDER BY gm.joined_at ASC, u.id ASC`,
				[groupId],
			),
			pool.execute<ExpenseRow[]>(
				`SELECT e.id, e.payer_id, payer.display_name AS payer_name, e.title, e.category,
				        e.amount_cents, e.receipt_path, e.receipt_purged_at, e.status,
				        e.reject_reason, e.created_at, es.user_id AS share_user_id,
				        es.share_cents, es.response, participant.display_name AS share_user_name
				 FROM expenses e
				 JOIN users payer ON payer.id = e.payer_id
				 LEFT JOIN expense_shares es ON es.expense_id = e.id
				 LEFT JOIN users participant ON participant.id = es.user_id
				 WHERE e.group_id = ?
			 ORDER BY e.created_at DESC`,
				[groupId],
			),
			pool.execute<PaymentRow[]>(
				`SELECT p.id, p.from_id, sender.display_name AS from_name,
				        p.to_id, recipient.display_name AS to_name, p.amount_cents,
				        p.means, p.status, p.created_at
			 FROM payments p
			 JOIN users sender ON sender.id = p.from_id
			 JOIN users recipient ON recipient.id = p.to_id
			 WHERE p.group_id = ?
			 ORDER BY p.created_at DESC`,
				[groupId],
			),
		]);

		const members = memberRows.map((member, index) => ({
			id: member.id,
			displayName: member.display_name,
			phone: member.phone,
			paymentMeans: parsePaymentMeans(member.payment_means),
			avatarColor: memberColor(index),
		}));
		const settlementMembers: SettlementMember[] = members.map((member) => ({
			id: member.id,
			displayName: member.displayName,
			paymentMeans: member.paymentMeans,
		}));
		const balances = new Map(members.map((member) => [member.id, 0]));
		const pendingBalances = new Map(members.map((member) => [member.id, 0]));
		const expensesById = new Map<string, {
			id: string;
			payerId: string;
			payerName: string;
			title: string;
			category: string;
			amountCents: number;
			receiptUrl: string | null;
			receiptPurged: boolean;
			status: ExpenseRow['status'];
			rejectReason: string | null;
			createdAt: Date;
			shares: { userId: string; userName: string; shareCents: number; response: ExpenseRow['response'] }[];
		}>();

		for (const expense of expenseRows) {
			let item = expensesById.get(expense.id);
			if (!item) {
				item = {
					id: expense.id,
					payerId: expense.payer_id,
					payerName: expense.payer_name,
					title: expense.title,
					category: expense.category,
					amountCents: Number(expense.amount_cents),
					receiptUrl: expense.receipt_path,
					receiptPurged: expense.receipt_purged_at !== null,
					status: expense.status,
					rejectReason: expense.reject_reason,
					createdAt: expense.created_at,
					shares: [],
				};
				expensesById.set(expense.id, item);
			}
			if (expense.share_user_id) {
				item.shares.push({
					userId: expense.share_user_id,
					userName: expense.share_user_name ?? '',
					shareCents: Number(expense.share_cents ?? 0),
					response: expense.response,
				});
			}
		}

		const toValidate: Record<string, unknown>[] = [];
		for (const expense of expensesById.values()) {
			if (expense.status === 'approved') {
				incrementBalance(balances, expense.payerId, expense.amountCents);
				for (const share of expense.shares) incrementBalance(balances, share.userId, -share.shareCents);
			}
			if (expense.status === 'pending') {
				incrementBalance(pendingBalances, expense.payerId, expense.amountCents);
				for (const share of expense.shares) incrementBalance(pendingBalances, share.userId, -share.shareCents);
				const myShare = expense.shares.find((share) => share.userId === user.id);
				if (myShare && expense.payerId !== user.id && myShare.response === null) {
					toValidate.push({
						type: 'expense',
						id: expense.id,
						title: expense.title,
						category: expense.category,
						payer: { id: expense.payerId, displayName: expense.payerName },
						amount: expense.amountCents,
						share: myShare.shareCents,
						receiptUrl: expense.receiptPurged || !expense.receiptUrl
							? null
							: `/api/groups/${encodeURIComponent(groupId)}/receipts/${encodeURIComponent(expense.receiptUrl.split('/').pop() ?? '')}`,
					});
				}
			}
		}

		for (const payment of paymentRows) {
			if (payment.status === 'confirmed') {
				incrementBalance(balances, payment.from_id, Number(payment.amount_cents));
				incrementBalance(balances, payment.to_id, -Number(payment.amount_cents));
			}
			if (payment.status === 'pending') {
				incrementBalance(pendingBalances, payment.from_id, Number(payment.amount_cents));
				incrementBalance(pendingBalances, payment.to_id, -Number(payment.amount_cents));
				if (payment.to_id === user.id) {
					toValidate.push({
						type: 'payment',
						id: payment.id,
						from: { id: payment.from_id, displayName: payment.from_name },
						amount: Number(payment.amount_cents),
						mean: payment.means,
						createdAt: payment.created_at,
					});
				}
			}
		}

		const allTransfers = calculateSettlementPlan(
			settlementMembers,
			balances,
			Boolean(group.round_cash),
		);
		const plan = allTransfers
			.filter((transfer) => transfer.from.id === user.id || transfer.to.id === user.id)
			.map(({ amountCents, ...transfer }) => ({
				...transfer,
				amount: amountCents,
				pay: transfer.from.id === user.id,
				paymentPending: paymentRows.some((payment) =>
					payment.status === 'pending'
					&& payment.from_id === transfer.from.id
					&& payment.to_id === transfer.to.id,
				),
			}));

		const recentExpenses = Array.from(expensesById.values()).map((expense) => ({
			type: 'expense',
			id: expense.id,
			title: expense.title,
			actor: expense.payerName,
			actorId: expense.payerId,
			amount: expense.amountCents,
			status: expense.status,
			createdAt: expense.createdAt,
		}));
		const recentPayments = paymentRows.map((payment) => ({
			type: 'payment',
			id: payment.id,
			title: `${payment.from_name} a remboursé ${payment.to_name}`,
			actor: payment.from_name,
			actorId: payment.from_id,
			amount: Number(payment.amount_cents),
			status: payment.status,
			mean: payment.means,
			createdAt: payment.created_at,
		}));
		const activity = [...recentExpenses, ...recentPayments]
			.sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
			.slice(0, 6);

		return NextResponse.json({
			group: { id: group.id, name: group.name },
			balance: balances.get(user.id) ?? 0,
			pendingDelta: pendingBalances.get(user.id) ?? 0,
			plan,
			toValidate,
			activity,
			members,
			inviteCode: group.invite_code,
			memberCount: members.length,
		});
	} catch (error) {
		console.error('Home data request failed', error);
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}
