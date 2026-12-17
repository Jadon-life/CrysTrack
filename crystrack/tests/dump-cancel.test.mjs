import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('cancel is scoped to authenticated owner, explicit item IDs and pending status', () => {
 const route=fs.readFileSync('src/app/api/dumps/cancel/route.ts','utf8');
 assert.match(route,/auth\.getUser\(\)/);
 assert.match(route,/if \(!user\)/);
 assert.ok(route.includes(".eq('user_id', user.id)"));
 assert.ok(route.includes(".in('id', itemIds)"));
 assert.ok(route.includes(".in('status', ['proposed', 'needs_review'])"));
 assert.match(route,/status: 'dismissed'/);
 assert.doesNotMatch(route,/dump_corrections|money_entries|dump_shadow_scores/);
 assert.match(route,/if \(error\) return NextResponse\.json/);
});
test('current review cancels only displayed items and waits for acknowledgement', () => {
 const ui=fs.readFileSync('src/components/dump/dump-box.tsx','utf8');
 assert.ok(ui.includes('await discard(reviewItems.map(item => item.id))'));
 assert.ok(ui.includes("data?.cancelled !== true"));
 assert.ok(ui.includes('removedIds.current.add(id)'));
 assert.ok(ui.includes('if (!open) void cancelReview()'));
 assert.ok(!ui.includes('Closing keeps unconfirmed items waiting'));
 const confirm=fs.readFileSync('src/db/migrations/0035_dump_filing_transaction.sql','utf8');
 assert.ok(confirm.includes('This item was cancelled and cannot be filed.'));
});
