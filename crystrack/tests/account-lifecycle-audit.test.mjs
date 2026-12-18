import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inventory, lifecycleInventorySQL } from '../scripts/audit-account-lifecycle-local.mjs';

test('account lifecycle inventory rejects caller-controlled targets before querying', () => {
  let called = false;
  assert.throws(() => inventory(['--db-url', 'https://example.invalid'], () => { called = true; }), /No arguments accepted/);
  assert.equal(called, false);
});

test('account lifecycle inventory validates restrictive counts without accessing records', () => {
  const fixture = {
    postgresVersion: '15.synthetic',
    directAuthForeignKeys: [{ delete_action: 'CASCADE' }, { delete_action: 'RESTRICT' }],
    restrictiveAuthForeignKeys: 1,
    ownerColumnCandidates: [{ table_name: 'example', direct_auth_fk: false }],
    storageBucketCounts: { total: 1, private: 1 },
  };
  assert.deepEqual(inventory([], sql => {
    assert.equal(sql, lifecycleInventorySQL);
    assert.match(sql, /^BEGIN READ ONLY;/);
    assert.match(sql, /pg_constraint/);
    assert.match(sql, /COMMIT;$/);
    return JSON.stringify(fixture);
  }), fixture);
  assert.throws(() => inventory([], () => JSON.stringify({ ...fixture, restrictiveAuthForeignKeys: 2 })));
});
