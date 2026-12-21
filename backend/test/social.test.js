import test from 'node:test';
import assert from 'node:assert/strict';
import {registerSocial} from '../src/social.js';
test('social router attaches authentication to every social endpoint and registers persistent models',()=>{
  const routes=[];
  const a=Object.fromEntries(['get','post','put','patch','delete'].map(method=>[method,(path,...handlers)=>routes.push({method,path,handlers})]));
  const auth=()=>{};
  const {models}=registerSocial({a,requireUser:auth,User:{},Media:{},Listing:{},Event:{},publicUser:()=>({})});
  const expected=['/profiles/:id','/profile','/people','/profiles/:id/:direction','/follow/:id','/posts','/posts/:id','/posts/:id/like','/posts/:id/comments','/stories','/stories/:id','/messages','/messages/:id','/messages/:id/read','/activity','/activity/read'];
  for(const path of expected)assert.ok(routes.some(r=>r.path===path),path);
  for(const r of routes)assert.equal(r.handlers[0],auth,r.method+' '+r.path);
  assert.equal(models.length,6);
  const follow=models.find(m=>m.modelName==='Follow');
  assert.ok(follow.schema.indexes().some(([i,o])=>i.follower===1&&i.following===1&&o.unique===true));
  const story=models.find(m=>m.modelName==='Story');
  assert.ok(story.schema.indexes().some(([i,o])=>i.expiresAt===1&&o.expireAfterSeconds===0));
});
