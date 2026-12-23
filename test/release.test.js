import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { exchangeRate, summarizeCosts, configuredProviders, changeInferencePolicy, validateModel, childEnvironment } from '../src/index.js';
import { createAccountLifecycle, createNodeRegistry } from '../src/engine-layers.js';
import { wireLocal } from '../src/harness-provision.js';
import { setupProvider } from '../src/provider-onboarding.js';
import { totalCost } from '../showcase/engine-cost.js';

test('ECB rate survives restart and stale offline reads, totals round once', async t => {
  const dir = await mkdtemp('fx-');
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = dir + '/fx-rate-cache.json';
  const fetcher = async () => new Response("<Cube currency='USD' rate='1.1'/><Cube currency='INR' rate='99'/>");
  const item = { state:'active', cost:{monthly:36, currency:'INR'} };
  const result = await summarizeCosts({agents:[item,item],nodes:[item,item]}, {file,fetcher,now:()=>1});
  assert.equal(result.sections.agents.usd,1);
  assert.equal(result.totals.usd,2);
  assert.equal(Math.round(await exchangeRate({file,fetcher:async()=>{throw Error()}})),90);
  for (const cost of [{monthly:-1},{share:101},{share:-1},{currency:'?'}]) assert.throws(()=>totalCost([{...item,cost}]));
});
test('policy controls discovery, children, model access and gateway changes', () => {
  const env = {OPENROUTER_API_KEY:'sample',GROQ_API_KEY:'sample'};
  const change = (action,state,id='openrouter') => changeInferencePolicy(env,{action,state,id});
  change('add','reserve');
  assert.deepEqual(configuredProviders(env).map(p=>p.id),['groq','openrouter']);
  change('update','off');
  assert.equal(childEnvironment(env).OPENROUTER_API_KEY,undefined);
  assert.equal(configuredProviders(env).length,1);
  assert.throws(()=>validateModel(env,'openrouter','model',{fast:'model'}),/Disabled/);
  change('remove',undefined,'vercel_gateway');
  assert.deepEqual(JSON.parse(env.GATEWAY_POLICY),{openrouter:'off',vercel_gateway:'off'});
  assert.throws(()=>change('add','invalid'));
  assert.throws(()=>change('add','active','unknown'));
});
test('locked accounts reject every lifecycle mutation', () => {
  for (const flag of ['owner_locked','ownerLocked']) for (const fn of ["setAccountState","expireAccount","reactivateAccount","updateAccountMeta"])
    assert.throws(()=>createAccountLifecycle([{id:"a",[flag]:true}])[fn]("a","active"),/owner_locked/);
});
test('online desktop sync and custom locked agent without cost', async () => {
  let saved;
  const result = await wireLocal('demo',{}, {apply:true,node:{role:'desktop',online:true,id:'desk'},syncDevice:id=>saved=id});
  assert.equal(result.status,'sync_triggered');
  assert.equal(saved,'desk');
  await setupProvider('agent',{custom:true,id:'sample',apply:true,state:'locked',saveAgent:row=>saved=row});
  assert.equal(saved.state,'locked');
});
test('bootstrap failure leaves secondary stoppable', async () => {
  const registry = createNodeRegistry();
  const {id} = registry.addSecondary();
  await assert.rejects(registry.bootstrap(id,async()=>{throw Error('offline')}));
  assert.equal(registry.get(id).status,'failed');
  assert.equal((await registry.stop(id,async()=>{})).status,'off');
});
