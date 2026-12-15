import { get } from '@vercel/blob';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type RouteParams = { params: Promise<{ id: string; filename: string }> };

export async function GET(request: NextRequest, context: RouteParams) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id: groupId, filename } = await context.params;
		if (!/^[0-9a-f-]{36}\.jpg$/i.test(filename)) {
			return NextResponse.json({ error: 'RECEIPT_NOT_FOUND' }, { status: 404 });
		}

		const [members] = await pool.execute(
			'SELECT user_id FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1',
			[groupId, user.id],
		);
		if (!Array.isArray(members) || members.length === 0) {
			return NextResponse.json({ error: 'RECEIPT_NOT_FOUND' }, { status: 404 });
		}

		const blob = await get(`groups/${groupId}/receipts/${filename}`, { access: 'private' });
		if (!blob || blob.statusCode !== 200 || !blob.stream) {
			return NextResponse.json({ error: 'RECEIPT_NOT_FOUND' }, { status: 404 });
		}
		return new NextResponse(blob.stream, {
			headers: {
				'Content-Type': blob.blob.contentType ?? 'image/jpeg',
				'Cache-Control': 'private, no-store',
				'X-Content-Type-Options': 'nosniff',
			},
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}