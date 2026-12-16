import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readFileSync,
} from 'node:fs';
import {
  join,
} from 'node:path';

const root = process.cwd();

function read(path) {
  return readFileSync(
    join(root, path),
    'utf8',
  );
}

test('Calendar retains the approved six rows, with real civil dates and dot categories',()=>{
 const calendar=read('src/app/calendar/page.tsx');
 assert.match(calendar,/const cellCount = 42/);
 assert.match(calendar,/\{ length: cellCount \}/);
 assert.match(calendar,/first\.getDate\(\) - first\.getDay\(\)/);
 assert.match(calendar,/calendar-dots/);
 assert.match(calendar,/events\.assignments\.some/);
 assert.match(calendar,/events\.tasks\.some/);
 assert.doesNotMatch(calendar,/proto-density/);
});

test(
  'routine intelligence includes timezone-aligned current-day state',
  () => {
    const context = read(
      'src/lib/ai/context.ts',
    );

    assert.match(
      context,
      /dateStateInTimezone/,
    );

    assert.match(
      context,
      /current_day:/,
    );

    assert.match(
      context,
      /scheduled: scheduledToday/,
    );

    assert.match(
      context,
      /status: todayStatus/,
    );

    assert.match(
      context,
      /current_date:\s*current\.dateKey/,
    );

    assert.match(
      context,
      /as_of_date:\s*current\.dateKey/,
    );
  },
);

test('task intelligence reads cache after activity; only explicit authorized refresh generates', () => {
  const route=read('src/app/api/ai/domain/[domain]/route.ts');
  const card=read('src/components/ai/domain-insight-card.tsx');
  const authority=read('src/db/migrations/0022_ai_privacy_consent.sql');
  assert.match(card,/const changed\s*=\s*\(\)\s*=>\s*void refresh\(false\)/);
  assert.match(card,/method:\s*generate \? 'POST' : 'GET'/);
  assert.match(card,/refresh\(true\)/);
  assert.match(route,/beginAi/);assert.match(route,/finishAi/);
  assert.match(authority,/ON CONFLICT\(user_id,domain,data_fingerprint\)/);
  assert.match(route,/currentSnapshot/);
  assert.match(read('src/lib/ai/intelligence.ts'),/tasks\.today and each routine's current_day are the authoritative current state/);
});

test(
  'Approved six-row September 2026 grid retains adjacent civil dates',
  () => {
    function grid(
      year,
      month,
    ) {
      const first =
        new Date(
          year,
          month,
          1,
        );

      const last =
        new Date(
          year,
          month + 1,
          0,
        );

      const start =
        new Date(first);

      start.setDate(
        first.getDate() -
          first.getDay(),
      );

      const cellCount = 42;

      return Array.from(
        {
          length:
            cellCount,
        },
        (_, index) => {
          const date =
            new Date(start);

          date.setDate(
            start.getDate() +
              index,
          );

          return date;
        },
      );
    }

    const september =
      grid(2026, 8);

    assert.equal(
      september.length,
      42,
    );

    const last =
      september[
        september.length - 1
      ];

    assert.equal(
      last.getFullYear(),
      2026,
    );

    assert.equal(
      last.getMonth(),
      9,
    );

    assert.equal(
      last.getDate(),
      10,
    );

    const sep30 =
      september.find(
        (date) =>
          date.getFullYear() ===
            2026 &&
          date.getMonth() === 8 &&
          date.getDate() === 30,
      );

    assert.ok(sep30);

    assert.equal(
      sep30.getDay(),
      3,
    );
  },
);
