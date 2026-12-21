import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('notification runtime permissions are narrowly scoped and repair snapshots are private', () => {
  const sql = fs.readFileSync('src/db/migrations/0033_notification_runtime_permissions.sql', 'utf8');
  assert.match(sql, /GRANT SELECT \\(user_id, routine_key, day_key, status\\)\\s+ON TABLE public\\.daily_routine_records TO service_role/i);
  assert.match(sql, /GRANT SELECT \\(user_id, day, timetable_id, attended\\)\\s+ON TABLE public\\.class_attendance TO service_role/i);
  for (const table of ['repair_backup_task_occurrences_20260818', 'repair_backup_task_schedules_20260818']) {
    assert.match(sql, new RegExp('REVOKE ALL PRIVILEGES ON TABLE public\\.' + table + '[\\s\\S]*?FROM PUBLIC, anon, authenticated', 'i'));
    assert.match(sql, new RegExp('ALTER TABLE public\\.' + table + ' ENABLE ROW LEVEL SECURITY', 'i'));
  }
  assert.doesNotMatch(sql, /\\b(DROP|DELETE|TRUNCATE|UPDATE|INSERT)\\b/i);
});
