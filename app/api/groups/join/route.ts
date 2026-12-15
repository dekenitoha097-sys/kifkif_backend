import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

const inviteCodePattern = /^[A-HJ-NP-Z2-9]{6}$/;

export async function POST(request: NextRequest) {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
	}

	const rawCode = body && typeof body === 'object' && !Array.isArray(body)
		? (body as Record<string, unknown>).code
		: null;
	const code = typeof rawCode === 'string' ? rawCode.replace(/\s/g, '').toUpperCase() : '';
	if (!inviteCodePattern.test(code)) {
		return NextResponse.json({ error: 'INVALID_INVITE_CODE' }, { status: 400 });
	}

	const connection = await pool.getConnection();
	let transactionStarted = false;
	try {
		await connection.beginTransaction();
		transactionStarted = true;

		const [groups] = await connection.execute<RowDataPacket[]>(
			'SELECT id, name, invite_code FROM `groups` WHERE invite_code = ? LIMIT 1 FOR UPDATE',
			[code],
		);
		if (groups.length === 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'CODE_NOT_FOUND' }, { status: 404 });
		}

		const group = groups[0] as { id: string; name: string; invite_code: string };
		const [membership] = await connection.execute<RowDataPacket[]>(
			'SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1',
			[group.id, user.id],
		);
		const alreadyMember = membership.length > 0;
		if (!alreadyMember) {
			const [counts] = await connection.execute<RowDataPacket[]>(
				'SELECT COUNT(*) AS member_count FROM group_members WHERE group_id = ?',
				[group.id],
			);
			if (Number((counts[0] as { member_count: number }).member_count) >= 8) {
				await connection.rollback();
				transactionStarted = false;
				return NextResponse.json({ error: 'GROUP_FULL' }, { status: 409 });
			}
			await connection.execute(
				'INSERT INTO group_members (group_id, user_id) VALUES (?, ?)',
				[group.id, user.id],
			);
		}
		const [memberCounts] = await connection.execute<RowDataPacket[]>(
			'SELECT COUNT(*) AS member_count FROM group_members WHERE group_id = ?',
			[group.id],
		);

		await connection.commit();
		transactionStarted = false;
		return NextResponse.json({
			group: {
				id: group.id,
				name: group.name,
				inviteCode: group.invite_code,
				memberCount: Number((memberCounts[0] as { member_count: number }).member_count),
			},
			alreadyMember,
		});
	} catch {
		if (transactionStarted) await connection.rollback();
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}