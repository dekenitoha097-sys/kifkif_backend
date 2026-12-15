import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

export async function respondToExpense(
	request: NextRequest,
	expenseId: string,
	response: 'accepted' | 'rejected',
	reason?: string,
) {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();

	const connection = await pool.getConnection();
	let transactionStarted = false;
	try {
		await connection.beginTransaction();
		transactionStarted = true;
		const [rows] = await connection.execute<RowDataPacket[]>(
			`SELECT e.group_id, e.payer_id, e.status, es.response
			 FROM expenses e
			 JOIN expense_shares es ON es.expense_id = e.id AND es.user_id = ?
			 JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = ?
			 WHERE e.id = ?
			 LIMIT 1 FOR UPDATE`,
			[user.id, user.id, expenseId],
		);
		if (rows.length === 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'EXPENSE_NOT_FOUND' }, { status: 404 });
		}
		const expense = rows[0] as { group_id: string; payer_id: string; status: string; response: string | null };
		if (expense.status !== 'pending' || expense.payer_id === user.id || expense.response !== null) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'EXPENSE_NOT_ACTIONABLE' }, { status: 409 });
		}

		await connection.execute(
			`UPDATE expense_shares SET response = ?, responded_at = CURRENT_TIMESTAMP(3)
			 WHERE expense_id = ? AND user_id = ? AND response IS NULL`,
			[response, expenseId, user.id],
		);

		let status = 'pending';
		if (response === 'rejected') {
			status = 'rejected';
			await connection.execute(
				`UPDATE expenses SET status = 'rejected', reject_reason = ?, rejected_by = ?
				 WHERE id = ? AND status = 'pending'`,
				[reason ?? '', user.id, expenseId],
			);
		} else {
			const [counts] = await connection.execute<RowDataPacket[]>(
				`SELECT COUNT(*) AS required_count,
				        SUM(response = 'accepted') AS accepted_count
				 FROM expense_shares
				 WHERE expense_id = ? AND user_id <> ?`,
				[expenseId, expense.payer_id],
			);
			const requiredCount = Number((counts[0] as { required_count: number }).required_count);
			const acceptedCount = Number((counts[0] as { accepted_count: number | null }).accepted_count ?? 0);
			if (requiredCount === acceptedCount) {
				status = 'approved';
				await connection.execute(
					`UPDATE expenses SET status = 'approved' WHERE id = ? AND status = 'pending'`,
					[expenseId],
				);
			}
		}

		await connection.commit();
		transactionStarted = false;
		return NextResponse.json({ success: true, status });
	} catch {
		if (transactionStarted) await connection.rollback();
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}