import { createHash } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';

const sessionCookieName = 'kk_session';

export type AuthenticatedUser = RowDataPacket & {
	id: string;
	display_name: string;
	email: string;
	phone: string;
	payment_means: unknown;
};

export async function getAuthenticatedUser(request: NextRequest): Promise<AuthenticatedUser | null> {
	const token = request.cookies.get(sessionCookieName)?.value;
	if (!token) return null;

	const tokenHash = createHash('sha256').update(token).digest('hex');
	const [users] = await pool.execute<AuthenticatedUser[]>(
		`SELECT u.id, u.display_name, u.email, u.phone, u.payment_means
		 FROM sessions s
		 JOIN users u ON u.id = s.user_id
		 WHERE s.token_hash = ?
		   AND s.expires_at > CURRENT_TIMESTAMP(3)
		   AND u.deleted_at IS NULL
		 LIMIT 1`,
		[tokenHash],
	);

	return users[0] ?? null;
}

export function authenticationRequired() {
	return NextResponse.json({ error: 'AUTH_REQUIRED' }, { status: 401 });
}