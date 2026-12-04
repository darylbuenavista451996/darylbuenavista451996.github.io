// One-click class record for the signed-in teacher: a single CSV with Mathematics 9,
// Media Arts 9 and Media Arts 10, one row per student, one column per activity.
import { NextResponse } from 'next/server';
import { getTeacher } from '@/lib/teacherAuth';
import { buildClassRecord, classRecordToCsv } from '@/lib/classRecord';
import { BASE_PATH } from '@/lib/basePath';

export const dynamic = 'force-dynamic';

export async function GET() {
  const teacher = await getTeacher();
  if (!teacher) {
    return new NextResponse(null, { status: 307, headers: { Location: `${BASE_PATH}/teacher/login` } });
  }
  let csv: string;
  try {
    csv = classRecordToCsv(await buildClassRecord());
  } catch {
    return NextResponse.json({ error: 'Could not build the class record.' }, { status: 500 });
  }
  const date = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="vizta-class-record-${date}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
