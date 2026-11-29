import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse } from 'next/server';
import { workshopOn } from '@/stamp-bot/workshop/guard';
import { RUN_FILE, type Run } from '@/stamp-bot/workshop/types';

// read at every request: the evals write the file while the server runs
export const dynamic = 'force-dynamic';

/** The last evals run, as the evals wrote it, or { none: true } when there is no readable run. A 404 wherever the workshop is off. */
export async function GET() {
  if (!workshopOn()) return new NextResponse(null, { status: 404 });
  try {
    const run = JSON.parse(await readFile(path.join(process.cwd(), RUN_FILE), 'utf8')) as Run;
    if (!run || typeof run !== 'object' || !Array.isArray(run.cases)) return NextResponse.json({ none: true });
    return NextResponse.json(run, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ none: true });
  }
}
