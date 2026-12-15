import { randomUUID } from 'node:crypto';
import { del, put } from '@vercel/blob';
import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

const categories = new Set(['elec', 'gaz', 'menage', 'internet', 'courses', 'loyer', 'autre']);
const maxReceiptSize = 1024 * 1024;

type ExpenseShare = { userId: string; weight: number };

function parseWeights(value: FormDataEntryValue | null): ExpenseShare[] | null {
	if (typeof value !== 'string') return null;
	let weights: unknown;
	try {
		weights = JSON.parse(value);
	} catch {
		return null;
	}
	if (!weights || typeof weights !== 'object' || Array.isArray(weights)) return null;
	const entries = Object.entries(weights as Record<string, unknown>);
	if (entries.length < 1 || entries.length > 8) return null;
	const shares: ExpenseShare[] = [];
	for (const [userId, weight] of entries) {
		if (userId.length < 1 || typeof weight !== 'number' || !Number.isInteger(weight) || weight < 0 || weight > 20) {
			return null;
		}
		if (weight > 0) shares.push({ userId, weight });
	}
	return shares.length > 0 ? shares : null;
}

function splitShares(amountCents: number, shares: ExpenseShare[]) {
	const totalWeight = shares.reduce((total, share) => total + share.weight, 0);
	const calculated = shares.map((share, index) => {
		const weightedAmount = amountCents * share.weight;
		return {
			...share,
			index,
			shareCents: Math.floor(weightedAmount / totalWeight),
			remainder: weightedAmount % totalWeight,
		};
	});
	let remainingCents = amountCents - calculated.reduce((total, share) => total + share.shareCents, 0);
	for (const share of [...calculated].sort((left, right) => right.remainder - left.remainder || left.index - right.index)) {
		if (remainingCents === 0) break;
		share.shareCents += 1;
		remainingCents -= 1;
	}
	return calculated;
}

export async function POST(request: NextRequest) {
	let user;
	try {
		user = await getAuthenticatedUser(request);
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
	if (!user) return authenticationRequired();

	let formData: FormData;
	try {
		formData = await request.formData();
	} catch {
		return NextResponse.json({ error: 'INVALID_FORM_DATA' }, { status: 400 });
	}

	const groupId = formData.get('groupId');
	const title = formData.get('title');
	const amountValue = formData.get('amount');
	const category = formData.get('category');
	const shares = parseWeights(formData.get('weights'));
	const receiptValue = formData.get('receipt');
	const receipt = receiptValue instanceof File ? receiptValue : null;
	const amountCents = typeof amountValue === 'string' ? Number(amountValue) : NaN;

	if (
		typeof groupId !== 'string' || groupId.length === 0
		|| typeof title !== 'string' || title.trim().length < 1 || title.trim().length > 80
		|| typeof category !== 'string' || !categories.has(category)
		|| !shares
		|| (receiptValue !== null && !receipt)
	) {
		return NextResponse.json({ error: 'INVALID_EXPENSE' }, { status: 400 });
	}
	if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > 10000000) {
		return NextResponse.json({ error: 'INVALID_AMOUNT' }, { status: 400 });
	}
	if (receipt && (receipt.size > maxReceiptSize || receipt.type !== 'image/jpeg')) {
		return NextResponse.json({ error: 'INVALID_RECEIPT' }, { status: 400 });
	}
	const receiptBytes = receipt ? new Uint8Array(await receipt.arrayBuffer()) : null;
	if (receiptBytes && (receiptBytes[0] !== 0xff || receiptBytes[1] !== 0xd8 || receiptBytes[2] !== 0xff)) {
		return NextResponse.json({ error: 'INVALID_RECEIPT' }, { status: 400 });
	}

	const connection = await pool.getConnection();
	let transactionStarted = false;
	let uploadedReceiptPath: string | null = null;
	try {
		await connection.beginTransaction();
		transactionStarted = true;
		const [groupMembers] = await connection.execute<RowDataPacket[]>(
			'SELECT user_id FROM group_members WHERE group_id = ? FOR UPDATE',
			[groupId],
		);
		const memberIds = new Set(groupMembers.map((member) => String((member as { user_id: string }).user_id)));
		if (!memberIds.has(user.id)) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'GROUP_MEMBERSHIP_REQUIRED' }, { status: 403 });
		}
		if (memberIds.size < 2) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'INVITE_ROOMMATES_FIRST' }, { status: 403 });
		}
		if (shares.some((share) => !memberIds.has(share.userId))) {
			await connection.rollback();
			transactionStarted = false;
			return NextResponse.json({ error: 'SHARE_USER_NOT_IN_GROUP' }, { status: 400 });
		}

		if (receipt) {
			uploadedReceiptPath = `groups/${groupId}/receipts/${randomUUID()}.jpg`;
			await put(uploadedReceiptPath, receipt, {
				access: 'private',
				contentType: 'image/jpeg',
			});
		}

		const split = splitShares(amountCents, shares);
		const otherParticipants = shares.filter((share) => share.userId !== user.id).length;
		const status = otherParticipants === 0 ? 'approved' : 'pending';
		const expenseId = randomUUID();
		await connection.execute(
			`INSERT INTO expenses (id, group_id, payer_id, title, category, amount_cents, receipt_path, status)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			[expenseId, groupId, user.id, title.trim(), category, amountCents, uploadedReceiptPath, status],
		);
		for (const share of split) {
			const payerShare = share.userId === user.id;
			await connection.execute(
				`INSERT INTO expense_shares (expense_id, user_id, weight, share_cents, response, responded_at)
				 VALUES (?, ?, ?, ?, ?, IF(? = 1, CURRENT_TIMESTAMP(3), NULL))`,
				[expenseId, share.userId, share.weight, share.shareCents, payerShare ? 'accepted' : null, payerShare ? 1 : 0],
			);
		}

		await connection.commit();
		transactionStarted = false;
		return NextResponse.json({ expense: { id: expenseId, status } }, { status: 201 });
	} catch {
		if (transactionStarted) await connection.rollback();
		if (uploadedReceiptPath) {
			try {
				await del(uploadedReceiptPath);
			} catch {
				console.error('Failed to clean up an unlinked receipt');
			}
		}
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	} finally {
		connection.release();
	}
}