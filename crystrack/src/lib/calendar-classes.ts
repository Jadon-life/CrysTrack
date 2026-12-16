export type CalendarCourse = { id: string; code: string; title?: string | null };
export type TimetableEntry = {
  id: string;
  course_id: string;
  weekday: number;
  start_time: string;
  end_time?: string | null;
  venue?: string | null;
  kind?: string | null;
};
export type ClassEvent = {
  type: 'class';
  title: string;
  tone: string;
  startTime: string;
  weekday: number;
};

export const CLASS_TONE = 'bg-[#A9E4F7]';
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function clock(value?: string | null) {
  return value ? String(value).slice(0, 5) : '';
}

export function classTitle(entry: TimetableEntry, courses: CalendarCourse[]) {
  const course = courses.find((item) => item.id === entry.course_id);
  const range = `${clock(entry.start_time)}${entry.end_time ? `–${clock(entry.end_time)}` : ''}`;
  return `${range} · ${course?.code ?? 'Course'}${entry.venue ? ` · ${entry.venue}` : ''}`;
}

export function classesForWeekday(
  weekday: number,
  timetable: TimetableEntry[],
  courses: CalendarCourse[],
): ClassEvent[] {
  return timetable
    .filter((entry) => entry.weekday === weekday)
    .sort((a, b) => clock(a.start_time).localeCompare(clock(b.start_time)) || clock(a.end_time).localeCompare(clock(b.end_time)))
    .map((entry) => ({
      type: 'class' as const,
      title: classTitle(entry, courses),
      tone: CLASS_TONE,
      startTime: clock(entry.start_time),
      weekday,
    }));
}

export type DetailedClass = {
  entry: TimetableEntry;
  course: CalendarCourse | null;
  status: 'current' | 'next' | 'later' | 'done';
};

function minutes(value?: string | null) {
  const match = clock(value).match(/^(\d{1,2}):(\d{2})$/);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function detailedClassesForWeekday(
  weekday: number,
  timetable: TimetableEntry[],
  courses: CalendarCourse[],
  nowMinutes: number,
): DetailedClass[] {
  const entries = timetable
    .filter((entry) => entry.weekday === weekday)
    .sort((a, b) => clock(a.start_time).localeCompare(clock(b.start_time)) || clock(a.end_time).localeCompare(clock(b.end_time)));
  const currentIds = new Set(entries.filter((entry) => {
    const start = minutes(entry.start_time);
    const end = minutes(entry.end_time);
    return start != null && end != null && nowMinutes >= start && nowMinutes < end;
  }).map((entry) => entry.id));
  const nextId = currentIds.size ? null : entries.find((entry) => {
    const start = minutes(entry.start_time);
    return start != null && nowMinutes < start;
  })?.id;

  return entries.map((entry) => {
    const end = minutes(entry.end_time);
    const start = minutes(entry.start_time);
    const status = currentIds.has(entry.id)
      ? 'current'
      : entry.id === nextId
        ? 'next'
        : (end != null && nowMinutes >= end) || (end == null && start != null && nowMinutes >= start)
          ? 'done'
          : 'later';
    return {
      entry,
      course: courses.find((course) => course.id === entry.course_id) ?? null,
      status,
    };
  });
}

export function timetableByWeekday(timetable: TimetableEntry[]) {
  return WEEKDAY_ORDER
    .map((weekday) => ({
      weekday,
      name: WEEKDAY_NAMES[weekday],
      entries: timetable
        .filter((entry) => entry.weekday === weekday)
        .sort((a, b) => clock(a.start_time).localeCompare(clock(b.start_time)) || clock(a.end_time).localeCompare(clock(b.end_time))),
    }))
    .filter((day) => day.entries.length > 0);
}
