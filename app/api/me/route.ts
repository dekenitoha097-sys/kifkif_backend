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
				paymentMeans: user.payment_means,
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