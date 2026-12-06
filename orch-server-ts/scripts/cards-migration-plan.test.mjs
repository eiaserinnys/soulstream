import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_V1_REFERENCE_SHA, buildMigrationPlan, loadMigrationManifest } from '../../packages/db-schema/scripts/migration-contract.mjs';
const migrations=await loadMigrationManifest();
const folder={sessions:'r',folders:'r',folderOperations:'r'};
const cards={...folder,cards:'r',cardReports:'r',cardQuestions:'r',cardsHaveFolderRequest:true,sessionsHaveCard:true};
test('a cards schema without a ledger is sent to the pinned v1 release instead of being bootstrapped',()=>{
 assert.throws(()=>buildMigrationPlan(migrations,[],cards),new RegExp(LEGACY_V1_REFERENCE_SHA));
});
test('a cards schema on the baseline ledger has nothing pending',()=>{
 const ledger=migrations.map((m,i)=>({migration_id:m.id,checksum:m.sha256,ordinal:i+1}));
 const plan=buildMigrationPlan(migrations,ledger,cards);
 assert.equal(plan.state,'current');assert.deepEqual(plan.bootstrap,[]);assert.deepEqual(plan.pending,[]);
});
test('pre-card and partial cards shapes are rejected',()=>{
 assert.throws(()=>buildMigrationPlan(migrations,[],{...folder,cards:'r'}),/ambiguous/);
 assert.throws(()=>buildMigrationPlan(migrations,[],{...cards,cardReports:null}),/ambiguous/);
});
