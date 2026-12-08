import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectAdmittedEndpoint as select} from './endpoint-contract.mjs';
// Fictional fixture; injected metric for deterministic threshold tests.
const maths={distanceKm:(x,y,a,b)=>Math.hypot(x-a,y-b)};
const point=[0,0];
const graph=(nodes,edges)=>({active:new Set(nodes.map(n=>n[0])),
  sourceVertices:new Map(nodes.map(([id,lon,lat])=>[id,{lon,lat}])),edges});
const opts={maths,pointCovered:()=>true,role:'origin'};
const g=graph([['1',0,0],['2',0.02,0]],[{from:'1',to:'2'}]);
test('exact generic coordinate yields existing source node only',()=>{
  const r=select(g,point,opts);assert.equal(r.status,'candidate');
  assert.equal(r.nodeId,'1');assert.equal(r.displacementM,0);
  assert.equal(r.connector,null);assert.equal(r.accessVerified,false);
});
test('target direction uses incoming existing edge',()=>{
  assert.equal(select(g,[0.02,0],{...opts,role:'target'}).nodeId,'2');
  assert.equal(select(g,[0.02,0],opts).reason,'endpoint-direction-unavailable');
});
test('ambiguous distinct nodes fail closed even with different directions',()=>{
  const x=graph([['1',0,0],['2',0.003,0]],[{from:'1',to:'2'}]);
  assert.equal(select(x,point,opts).reason,'ambiguous-admitted-node');
});
test('greater than 3m separation is unambiguous',()=>{
  const x=graph([['1',0,0],['2',0.004,0]],[{from:'1',to:'2'}]);
  assert.equal(select(x,point,opts).nodeId,'1');
});
test('10m limit inclusive; 11m unavailable',()=>{
  assert.equal(select(g,[0,0.01],opts).nodeId,'1');
  assert.equal(select(g,[0,0.011],opts).reason,'no-nearby-admitted-node');
});
test('endpoint coordinate outside coverage fails before snap',()=>{
  assert.equal(select(g,point,{...opts,pointCovered:()=>false}).reason,'endpoint-outside-admitted-coverage');
});
test('out-of-coverage node cannot be selected',()=>{
  assert.equal(select(g,[0.001,0],{...opts,pointCovered:p=>p[0]>0}).reason,'no-nearby-admitted-node');
});
test('nearest direction-ineligible node cannot be replaced with farther node',()=>{
  const x=graph([['1',0,0],['2',0.004,0]],[{from:'2',to:'1'}]);
  assert.equal(select(x,point,opts).reason,'endpoint-direction-unavailable');
});
test('invalid coordinate and role fail',()=>{
  assert.equal(select(g,[181,0],opts).reason,'invalid-endpoint-contract');
  assert.equal(select(g,point,{...opts,role:'other'}).reason,'invalid-endpoint-contract');
});
test('invalid metric and coverage errors fail',()=>{
  assert.equal(select(g,point,{...opts,maths:{distanceKm:()=>NaN}}).reason,'invalid-endpoint-distance');
  assert.equal(select(g,point,{...opts,pointCovered:()=>{throw Error('fixture')}}).reason,'endpoint-admission-error');
});
test('coincident distinct original identities are ambiguous',()=>{
  const x=graph([['1',0,0],['2',0,0]],[{from:'1',to:'2'}]);
  assert.equal(select(x,point,opts).reason,'ambiguous-admitted-node');
});
