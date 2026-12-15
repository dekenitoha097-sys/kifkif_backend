import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

type RouteParams = { params: Promise<{ id: string }> };

type MemberRow = RowDataPacket & {
	id: string;
	display_name: string;
	joined_at: Date;
};

export async function GET(request: NextRequest, context: RouteParams) {
	try {
		const user = await getAuthenticatedUser(request);
		if (!user) return authenticationRequired();
		const { id: groupId } = await context.params;
		const [members] = await pool.execute<MemberRow[]>(
			`SELECT u.id, u.display_name, gm.joined_at
			 FROM group_members gm
			 JOIN users u ON u.id = gm.user_id
			 WHERE gm.group_id = ? AND u.deleted_at IS NULL
			 ORDER BY gm.joined_at ASC, u.id ASC`,
			[groupId],
		);
		if (!members.some((member) => member.id === user.id)) {
			return NextResponse.json({ error: 'GROUP_NOT_FOUND' }, { status: 404 });
		}
		return NextResponse.json({
			members: members.map((member, index) => ({
				id: member.id,
				displayName: member.display_name,
				avatarColor: ['green', 'yellow', 'red'][index % 3],
			})),
		});
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}