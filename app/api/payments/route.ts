import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

export async function POST(request: NextRequest) {
	const user = await getAuthenticatedUser(request);
	if (!user) return authenticationRequired();

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return NextResponse.json({ error: 'INVALID_INPUT' }, { status: 400 });
	}

	const input = body as Record<string, unknown>;
	const groupId = typeof input.groupId === 'string' ? input.groupId : '';
	const to = typeof input.to === 'string' ? input.to : '';
	const amount = input.amount;
	const mean = typeof input.mean === 'string' ? input.mean.trim() : '';
	if (!groupId || !to || to === user.id) {
		return NextResponse.json({ error: 'INVALID_PAYMENT_PARTICIPANTS' }, { status: 400 });
	}
	if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 10000000) {
		return NextResponse.json({ error: 'INVALID_AMOUNT' }, { status: 400 });
	}
	if (mean.length < 1 || mean.length > 30) {
		return NextResponse.json({ error: 'INVALID_PAYMENT_MEAN' }, { status: 400 });
	}
	let paymentMeans: unknown = user.payment_means;
	if (typeof paymentMeans === 'string') {
		try {
			paymentMeans = JSON.parse(paymentMeans);
		} catch {
			paymentMeans = [];
		}
	}
	if (!Array.isArray(paymentMeans) || !paymentMeans.includes(mean)) {
		return NextResponse.json({ error: 'PAYMENT_MEAN_NOT_AVAILABLE' }, { status: 400 });
	}

	const connection = await pool.getConnection();
	let transactionStarted = false;
	try {
		await connection.beginTransaction();
		transactionStarted = true;
		const [members] = await connection.execute<RowDataPacket[]>(
			`SELECT user_id FROM group_members
			 WHERE group_id = ? AND user_id IN (?, ?)
			 FOR UPDATE`,
			[groupId, user.id, to],
		);
		if (members.length !== 2) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'GROUP_MEMBERS_REQUIRED' }, { status: 403 });
		}
		const [existing] = await connection.execute<RowDataPacket[]>(
			`SELECT id FROM payments WHERE group_id = ? AND from_id = ? AND to_id = ? AND status = 'pending' LIMIT 1 FOR UPDATE`,
			[groupId, user.id, to],
		);
		if (existing.length > 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'PAYMENT_ALREADY_PENDING' }, { status: 409 });
		}

		const paymentId = randomUUID();
		await connection.execute(
			`INSERT INTO payments (id, group_id, from_id, to_id, amount_cents, means, status)
			 VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
			[paymentId, groupId, user.id, to, amount, mean],
		);
		await connection.commit();
		transactionStarted = false;
		return NextResponse.json({ payment: { id: paymentId, status: 'pending' } }, { status: 201 });
	} catch {
		if (transactionStarted) await connection.rollback();
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}
