import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

export async function respondToPayment(request: NextRequest, paymentId: string, status: 'confirmed' | 'disputed') {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();

	const connection = await pool.getConnection();
	let transactionStarted = false;
	try {
		await connection.beginTransaction();
		transactionStarted = true;
		const [rows] = await connection.execute<RowDataPacket[]>(
			`SELECT p.group_id, p.status
			 FROM payments p
			 JOIN group_members gm ON gm.group_id = p.group_id AND gm.user_id = ?
			 WHERE p.id = ? AND p.to_id = ?
			 LIMIT 1 FOR UPDATE`,
			[user.id, paymentId, user.id],
		);
		if (rows.length === 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'PAYMENT_NOT_FOUND' }, { status: 404 });
		}
		if ((rows[0] as { status: string }).status !== 'pending') {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'PAYMENT_NOT_ACTIONABLE' }, { status: 409 });
		}

		await connection.execute(
			`UPDATE payments SET status = ?, responded_at = CURRENT_TIMESTAMP(3)
			 WHERE id = ? AND status = 'pending'`,
			[status, paymentId],
		);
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