import { NextResponse, NextRequest } from 'next/server';
import pool from '@/lib/db';

export async function GET() {
    try {
        const [rows] = await pool.query('SELECT 1 + 1 AS solution');
        return NextResponse.json({
            success: true,
            message: 'Connexion à MySQL réussie !',
            data: rows,
        });
    } catch (error) {
        return NextResponse.json({ message: 'Database connection failed' });
    }
}