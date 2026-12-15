import { NextRequest, NextResponse } from 'next/server';
import { respondToExpense } from '@/lib/expense-actions';

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteParams) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return NextResponse.json({ error: 'INVALID_JSON' }, { status: 400 });
	}
	const reason = body && typeof body === 'object' && !Array.isArray(body)
		? (body as Record<string, unknown>).reason
		: null;
	if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 200) {
		return NextResponse.json({ error: 'INVALID_REJECTION_REASON' }, { status: 400 });
	}
	const { id } = await context.params;
	return respondToExpense(request, id, 'rejected', reason.trim());
}