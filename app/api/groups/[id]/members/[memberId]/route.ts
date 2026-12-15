import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type RouteParams = { params: Promise<{ id: string; memberId: string }> };
type MemberProfile = RowDataPacket & {
	id: string;
	display_name: string;
	phone: string;
	payment_means: unknown;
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

export async function GET(request: NextRequest, context: RouteParams) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id: groupId, memberId } = await context.params;
		const [profiles] = await pool.execute<MemberProfile[]>(
			`SELECT target.id, target.display_name, target.phone, target.payment_means
			 FROM group_members viewer_member
			 JOIN group_members target_member ON target_member.group_id = viewer_member.group_id
			 JOIN users target ON target.id = target_member.user_id
			 WHERE viewer_member.group_id = ? AND viewer_member.user_id = ?
			   AND target_member.user_id = ? AND target.deleted_at IS NULL
			 LIMIT 1`,
			[groupId, user.id, memberId],
		);
		if (profiles.length === 0) return NextResponse.json({ error: 'MEMBER_NOT_FOUND' }, { status: 404 });
		const member = profiles[0];
		return NextResponse.json({
			member: {
				id: member.id,
				displayName: member.display_name,
				phone: member.phone,
				paymentMeans: parsePaymentMeans(member.payment_means),
				isMe: member.id === user.id,
			},
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}