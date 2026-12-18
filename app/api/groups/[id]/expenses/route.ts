import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type Params = { params: Promise<{ id: string }> };
type ExpenseRow = RowDataPacket & {
	id: string; title: string; category: string; amount_cents: number; status: 'pending' | 'approved' | 'rejected';
	reject_reason: string | null; created_at: Date; receipt_path: string | null; receipt_purged_at: Date | null;
	payer_id: string; payer_name: string; share_user_id: string; share_name: string; weight: number;
	share_cents: number; response: 'accepted' | 'rejected' | null;
};

export async function GET(request: NextRequest, context: Params) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id: groupId } = await context.params;
		const status = request.nextUrl.searchParams.get('status') ?? 'all';
		if (!['all', 'wait', 'ok', 'ko'].includes(status)) return NextResponse.json({ error: 'INVALID_STATUS' }, { status: 400 });
		const [membership] = await pool.execute<RowDataPacket[]>(
			' SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1', [groupId, user.id],
		);
		if (!membership.length) return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });
		const statusFilter = status === 'all' ? '' : ` AND e.status = '${({ wait: 'pending', ok: 'approved', ko: 'rejected' } as const)[status as 'wait' | 'ok' | 'ko']}'`;
		const [rows] = await pool.execute<ExpenseRow[]>(
			`SELECT e.id, e.title, e.category, e.amount_cents, e.status, e.reject_reason, e.created_at,
			        e.receipt_path, e.receipt_purged_at, e.payer_id, payer.display_name AS payer_name,
			        es.user_id AS share_user_id, participant.display_name AS share_name, es.weight,
			        es.share_cents, es.response
			 FROM expenses e JOIN users payer ON payer.id = e.payer_id
			 JOIN expense_shares es ON es.expense_id = e.id JOIN users participant ON participant.id = es.user_id
			 WHERE e.group_id = ?${statusFilter} ORDER BY e.created_at DESC, e.id, es.user_id`, [groupId],
		);
		const expenses = new Map<string, Record<string, unknown> & { shares: unknown[] }>();
		for (const row of rows) {
			let expense = expenses.get(row.id);
			if (!expense) {
				expense = {
					id: row.id, title: row.title, category: row.category, amountCents: Number(row.amount_cents),
					status: row.status, rejectReason: row.reject_reason, createdAt: row.created_at,
					payer: { id: row.payer_id, name: row.payer_name },
					receiptUrl: row.receipt_path && !row.receipt_purged_at
						? `/api/groups/${encodeURIComponent(groupId)}/receipts/${encodeURIComponent(row.receipt_path.split('/').pop() ?? '')}` : null,
					shares: [],
				};
				expenses.set(row.id, expense);
			}
			expense.shares.push({ id: row.share_user_id, name: row.share_name, weight: Number(row.weight), amountCents: Number(row.share_cents), response: row.response });
		}
		return NextResponse.json({ expenses: [...expenses.values()] });
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}
