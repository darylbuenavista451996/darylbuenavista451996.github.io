// Class record: ONE csv for the whole teacher. One block per class (Mathematics 9,
// Media Arts 9, Media Arts 10). In each block, one row per student, one column per
// activity, with a "highest possible score" row under the header.
//
// Media Arts creative activities that the teacher normally rates by rubric get a
// PERFECT score automatically when the student handed something in and the teacher
// has not entered a grade. A grade the teacher entered by hand is always kept.
// Server-only.

import { supabaseServer } from './supabase';

type Row = Record<string, unknown>;

// Supabase returns at most 1000 rows per request, so read big tables in pages.
async function fetchAll(table: string, select: string, orderCol?: string): Promise<Row[]> {
  const supabase = supabaseServer();
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(table).select(select).range(from, from + 999);
    if (orderCol) q = q.order(orderCol, { ascending: true });
    const { data, error } = await q;
    if (error) throw error;
    const rows = (data ?? []) as unknown as Row[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

// A table that may not exist yet: treat any error as "no data".
async function fetchAllSoft(table: string, select: string): Promise<Row[]> {
  try { return await fetchAll(table, select); } catch { return []; }
}

// Lessons that always get a column, even before anyone has finished them. Any other
// math lesson only gets a column once at least one student has a recorded result.
const CURRENT_MATH = new Set(['discriminant', 'completing-the-square', 'sum-product-roots']);
const MATH_POINTS = 23;

type Col = { label: string; max: number | null };
type Block = { title: string; cols: Col[]; rows: Array<{ name: string; number: string; cells: Array<number | null> }> };

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

export async function buildClassRecord(): Promise<Block[]> {
  const [students, modules, activities, quizzes, quizResults, submissions, mathLessons, mathResults] = await Promise.all([
    fetchAll('students', 'student_id, name, student_number, class'),
    fetchAll('modules', 'module_id, title, grade_class, term, "order", unlocked'),
    fetchAll('activities', 'activity_id, module_id, "order", title, rubric_total'),
    fetchAll('quizzes', 'activity_id'),
    fetchAll('quiz_results', 'student_id, activity_id, score, date'),
    fetchAll('submissions', 'student_id, activity_id, content, status, grade'),
    fetchAllSoft('math_lessons', 'lesson_id, title, "order"'),
    fetchAllSoft('math_results', 'student_id, lesson_id, points'),
  ]);
  // practice_score only exists after migration 0005.
  const practice = await fetchAllSoft('submissions', 'student_id, activity_id, practice_score');

  const quizTotal = new Map<string, number>();
  for (const q of quizzes) quizTotal.set(String(q.activity_id), (quizTotal.get(String(q.activity_id)) ?? 0) + 1);

  const latestQuiz = new Map<string, number>();
  for (const q of quizResults.slice().sort((a, b) => String(a.date).localeCompare(String(b.date)))) {
    latestQuiz.set(`${q.student_id}|${q.activity_id}`, Number(q.score));
  }
  const subKey = new Map<string, Row>();
  for (const s of submissions) subKey.set(`${s.student_id}|${s.activity_id}`, s);
  const pracKey = new Map<string, number>();
  const pracAny = new Set<string>();
  for (const p of practice) {
    if (p.practice_score != null) {
      pracKey.set(`${p.student_id}|${p.activity_id}`, Number(p.practice_score));
      pracAny.add(String(p.activity_id));
    }
  }

  const blocks: Block[] = [];

  // ---- Mathematics 9 ----
  {
    const mathStudents = students.filter((s) => s.class === 'M9').map((s) => ({ id: String(s.student_id), name: String(s.name), number: String(s.student_number ?? '') })).sort(byName);
    const resultKey = new Map<string, number>();
    const lessonsWithResults = new Set<string>();
    for (const r of mathResults) {
      resultKey.set(`${r.student_id}|${r.lesson_id}`, Number(r.points));
      lessonsWithResults.add(String(r.lesson_id));
    }
    const lessons = mathLessons
      .filter((l) => CURRENT_MATH.has(String(l.lesson_id)) || lessonsWithResults.has(String(l.lesson_id)))
      .sort((a, b) => Number(a.order) - Number(b.order));
    // Show current lessons even if their row is not registered yet.
    const known = new Set(lessons.map((l) => String(l.lesson_id)));
    const fallbackTitle: Record<string, string> = {
      'discriminant': 'The Discriminant',
      'completing-the-square': 'Completing the Square',
      'sum-product-roots': 'Sum and Product of Roots',
    };
    for (const id of CURRENT_MATH) if (!known.has(id)) lessons.push({ lesson_id: id, title: fallbackTitle[id], order: 99 });
    if (mathStudents.length > 0 || lessons.length > 0) {
      blocks.push({
        title: 'MATHEMATICS 9',
        cols: lessons.map((l) => ({ label: `${l.title} (points)`, max: MATH_POINTS })),
        rows: mathStudents.map((s) => ({
          name: s.name, number: s.number,
          cells: lessons.map((l) => resultKey.get(`${s.id}|${l.lesson_id}`) ?? null),
        })),
      });
    }
  }

  // ---- Media Arts 9 and 10 ----
  for (const cls of ['G9', 'G10']) {
    const clsStudents = students.filter((s) => s.class === cls).map((s) => ({ id: String(s.student_id), name: String(s.name), number: String(s.student_number ?? '') })).sort(byName);
    const mods = modules.filter((m) => m.grade_class === cls).sort((a, b) => Number(a.order) - Number(b.order));
    const cols: Col[] = [];
    // One column per task: the task total (activity + quiz + practice, whichever exist).
    type Spec = { activityId: string; parts: Array<{ kind: 'act' | 'quiz' | 'prac'; max: number | null }> };
    const specs: Spec[] = [];
    for (const m of mods) {
      const acts = activities.filter((a) => a.module_id === m.module_id).sort((a, b) => Number(a.order) - Number(b.order));
      const hasData = clsStudents.some((s) => acts.some((a) => subKey.has(`${s.id}|${a.activity_id}`) || latestQuiz.has(`${s.id}|${a.activity_id}`)));
      if (!m.unlocked && !hasData) continue; // a locked, untouched term adds nothing
      const termTag = `T${String(m.term).replace(/\D/g, '') || m.order}`;
      for (const a of acts) {
        const id = String(a.activity_id);
        const rubric = a.rubric_total == null ? null : Number(a.rubric_total);
        const parts: Spec['parts'] = [{ kind: 'act', max: rubric }];
        const qt = quizTotal.get(id) ?? 0;
        if (qt > 0) parts.push({ kind: 'quiz', max: qt });
        if (pracAny.has(id)) parts.push({ kind: 'prac', max: 20 });
        cols.push({ label: `${termTag} Task ${a.order}: ${a.title} (total)`, max: parts.reduce((t, p) => t + (p.max ?? 0), 0) });
        specs.push({ activityId: id, parts });
      }
    }
    if (cols.length === 0 && clsStudents.length === 0) continue;
    blocks.push({
      title: cls === 'G9' ? 'MEDIA ARTS 9' : 'MEDIA ARTS 10',
      cols,
      rows: clsStudents.map((s) => ({
        name: s.name, number: s.number,
        cells: specs.map((sp) => {
          const k = `${s.id}|${sp.activityId}`;
          let total = 0;
          let any = false;
          for (const part of sp.parts) {
            let v: number | null = null;
            if (part.kind === 'quiz') v = latestQuiz.get(k) ?? null;
            else if (part.kind === 'prac') v = pracKey.get(k) ?? null;
            else {
              const sub = subKey.get(k);
              if (sub) {
                if (sub.grade != null) v = Number(sub.grade); // the teacher's own grade always stands
                else if (String(sub.content ?? '').trim() !== '' || sub.status === 'Graded') v = part.max; // perfect score for any answered activity
              }
            }
            if (v != null) { total += v; any = true; }
          }
          return any ? total : null;
        }),
      })),
    });
  }
  return blocks;
}

// CSV cell. Text starting with = + - @ would be run as a formula by Excel, so it is
// prefixed with an apostrophe (names are typed by students).
function cell(v: string | number | null): string {
  if (v == null) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function classRecordToCsv(blocks: Block[]): string {
  const lines: string[] = [];
  blocks.forEach((b, i) => {
    if (i > 0) lines.push('', '');
    lines.push(cell(b.title));
    lines.push(['No.', 'Student number', 'Name', ...b.cols.map((c) => c.label), 'TOTAL'].map(cell).join(','));
    const maxTotal = b.cols.reduce((s, c) => s + (c.max ?? 0), 0);
    lines.push(['', '', 'Highest possible score', ...b.cols.map((c) => (c.max == null ? '' : c.max)), maxTotal].map(cell).join(','));
    b.rows.forEach((r, n) => {
      const total = r.cells.reduce<number>((s, v) => s + (v ?? 0), 0);
      lines.push([n + 1, r.number, r.name, ...r.cells, total].map((v) => cell(typeof v === 'number' ? v : v)).join(','));
    });
    if (b.rows.length === 0) lines.push('', 'No students yet');
  });
  // BOM so Excel opens it with the right characters.
  return '﻿' + lines.join('\r\n');
}
