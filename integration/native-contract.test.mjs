import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareAdmittedRoute,prepareSampleRoute,toNativeGuidance} from './compact-route.mjs';
import {tileCover,tileIdentity} from '../inherited-gridatlas/tools/vedic/regional-core.mjs';
import {buildRoutingGraph,routeCandidate} from '../inherited-gridatlas/tools/vedic/snapshot-routing.mjs';
import * as maths from '../inherited-gridatlas/tools/satnav/vendor/9698781539e549deaa6ecaa4a2b34610c1f9fd29/vendor/grid-distance-maths/src/geodesy.mjs';
import {junctionInstructions} from '../inherited-testcode/sandbox/satnav-composed-public-walk/vendor/tools/satnav/regional/junction-instructions.mjs';
import {createWalkingProvider} from '../inherited-guidance/tools/cc001-guidance/native-guidance.mjs';
const grid={crs:'EPSG:27700',pitch:2048,origin:[0,0],representation:'complete-original-ways.v1'};
const dataset='synthetic-public-road-fixture',revision='fixture-r1';
const key=tileIdentity({dataset,revision,...grid,i:0,j:0});
const source={nodes:[{id:'1',lon:-0.1,lat:51,tags:{}},{id:'2',lon:-0.099,lat:51,tags:{}},{id:'3',lon:-0.099,lat:51.001,tags:{}},{id:'4',lon:-0.098,lat:51,tags:{}}],ways:[{id:'10',nodes:['1','2','3'],tags:{highway:'footway'}},{id:'11',nodes:['2','4'],tags:{highway:'footway'}}],relations:[]};
const xy={'1':[100,100],'2':[170,100],'3':[170,210],'4':[240,100]};
const services={tileCover,tileIdentity,buildRoutingGraph,routeCandidate,junctionInstructions,maths,project:n=>xy[n.id]};
const plan={dataset,revision,grid,required:[key],tiles:[{key,dataset,revision,state:'ready',verified:true,coverage:'complete',source}],start:'1',end:'3',requestId:17,navigationRevision:4};
const provenance={verified:true,dataset,revision,required:[key],attribution:'OpenStreetMap contributors (synthetic contract fixture)',licence:'ODbL 1.0'};
const req={mode:'walking',objective:'shortest',origin:[-0.1,51],target:[-0.099,51.001],requestId:17,revision:4};
const actual=()=>prepareAdmittedRoute(plan,services);
test('actual A05 graph result maps into pinned native provider, distinct cost and display fields',async()=>{
 const r=actual();assert.equal(r.status,'candidate',r.reason);assert.equal(r.coverage.complete,true);
 assert.equal(r.maneuvers.length,1);
 const mapped=toNativeGuidance(r,provenance);
 assert.equal(mapped.status,'candidate',mapped.reason);
 assert.equal(mapped.distanceMm,r.solverDistanceMm);assert.equal(mapped.guidanceTotalMm,r.distanceMm);
 const provider=createWalkingProvider({resolve:async()=>mapped});
 const out=await provider(req);
 assert.equal(out.eligible,true,out.reason);assert.equal(out.accessVerified,false);
 assert.equal(out.graphRevision,revision);assert.equal(out.requestId,17);assert.equal(out.revision,4);
 assert.deepEqual(out.geometry,r.geometry);assert.deepEqual(out.maneuvers,r.maneuvers);
 assert.equal(out.guidanceTotalMm-out.maneuvers[0].distanceFromStartMm,out.maneuvers[0].remainingMm);
});
test('unverified, stale, mismatched or missing source provenance rejected',async()=>{
 const r=actual();
 for(const bad of [undefined,{...provenance,verified:false},{...provenance,dataset:'other'},{...provenance,revision:'old'},{...provenance,required:[]},{...provenance,required:['other']},{...provenance,attribution:''},{...provenance,licence:''}]){
   const out=toNativeGuidance(r,bad);assert.equal(out.reason,'unverified-route-provenance');
   assert.notEqual((await createWalkingProvider({resolve:async()=>out})(req)).eligible,true);
 }
});
test('partial real-source classification and diagnostic results never become eligible',async()=>{
 const partial={...plan,tiles:[{...plan.tiles[0],coverage:'partial'}]};
 const d=prepareSampleRoute(partial,services);
 assert.equal(d.status,'diagnostic-candidate',d.reason);assert.equal(d.coverage.complete,false);
 const out=toNativeGuidance(d,provenance);
 assert.equal(out.eligible,false);
 assert.notEqual((await createWalkingProvider({resolve:async()=>out})(req)).eligible,true);
 assert.equal(prepareAdmittedRoute(partial,services).reason,'incomplete-geographic-coverage');
});
test('inherited display total and manoeuvre prefix are checked against exact segment rounding',()=>{
 const total={...services,junctionInstructions:(...args)=>{const r=junctionInstructions(...args);return {...r,totalMm:r.totalMm+1};}};
 assert.equal(prepareAdmittedRoute(plan,total).reason,'inconsistent-display-total');
 const prefix={...services,junctionInstructions:(...args)=>{const r=junctionInstructions(...args);return {...r,maneuvers:r.maneuvers.map(m=>({...m,distanceFromStartMm:m.distanceFromStartMm+1,remainingMm:m.remainingMm-1}))};}};
 assert.equal(prepareAdmittedRoute(plan,prefix).reason,'inconsistent-inherited-maneuver');
});
test('both distance authorities are positive safe integers at native conversion',()=>{
 const r=actual();
 for(const val of [NaN,Infinity,0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'10',undefined])
 for(const field of ['distanceMm','solverDistanceMm'])
   assert.equal(toNativeGuidance({...r,[field]:val},provenance).reason,'invalid-compact-distance');
});
test('no coverage inferred from candidate status and detached metadata',()=>{
 const r=actual();
 assert.equal(toNativeGuidance({...r,coverage:undefined},provenance).eligible,false);
 const mapped=toNativeGuidance(r,provenance);mapped.coverage.required.pop();
 assert.deepEqual(r.coverage.required,[key]);
 assert.equal(r.coverage.partial.length,0);
});
