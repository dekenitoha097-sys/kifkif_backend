import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type RouteParams = { params: Promise<{ id: string }> };
type GroupRow = RowDataPacket & {
	id: string;
	name: string;
	invite_code: string;
	round_cash: number;
	member_count: number;
};
type MemberRow = RowDataPacket & {
	id: string;
	display_name: string;
	payment_means: unknown;
	joined_at: Date;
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
		const { id: groupId } = await context.params;
		const [[groups], [members]] = await Promise.all([
			pool.execute<GroupRow[]>(
				`SELECT g.id, g.name, g.invite_code, g.round_cash, COUNT(all_members.user_id) AS member_count
				 FROM \`groups\` g
				 JOIN group_members mine ON mine.group_id = g.id AND mine.user_id = ?
				 JOIN group_members all_members ON all_members.group_id = g.id
				 WHERE g.id = ?
				 GROUP BY g.id, g.name, g.invite_code, g.round_cash`,
				[user.id, groupId],
			),
			pool.execute<MemberRow[]>(
				`SELECT u.id, u.display_name, u.payment_means, gm.joined_at
				 FROM group_members gm
				 JOIN users u ON u.id = gm.user_id
				 WHERE gm.group_id = ? AND u.deleted_at IS NULL
				 ORDER BY gm.joined_at ASC, u.id ASC`,
				[groupId],
			),
		]);
		if (groups.length === 0) return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });

		return NextResponse.json({
			group: {
				id: groups[0].id,
				name: groups[0].name,
				inviteCode: groups[0].invite_code,
				roundCash: Boolean(groups[0].round_cash),
				memberCount: Number(groups[0].member_count),
			},
			members: members.map((member, index) => ({
				id: member.id,
				displayName: member.display_name,
				paymentMeans: parsePaymentMeans(member.payment_means),
				avatarColor: ['green', 'yellow', 'red'][index % 3],
				isMe: member.id === user.id,
			})),
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}