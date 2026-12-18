import assert from 'node:assert/strict';
import { isDesignatedRegistryEditor as allowed } from '../src/services/project/ProjectRegistryPolicy';

const env={LMS_SITETALENT_MASTER_CATALOG_ENABLED:'true', LMS_SITETALENT_OWNER_UIDS:'test-md'};
const md={uid:'test-md',id:'test-md',roleCode:'MD',isActive:true};
assert.equal(allowed(md,env),true);
assert.equal(allowed(md,{}),false);
assert.equal(allowed({...md,id:'other-profile'},env),false);
assert.equal(allowed({...md,uid:'unapproved',id:'unapproved'},env),false);
assert.equal(allowed({...md,isActive:false},env),false);
assert.equal(allowed({...md,roleCode:'FM'},env),false);
assert.equal(allowed(undefined,env),false);
console.log('PASS designated active MD editor only in master mode with exact UID binding');
