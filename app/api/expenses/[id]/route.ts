import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type Params = { params: Promise<{ id: string }> };
const categories = new Set(['elec', 'gaz', 'menage', 'internet', 'courses', 'loyer', 'autre']);

export async function DELETE(request: NextRequest, context: Params) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id } = await context.params;
		const [result] = await pool.execute(
			`DELETE e FROM expenses e JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = ?
			 WHERE e.id = ? AND e.payer_id = ? AND e.status <> 'approved'`, [user.id, id, user.id],
		);
		if ((result as { affectedRows: number }).affectedRows === 0) return NextResponse.json({ error: 'EXPENSE_NOT_DELETABLE' }, { status: 409 });
		return NextResponse.json({ success: true });
	} catch { return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 }); }
}

export async function PUT(request: NextRequest, context: Params) {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();
	let body: unknown;
	try { body = await request.json(); } catch { return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 }); }
	if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'INVALID_EXPENSE' }, { status: 400 });
	const value = body as Record<string, unknown>;
	const title = typeof value.title === 'string' ? value.title.trim() : '';
	const category = value.category;
	const amountCents = value.amountCents;
	const weights = value.weights;
	if (!title || title.length > 80 || typeof category !== 'string' || !categories.has(category) || !Number.isInteger(amountCents) || Number(amountCents) < 1 || Number(amountCents) > 10000000 || !weights || typeof weights !== 'object' || Array.isArray(weights)) return NextResponse.json({ error: 'INVALID_EXPENSE' }, { status: 400 });
	const entries = Object.entries(weights as Record<string, unknown>).filter(([, weight]) => Number(weight) > 0);
	if (entries.length < 1 || entries.length > 8 || entries.some(([, weight]) => !Number.isInteger(weight) || Number(weight) < 0 || Number(weight) > 20)) return NextResponse.json({ error: 'INVALID_EXPENSE' }, { status: 400 });
	const { id } = await context.params;
	const connection = await pool.getConnection();
	try {
		await connection.beginTransaction();
		const [rows] = await connection.execute<RowDataPacket[]>(
			`SELECT e.group_id, e.payer_id, e.status FROM expenses e JOIN group_members gm ON gm.group_id = e.group_id AND gm.user_id = ? WHERE e.id = ? FOR UPDATE`, [user.id, id],
		);
		if (!rows.length) { await connection.rollback(); return NextResponse.json({ error: 'EXPENSE_NOT_FOUND' }, { status: 404 }); }
		const expense = rows[0] as { group_id: string; payer_id: string; status: string };
		if (expense.payer_id !== user.id || expense.status !== 'rejected') { await connection.rollback(); return NextResponse.json({ error: 'EXPENSE_NOT_EDITABLE' }, { status: 409 }); }
		const [members] = await connection.execute<RowDataPacket[]>('SELECT user_id FROM group_members WHERE group_id = ?', [expense.group_id]);
		const memberIds = new Set(members.map((row) => String(row.user_id)));
		if (entries.some(([memberId]) => !memberIds.has(memberId))) { await connection.rollback(); return NextResponse.json({ error: 'SHARE_USER_NOT_IN_GROUP' }, { status: 400 }); }
		const totalWeight = entries.reduce((sum, [, weight]) => sum + Number(weight), 0);
		const split = entries.map(([userId, weight], index) => {
			const weighted = Number(amountCents) * Number(weight);
			return { userId, weight: Number(weight), index, amount: Math.floor(weighted / totalWeight), remainder: weighted % totalWeight };
		});
		let centsLeft = Number(amountCents) - split.reduce((sum, share) => sum + share.amount, 0);
		for (const share of [...split].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) { if (centsLeft-- > 0) share.amount += 1; }
		const nextStatus = split.some((share) => share.userId !== user.id) ? 'pending' : 'approved';
		await connection.execute(`UPDATE expenses SET title = ?, category = ?, amount_cents = ?, status = ?, reject_reason = NULL, rejected_by = NULL WHERE id = ?`, [title, category, amountCents, nextStatus, id]);
		await connection.execute('DELETE FROM expense_shares WHERE expense_id = ?', [id]);
		for (const share of split) await connection.execute(
			`INSERT INTO expense_shares (expense_id, user_id, weight, share_cents, response, responded_at) VALUES (?, ?, ?, ?, ?, IF(? = 1, CURRENT_TIMESTAMP(3), NULL))`,
			[id, share.userId, share.weight, share.amount, share.userId === user.id ? 'accepted' : null, share.userId === user.id ? 1 : 0],
		);
		await connection.commit();
		return NextResponse.json({ success: true, status: nextStatus });
	} catch {
		await connection.rollback();
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally { connection.release(); }
}
