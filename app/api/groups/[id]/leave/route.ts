import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteParams) {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();
	const { id: groupId } = await context.params;
	const connection = await pool.getConnection();
	let transactionStarted = false;
	try {
		await connection.beginTransaction();
		transactionStarted = true;
		const [membership] = await connection.execute<RowDataPacket[]>(
			`SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1 FOR UPDATE`,
			[groupId, user.id],
		);
		if (membership.length === 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });
		}

		const [balanceRows] = await connection.execute<RowDataPacket[]>(
			`SELECT
				 (SELECT COALESCE(SUM(amount_cents), 0) FROM expenses
				  WHERE group_id = ? AND payer_id = ? AND status = 'approved')
				 - (SELECT COALESCE(SUM(es.share_cents), 0) FROM expense_shares es
				    JOIN expenses e ON e.id = es.expense_id
				    WHERE e.group_id = ? AND e.status = 'approved' AND es.user_id = ?)
				 + (SELECT COALESCE(SUM(amount_cents), 0) FROM payments
				    WHERE group_id = ? AND from_id = ? AND status = 'confirmed')
				 - (SELECT COALESCE(SUM(amount_cents), 0) FROM payments
				    WHERE group_id = ? AND to_id = ? AND status = 'confirmed') AS balance`,
			[groupId, user.id, groupId, user.id, groupId, user.id, groupId, user.id],
		);
		const balance = Number((balanceRows[0] as { balance: number }).balance);
		if (balance !== 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'OUTSTANDING_BALANCE', balance }, { status: 409 });
		}

		const [pendingRows] = await connection.execute<RowDataPacket[]>(
			`SELECT
				 (SELECT COUNT(*) FROM expenses e
				  WHERE e.group_id = ? AND e.status = 'pending'
				    AND (e.payer_id = ? OR EXISTS (
				      SELECT 1 FROM expense_shares es WHERE es.expense_id = e.id AND es.user_id = ? AND es.response IS NULL
				    )))
				 + (SELECT COUNT(*) FROM payments
				    WHERE group_id = ? AND status = 'pending' AND (from_id = ? OR to_id = ?)) AS pending_count`,
			[groupId, user.id, user.id, groupId, user.id, user.id],
		);
		const pendingCount = Number((pendingRows[0] as { pending_count: number }).pending_count);
		if (pendingCount > 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'PENDING_ITEMS', pendingCount }, { status: 409 });
		}

		await connection.execute('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', [groupId, user.id]);
		await connection.commit();
		transactionStarted = false;
		return NextResponse.json({ success: true });
	} catch {
		if (transactionStarted) await connection.rollback();
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}