import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('cancel is scoped to authenticated owner, explicit item IDs and pending status', () => {
 const route=fs.readFileSync('src/app/api/dumps/cancel/route.ts','utf8');
 assert.match(route,/auth\.getUser\(\)/);
 assert.match(route,/if \(!user\)/);
 const migration=fs.readFileSync('src/db/migrations/0037_dump_owner_and_lifecycle.sql','utf8');
 const cancel=migration.split('CREATE FUNCTION public.dump_items_cancel')[1];
 assert.match(route,/rpc\('dump_items_cancel', \{ p_ids: itemIds }\)/);
 assert.match(cancel,/WHERE user_id = owner_id AND id = ANY\(p_ids\)/);
 assert.match(cancel,/ORDER BY id FOR UPDATE/);
 assert.match(cancel,/SET status = 'dismissed'.*\n.*status IN \('proposed','needs_review'\)/);
 assert.match(cancel,/status = 'confirmed'.*\n.*PT409/);
 assert.doesNotMatch(cancel,/dump_corrections|money_entries|dump_shadow_scores/);
 assert.match(route,/if \(error\) return NextResponse\.json/);
});
test('current review cancels only displayed items and waits for acknowledgement', () => {
 const ui=fs.readFileSync('src/components/dump/dump-box.tsx','utf8');
 assert.ok(ui.includes('await discard(reviewItems.map(item => item.id))'));
 assert.ok(ui.includes("data?.cancelled !== true"));
 assert.ok(ui.includes('removedIds.current.add(id)'));
 assert.ok(ui.includes('if (!open && !actionLock.current) setSheetOpen(false)'));
 assert.ok(!ui.includes('Closing keeps unconfirmed items waiting'));
 const confirm=fs.readFileSync('src/db/migrations/0041_dump_confirmation_semantics.sql','utf8');
 assert.ok(confirm.includes('This item was cancelled and cannot be filed.'));
});
