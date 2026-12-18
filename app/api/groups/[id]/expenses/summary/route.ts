import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';
type Params = { params: Promise<{ id: string }> };
export async function GET(request: NextRequest, context: Params) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id } = await context.params;
		const [rows] = await pool.execute<RowDataPacket[]>(
			`SELECT e.status, COUNT(*) AS count, COALESCE(SUM(e.amount_cents), 0) AS total
			 FROM expenses e JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = ?
			 WHERE e.group_id = ? GROUP BY e.status`, [user.id, id],
		);
		if (!rows.length) {
			const [member] = await pool.execute<RowDataPacket[]>('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1', [id, user.id]);
			if (!member.length) return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });
		}
		const summary = { totalApprovedCents: 0, counts: { all: 0, wait: 0, ok: 0, ko: 0 } };
		for (const row of rows) {
			const count = Number(row.count);
			summary.counts.all += count;
			if (row.status === 'pending') summary.counts.wait = count;
			if (row.status === 'approved') { summary.counts.ok = count; summary.totalApprovedCents = Number(row.total); }
			if (row.status === 'rejected') summary.counts.ko = count;
		}
		return NextResponse.json(summary);
	} catch { return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 }); }
}
