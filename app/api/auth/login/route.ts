import { createHash, randomBytes } from 'node:crypto';
import type { RowDataPacket } from 'mysql2';
import { NextRequest, NextResponse } from 'next/server';
import pool from '@/lib/db';

const sessionCookieName = 'kk_session';
const sessionMaxAgeSeconds = 90 * 24 * 60 * 60;
const maxLoginAttempts = 5;

function hashToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function invalidInput(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return invalidInput('INVALID_JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return invalidInput('INVALID_INPUT');
  }

  const input = body as Record<string, unknown>;
  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
  const phone = typeof input.phone === 'string' ? input.phone.trim() : '';
  if (email.length < 3 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return invalidInput('INVALID_EMAIL');
  }
  if (!/^[0-9+() .-]{6,20}$/.test(phone)) return invalidInput('INVALID_PHONE');

  const rateLimitKey = `login:${createHash('sha256').update(email).digest('hex')}`;
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const [limits] = await connection.execute<RowDataPacket[]>(
      `SELECT hits, window_start > DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 15 MINUTE) AS active
       FROM rate_limits WHERE limit_key = ? LIMIT 1 FOR UPDATE`,
      [rateLimitKey],
    );
    const activeLimit = limits[0] as { hits: number; active: number } | undefined;
    if (activeLimit && Number(activeLimit.active) === 1 && Number(activeLimit.hits) >= maxLoginAttempts) {
      await connection.commit();
      transactionStarted = false;
      return NextResponse.json({ error: 'LOGIN_RATE_LIMITED' }, { status: 429 });
    }

    const [users] = await connection.execute<RowDataPacket[]>(
      `SELECT id, email, display_name, phone, payment_means
       FROM users
       WHERE email = ? AND phone = ? AND deleted_at IS NULL
       LIMIT 1 FOR UPDATE`,
      [email, phone],
    );
    if (users.length === 0) {
      await connection.execute(
        `INSERT INTO rate_limits (limit_key, window_start, hits)
         VALUES (?, CURRENT_TIMESTAMP(3), 1)
         ON DUPLICATE KEY UPDATE
           hits = IF(window_start <= DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 15 MINUTE), 1, hits + 1),
           window_start = IF(window_start <= DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 15 MINUTE), CURRENT_TIMESTAMP(3), window_start)`,
        [rateLimitKey],
      );
      await connection.commit();
      transactionStarted = false;
      return NextResponse.json({ error: 'INVALID_CREDENTIALS' }, { status: 401 });
    }
    await connection.execute('DELETE FROM rate_limits WHERE limit_key = ?', [rateLimitKey]);

    const user = users[0] as {
      id: string;
      email: string;
      display_name: string;
      phone: string;
      payment_means: unknown;
    };
    const token = randomBytes(32).toString('base64url');
    await connection.execute(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       VALUES (?, ?, DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 90 DAY))`,
      [hashToken(token), user.id],
    );
    await connection.commit();
    transactionStarted = false;

    let paymentMeans: unknown = user.payment_means;
    if (typeof paymentMeans === 'string') {
      try {
        paymentMeans = JSON.parse(paymentMeans);
      } catch {
        paymentMeans = [];
      }
    }
    const response = NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        display_name: user.display_name,
        phone: user.phone,
        payment_means: Array.isArray(paymentMeans) ? paymentMeans : [],
      },
    });
    response.cookies.set(sessionCookieName, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: sessionMaxAgeSeconds,
    });
    return response;
  } catch {
    if (transactionStarted) await connection.rollback();
    return NextResponse.json({ error: 'SERVER_ERROR' }, { status: 500 });
  } finally {
    connection.release();
  }
}
