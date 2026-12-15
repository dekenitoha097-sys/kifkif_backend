import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';

const sessionCookieName = 'kk_session';

export async function POST(request: NextRequest) {
	const token = request.cookies.get(sessionCookieName)?.value;
	if (token) {
		const tokenHash = createHash('sha256').update(token).digest('hex');
		try {
			await pool.execute('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
		} catch {
			return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
		}
	}

	const response = NextResponse.json({ success: true });
	response.cookies.delete(sessionCookieName);
	return response;
}