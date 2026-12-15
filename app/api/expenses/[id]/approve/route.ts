import { NextRequest } from 'next/server';
import { respondToExpense } from '@/lib/expense-actions';

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteParams) {
	const { id } = await context.params;
	return respondToExpense(request, id, 'accepted');
}