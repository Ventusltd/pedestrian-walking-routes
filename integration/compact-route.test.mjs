import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareAdmittedRoute,prepareSampleRoute,restrictGraphToCoverage} from './compact-route.mjs';
import {tileCover,tileIdentity} from '../inherited-gridatlas/tools/vedic/regional-core.mjs';
import {buildRoutingGraph,routeCandidate} from '../inherited-gridatlas/tools/vedic/snapshot-routing.mjs';
import * as maths from '../inherited-gridatlas/tools/satnav/vendor/9698781539e549deaa6ecaa4a2b34610c1f9fd29/vendor/grid-distance-maths/src/geodesy.mjs';
import {junctionInstructions} from '../inherited-testcode/sandbox/satnav-composed-public-walk/vendor/tools/satnav/regional/junction-instructions.mjs';
const grid={crs:'EPSG:27700',pitch:2048,origin:[0,0],representation:'complete-original-ways.v1'};
const dataset='roads',revision='fixture';
const key=(i,j)=>tileIdentity({dataset,revision,...grid,i,j});
const n=(id,lon,lat=51)=>({id,lon,lat,tags:{}});
const w=(id,nodes)=>({id,nodes,tags:{highway:'footway'}});
const a=n('1',-0.1),b=n('2',-0.099),c=n('3',-0.098),d=n('4',-0.099,51.001);
const xy={'1':[100,100],'2':[2200,100],'3':[400,100],'4':[300,300]};
const services={tileCover,tileIdentity,buildRoutingGraph,routeCandidate,junctionInstructions,maths,project:n=>xy[n.id]};
const src={nodes:[a,b,c,d],ways:[w('10',['1','2','3']),w('11',['1','4','3'])],relations:[]};
const tile=(i,j,source=src,coverage='complete')=>({key:key(i,j),dataset,revision,state:'ready',verified:true,coverage,source});
const request=(tiles=[tile(0,0)],extra={})=>({dataset,revision,grid,required:tiles.map(t=>t.key),tiles,start:'1',end:'3',requestId:8,navigationRevision:12,...extra});
test('outside-cell full-way shortcut is removed before solver',()=>{
  const original=buildRoutingGraph(src,'walking'),r=routeCandidate(original,'1','3','shortest');
  assert.equal(r.status,'candidate');assert.ok(r.edges.every(e=>e.startsWith('10:')));
  const result=prepareAdmittedRoute(request(),services);
  assert.equal(result.status,'candidate',result.reason);assert.equal(result.eligible,true);
  assert.ok(result.edgeIds.every(e=>e.startsWith('11:')));
  assert.equal(result.metrics.excludedEdges,4);
  assert.equal(result.requestId,8);assert.equal(result.revision,12);
  assert.equal(result.geometry.coordinates.length,3);assert.equal(result.accessVerified,false);
});
test('both admitted cells permit the inherited shortest alternative',()=>{
  const result=prepareAdmittedRoute(request([tile(0,0),tile(1,0)]),services);
  assert.equal(result.status,'candidate',result.reason);assert.ok(result.edgeIds.every(e=>e.startsWith('10:')));
  assert.equal(result.metrics.excludedEdges,0);
});
test('all route distance and maneuver remaining values share one display basis',()=>{
  const result=prepareAdmittedRoute(request([tile(0,0),tile(1,0)]),services);
  assert.ok(result.distanceMm>0);assert.ok(result.solverDistanceMm>0);
  assert.equal(result.distanceBasis,'inherited-junction-geodesy');
  for(const m of result.maneuvers)assert.equal(m.remainingMm,result.distanceMm-m.distanceFromStartMm);
  assert.equal(result.geometry.coordinates.length,result.edgeIds.length+1);
  assert.doesNotThrow(()=>JSON.stringify(result));
  for(const field of ['source','graph','vertices','adj','lease','release'])assert.equal(Object.hasOwn(result,field),false);
});
test('out-of-coverage intermediate cells cannot be skipped by endpoint membership',()=>{
  const long={...services,project:n=>n.id==='1'?[100,100]:n.id==='3'?[4200,100]:xy[n.id]};
  const s={nodes:[a,c],ways:[w('10',['1','3'])],relations:[]};
  const missing=prepareAdmittedRoute(request([tile(0,0,s),tile(2,0,s)]),long);
  assert.equal(missing.status,'unavailable');
  const complete=prepareAdmittedRoute(request([tile(0,0,s),tile(1,0,s),tile(2,0,s)]),long);
  assert.equal(complete.status,'candidate',complete.reason);
});
test('closed physical boundary requires both touching cells',()=>{
  const boundary={...services,project:n=>[2048,n.id==='1'?100:300]};
  const s={nodes:[a,c],ways:[w('10',['1','3'])],relations:[]};
  assert.equal(prepareAdmittedRoute(request([tile(0,0,s)]),boundary).status,'unavailable');
  assert.equal(prepareAdmittedRoute(request([tile(0,0,s),tile(1,0,s)]),boundary).status,'candidate');
});
test('partial source cannot yield production eligible route',()=>{
  const req=request([tile(0,0,src,'partial')]);
  assert.equal(prepareAdmittedRoute(req,services).reason,'incomplete-geographic-coverage');
  const diagnostic=prepareSampleRoute(req,services);
  assert.equal(diagnostic.status,'diagnostic-candidate',diagnostic.reason);assert.equal(diagnostic.eligible,false);
});
test('canonical key mismatch, missing projection, unsupported physical grid',()=>{
  const req=request([{...tile(0,0),key:'alias'}]);
  assert.equal(prepareAdmittedRoute(req,services).reason,'route-adapter-rejected');
  assert.match(prepareAdmittedRoute(request(),{...services,project:null}).detail,/missing inherited service project/);
  assert.match(prepareAdmittedRoute(request(undefined,{grid:{...grid,pitch:1000}}),services).detail,/unsupported physical/);
  assert.match(prepareAdmittedRoute(request(),{...services,project:()=>[NaN,100]}).detail,/invalid projected/);
});
test('cancellation and route budgets fail closed',()=>{
  const controller=new AbortController();controller.abort();
  assert.equal(prepareAdmittedRoute(request(undefined,{signal:controller.signal}),services).reason,'cancelled');
  assert.equal(prepareAdmittedRoute(request(undefined,{maxRouteEdges:0}),services).reason,'invalid-route-budget');
  assert.equal(prepareAdmittedRoute(request(undefined,{maxRouteEdges:1}),services).reason,'empty-or-over-budget-route');
  assert.equal(prepareAdmittedRoute(request(undefined,{maxStates:1}),services).reason,'state-budget');
});
test('inconsistent solver cost or edge order cannot be published',()=>{
  const wrongCost={...services,routeCandidate:(...args)=>({...routeCandidate(...args),distanceMm:1})};
  assert.equal(prepareAdmittedRoute(request(),wrongCost).reason,'route-endpoint-or-cost-mismatch');
  const wrongChain={...services,routeCandidate:(...args)=>{const r=routeCandidate(...args);return {...r,edges:[...r.edges].reverse()};}};
  assert.equal(prepareAdmittedRoute(request(),wrongChain).reason,'invalid-inherited-edge-chain');
});
test('inconsistent inherited maneuver payload cannot leak into native controller',()=>{
  const bad={...services,junctionInstructions:(...args)=>{const r=junctionInstructions(...args);return {...r,maneuvers:[{index:1,node:'4',instruction:'Turn left',distanceFromStartMm:20,remainingMm:99}]};}};
  assert.equal(prepareAdmittedRoute(request(),bad).reason,'inconsistent-inherited-maneuver');
});
test('coverage filter retains original directional restrictions',()=>{
  const graph=buildRoutingGraph(src,'walking');
  const {graph:view,excluded}=restrictGraphToCoverage(graph,(a,b)=>a.id!=='2'&&b.id!=='2');
  assert.equal(excluded,4);assert.equal(view.edges.length,4);
  for(const edge of view.edges)assert.ok(edge.from!=='2'&&edge.to!=='2');
  assert.equal(view.turnAllowed('10:1:1','10:2:1'),false);
});

test('original near-reversal detour remains explicitly unsupported by inherited instructions',()=>{
  const reversed={...src,nodes:[a,b,c,n('4',-0.1,51.01)]};
  const result=prepareAdmittedRoute(request([tile(0,0,reversed)]),services);
  assert.equal(result.reason,'inherited-maneuver-unavailable');
  assert.equal(result.detail,'unsupported reversal');
});
