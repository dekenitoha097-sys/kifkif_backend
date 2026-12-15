import { NextRequest, NextResponse } from 'next/server';
import { authenticationRequired, getAuthenticatedUser } from '@/lib/auth';
import pool from '@/lib/db';

const allowedMethods = new Set([
	'Espèces',
	'CIH Bank',
	'Attijariwafa',
	'Banque Populaire',
	'Barid Bank',
	'Bank of Africa',
	'Orange Money',
	'inwi money',
]);

export async function PUT(request: NextRequest) {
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

		const methods = (body as Record<string, unknown>).methods;
		if (
			!Array.isArray(methods)
			|| methods.length > allowedMethods.size
			|| methods.some((method) => typeof method !== 'string' || !allowedMethods.has(method))
			|| new Set(methods).size !== methods.length
		) {
			return NextResponse.json({ error: 'INVALID_PAYMENT_METHODS' }, { status: 400 });
		}

		await pool.execute('UPDATE users SET payment_means = ? WHERE id = ?', [JSON.stringify(methods), user.id]);
		return NextResponse.json({ methods });
	} catch {
		return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
	}
}