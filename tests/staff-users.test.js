import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/staff/users.js';

test('rejects staff account creation without an authenticated admin session', async () => {
  const response = await onRequestPost({
    request: new Request('https://kishindo-guests.pages.dev/api/staff/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kishindo-guests.pages.dev'
      },
      body: JSON.stringify({
        name: 'New Staff',
        email: 'new.staff@example.com',
        password: 'a-long-test-password',
        role: 'anchor'
      })
    }),
    env: {
      SUPABASE_URL: 'https://test-project.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
    }
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: 'A valid staff session is required.'
  });
});

test('rejects staff account creation by an anchor', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({
        id: 'anchor-id',
        email: 'anchor@example.com',
        app_metadata: {},
        user_metadata: {},
        aud: 'authenticated',
        created_at: new Date().toISOString()
      });
    }
    if (url.pathname === '/rest/v1/staff_users') {
      return Response.json({
        id: 'anchor-id',
        email: 'anchor@example.com',
        name: 'Anchor',
        role: 'anchor'
      });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  try {
    const response = await onRequestPost({
      request: new Request('https://kishindo-guests.pages.dev/api/staff/users', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
          Origin: 'https://kishindo-guests.pages.dev'
        },
        body: JSON.stringify({
          name: 'New Staff',
          email: 'new.staff@example.com',
          password: 'a-long-test-password',
          role: 'anchor'
        })
      }),
      env: {
        SUPABASE_URL: 'https://test-project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
      }
    });

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      error: 'Administrator access is required.'
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

const testStaff = {name:'Example Team Member',email:'member@example.com',password:'example-password',role:'anchor'};
const testEnv = {SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key'};
function staffRequest(body) {
  return new Request('https://kishindo-guests.pages.dev/api/staff/users',{
    method:'POST',headers:{Authorization:'Bearer test-token','Content-Type':'application/json',Origin:'https://kishindo-guests.pages.dev'},
    body:JSON.stringify(body)
  });
}
async function withAdminMock(options, fn) {
  const originalFetch=globalThis.fetch;
  const calls=[];
  globalThis.fetch=async(input,init={})=>{
    const url=new URL(input),method=init.method||'GET';
    calls.push([method,url.pathname]);
    if(url.pathname==='/auth/v1/user') return Response.json({id:'admin-id',email:'admin@example.com',aud:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-01-01'});
    if(url.pathname==='/rest/v1/staff_users' && method==='GET') {
      if(url.searchParams.get('id')) return Response.json({id:'admin-id',email:'admin@example.com',name:'Admin',role:'admin'});
      return Response.json(options.existing||null);
    }
    if(url.pathname==='/auth/v1/admin/users' && method==='POST') {
      if(options.duplicateAuth) return Response.json({code:'email_exists',msg:'User already registered'},{status:422});
      return Response.json({id:'11111111-1111-4111-8111-111111111111',email:testStaff.email,aud:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-01-01'},{status:200});
    }
    if(url.pathname==='/rest/v1/staff_users' && method==='POST') {
      if(options.insertFailure) return Response.json({code:'42501',message:'permission denied'},{status:403});
      const body=JSON.parse(init.body);
      return Response.json({...body,created_at:'2026-01-01'},{status:201});
    }
    if(url.pathname==='/auth/v1/admin/users/11111111-1111-4111-8111-111111111111' && method==='GET') return Response.json({id:'11111111-1111-4111-8111-111111111111', email:testStaff.email});
    if(url.pathname==='/auth/v1/admin/users/11111111-1111-4111-8111-111111111111' && method==='DELETE') return Response.json({});
    throw new Error(`Unexpected test request: ${method} ${url.pathname}`);
  };
  try {await fn(calls);} finally {globalThis.fetch=originalFetch;}
}

test('authorized administrator creates a login and matching staff role',async()=>{
  await withAdminMock({},async calls=>{
    const response=await onRequestPost({request:staffRequest(testStaff),env:testEnv});
    assert.equal(response.status,201);
    const result=await response.json();
    assert.equal(result.staffUser.email,testStaff.email);
    assert.equal(result.staffUser.role,'anchor');
    assert.equal(result.staffUser.id,'11111111-1111-4111-8111-111111111111');
    assert.ok(!JSON.stringify(result).includes(testStaff.password));
    assert.ok(calls.some(([method,path])=>method==='POST'&&path==='/auth/v1/admin/users'));
  });
});

test('server rejects short team passwords with specific error',async()=>{
  await withAdminMock({},async calls=>{
    const response=await onRequestPost({request:staffRequest({...testStaff,password:'short12'}),env:testEnv});
    assert.equal(response.status,400);
    assert.match((await response.json()).error,/at least 8 characters/);
    assert.ok(!calls.some(([method])=>method==='POST'));
  });
});

test('server refuses to overwrite an existing team account without explicit approval',async()=>{
  await withAdminMock({existing:{id:'11111111-1111-4111-8111-111111111111',email:testStaff.email}},async calls=>{
    const response=await onRequestPost({request:staffRequest(testStaff),env:testEnv});
    assert.equal(response.status,409);
    assert.match((await response.json()).error,/already exists/);
    assert.ok(!calls.some(([method])=>['POST','PUT','PATCH'].includes(method)));
  });
});

test('existing authentication email without team profile produces specific error',async()=>{
  await withAdminMock({duplicateAuth:true},async()=>{
    const response=await onRequestPost({request:staffRequest(testStaff),env:testEnv});
    assert.equal(response.status,400);
    assert.match((await response.json()).error,/authentication account already exists/);
  });
});

test('profile creation failure rolls back new authentication account and returns staff-specific error',async()=>{
  await withAdminMock({insertFailure:true},async calls=>{
    const response=await onRequestPost({request:staffRequest(testStaff),env:testEnv});
    assert.equal(response.status,500);
    assert.match((await response.json()).error,/Creation was rolled back/);
    assert.ok(calls.some(([method,path])=>method==='DELETE'&&path.endsWith('11111111-1111-4111-8111-111111111111')), JSON.stringify(calls));
  });
});
