import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type GroupRow = RowDataPacket & {
	id: string;
	name: string;
	invite_code: string;
	member_count: number;
};

function parsePaymentMeans(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
	if (typeof value !== 'string') return [];
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
	} catch {
		return [];
	}
}

export async function GET(request: NextRequest) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();

		const [groups] = await pool.execute<GroupRow[]>(
			`SELECT g.id, g.name, g.invite_code, COUNT(all_members.user_id) AS member_count
			 FROM group_members mine
			 JOIN \`groups\` g ON g.id = mine.group_id
			 JOIN group_members all_members ON all_members.group_id = g.id
			 WHERE mine.user_id = ?
			 GROUP BY g.id, g.name, g.invite_code, mine.joined_at
			 ORDER BY mine.joined_at ASC`,
			[user.id],
		);

		return NextResponse.json({
			user: {
				id: user.id,
				displayName: user.display_name,
				phone: user.phone,
				paymentMeans: parsePaymentMeans(user.payment_means),
			},
			groups: groups.map((group) => ({
				id: group.id,
				name: group.name,
				inviteCode: group.invite_code,
				memberCount: Number(group.member_count),
			})),
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}

export async function PATCH(request: NextRequest) {
	try {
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
		const displayName = typeof input.displayName === 'string' ? input.displayName.trim() : '';
		const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
		if (displayName.length < 1 || displayName.length > 40) {
			return NextResponse.json({ error: 'INVALID_DISPLAY_NAME' }, { status: 400 });
		}
		if (!/^[0-9+() .-]{6,20}$/.test(phone)) {
			return NextResponse.json({ error: 'INVALID_PHONE' }, { status: 400 });
		}

		await pool.execute('UPDATE users SET display_name = ?, phone = ? WHERE id = ?', [displayName, phone, user.id]);
		return NextResponse.json({ user: { id: user.id, displayName, phone } });
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}