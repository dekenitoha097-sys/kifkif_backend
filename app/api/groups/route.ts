import { randomInt, randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

const inviteAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function createInviteCode() {
	return Array.from({ length: 6 }, () => inviteAlphabet[randomInt(inviteAlphabet.length)]).join('');
}

function invalidInput(error: string) {
	return NextResponse.json({ error }, { status: 400 });
}

export async function POST(request: NextRequest) {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return invalidInput('INVALID_JSON');
	}

	const name = body && typeof body === 'object' && !Array.isArray(body)
		&& typeof (body as Record<string, unknown>).name === 'string'
		? ((body as Record<string, string>).name).trim()
		: '';
	if (name.length < 1 || name.length > 60) return invalidInput('INVALID_GROUP_NAME');

	const connection = await pool.getConnection();
	let transactionStarted = false;
	try {
		await connection.beginTransaction();
		transactionStarted = true;

		let createdGroup: { id: string; inviteCode: string } | null = null;
		for (let attempt = 0; attempt < 8 && !createdGroup; attempt += 1) {
			const inviteCode = createInviteCode();
			const [existing] = await connection.execute<RowDataPacket[]>(
				'SELECT id FROM `groups` WHERE invite_code = ? LIMIT 1',
				[inviteCode],
			);
			if (existing.length > 0) continue;

			const id = randomUUID();
			try {
				await connection.execute(
					'INSERT INTO `groups` (id, name, invite_code, created_by) VALUES (?, ?, ?, ?)',
					[id, name, inviteCode, user.id],
				);
			} catch (error) {
				if (error && typeof error === 'object' && 'code' in error && error.code === 'ER_DUP_ENTRY') continue;
				throw error;
			}
			createdGroup = { id, inviteCode };
		}

		if (!createdGroup) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'INVITE_CODE_GENERATION_FAILED' }, { status: 500 });
		}

		await connection.execute(
			'INSERT INTO group_members (group_id, user_id) VALUES (?, ?)',
			[createdGroup.id, user.id],
		);
		await connection.commit();
		transactionStarted = false;

		return NextResponse.json({
			group: {
				id: createdGroup.id,
				name,
				inviteCode: createdGroup.inviteCode,
				memberCount: 1,
			},
		}, { status: 201 });
	} catch {
		if (transactionStarted) await connection.rollback();
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}