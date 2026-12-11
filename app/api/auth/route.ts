
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';

const sessionCookieName = 'kk_session';
const sessionMaxAgeSeconds = 90 * 24 * 60 * 60;

type AuthUser = RowDataPacket & {
	id: string;
	email: string;
	display_name: string;
	phone: string;
	payment_means: string[];
};

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

function invalidInput(message: string) {
	return NextResponse.json({ error: message }, { status: 400 });
}

export async function POST(request: NextRequest) {
	let body: unknown;

	try {
		body = await request.json();
	} catch {
		return invalidInput('INVALID_JSON');
	}

	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return invalidInput('INVALID_INPUT');
	}

	const input = body as Record<string, unknown>;
	const displayName = typeof input.display_name === 'string' ? input.display_name.trim() : '';
	const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
	const phone = typeof input.phone === 'string' ? input.phone.trim() : '';

	if (displayName.length < 1 || displayName.length > 40) {
		return invalidInput('INVALID_DISPLAY_NAME');
	}
	if (email.length < 3 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
		return invalidInput('INVALID_EMAIL');
	}
	if (!/^[0-9+() .-]{6,20}$/.test(phone)) {
		return invalidInput('INVALID_PHONE');
	}
	if (input.consent !== true) {
		return invalidInput('CONSENT_REQUIRED');
	}

	const connection = await pool.getConnection();
	let transactionStarted = false;

	try {
		await connection.beginTransaction();
		transactionStarted = true;

		const [existingUsers] = await connection.execute<RowDataPacket[]>(
			'SELECT id FROM users WHERE email = ? LIMIT 1 FOR UPDATE',
			[email],
		);

		if (existingUsers.length > 0) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'ACCOUNT_EXISTS' }, { status: 409 });
		}

		const userId = randomUUID();
		const token = randomBytes(32).toString('base64url');
		const tokenHash = hashToken(token);

		await connection.execute(
			`INSERT INTO users (id, email, display_name, phone, consent_at)
			 VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP(3))`,
			[userId, email, displayName, phone],
		);
		await connection.execute(
			`INSERT INTO sessions (token_hash, user_id, expires_at)
			 VALUES (?, ?, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 90 DAY))`,
			[tokenHash, userId],
		);
		await connection.commit();
		transactionStarted = false;

		const response = NextResponse.json(
			{
				user: {
					id: userId,
					email,
					display_name: displayName,
					phone,
					payment_means: ['Espèces'],
				},
			},
			{ status: 201 },
		);

		response.cookies.set(sessionCookieName, token, {
			httpOnly: true,
			secure: process.env.NODE_ENV === 'production',
			sameSite: 'lax',
			path: '/',
			maxAge: sessionMaxAgeSeconds,
		});

		return response;
	} catch (error) {
		if (transactionStarted) {
			await connection.rollback();
		}

		if (
			error &&
			typeof error === 'object' &&
			'code' in error &&
			error.code === 'ER_DUP_ENTRY'
		) {
			return NextResponse.json({ error: 'ACCOUNT_EXISTS' }, { status: 409 });
		}

		console.error('Account registration failed');
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}

export async function GET(request: NextRequest) {
	const token = request.cookies.get(sessionCookieName)?.value;

	if (!token) {
		return NextResponse.json({ error: 'AUTH_REQUIRED' }, { status: 401 });
	}

	const tokenHash = hashToken(token);

	try {
		const [users] = await pool.execute<AuthUser[]>(
			`SELECT u.id, u.email, u.display_name, u.phone, u.payment_means
			 FROM sessions s
			 JOIN users u ON u.id = s.user_id
			 WHERE s.token_hash = ?
			   AND s.expires_at > CURRENT_TIMESTAMP(3)
			   AND u.deleted_at IS NULL
			 LIMIT 1`,
			[tokenHash],
		);

		if (users.length === 0) {
			const response = NextResponse.json({ error: 'AUTH_REQUIRED' }, { status: 401 });
			response.cookies.delete(sessionCookieName);
			return response;
		}

		await pool.execute(
			'UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP(3) WHERE token_hash = ?',
			[tokenHash],
		);

		const { id, email, display_name, phone, payment_means } = users[0];
		return NextResponse.json({
			user: { id, email, display_name, phone, payment_means },
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}