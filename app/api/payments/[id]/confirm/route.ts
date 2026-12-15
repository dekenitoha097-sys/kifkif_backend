import { NextRequest } from 'next/server';
import { respondToPayment } from '@/lib/payment-actions';

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteParams) {
	const { id } = await context.params;
	return respondToPayment(request, id, 'confirmed');
}