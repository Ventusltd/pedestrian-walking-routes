import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {stitchAdmitted,routeAdmitted,inspectSampleRoute} from './admitted-topology.mjs';
import {prepareSampleRoute,prepareAdmittedRoute} from './compact-route.mjs';
import {buildRoutingGraph,routeCandidate} from '../inherited-gridatlas/tools/vedic/snapshot-routing.mjs';
import {tileCover,tileIdentity} from '../inherited-gridatlas/tools/vedic/regional-core.mjs';
import * as maths from '../inherited-gridatlas/tools/satnav/vendor/9698781539e549deaa6ecaa4a2b34610c1f9fd29/vendor/grid-distance-maths/src/geodesy.mjs';
import {junctionInstructions} from '../inherited-testcode/sandbox/satnav-composed-public-walk/vendor/tools/satnav/regional/junction-instructions.mjs';
const raw=readFileSync(process.env.OXFORD_SOURCE);
const hash=createHash('sha256').update(raw).digest('hex');
assert.equal(hash,'50372236298639e6f1d35c9059c755716614b5ddcfa4bd177837514e689ed7d6');
const source=JSON.parse(raw);
const projected=JSON.parse(readFileSync(process.env.OXFORD_PROJECTED,'utf8'));
const dataset='archived-oxford',revision=hash,crs='EPSG:27700',pitch=2048,origin=[0,0];
const engine={buildRoutingGraph,routeCandidate};
const ids=['12015298480','12201361494'];
const report={classification:'historical real-road diagnostic only, NOT complete coverage or live navigation',sourceSha256:hash,sourceBytes:raw.length,counts:Object.fromEntries(Object.entries(source).map(([k,v])=>[k,v.length]))};
const nodes=new Map(source.nodes.map(n=>[n.id,n]));
const parts=new Map();
const key=cell=>tileIdentity({dataset,revision,crs,pitch,origin,i:cell.i,j:cell.j,representation:'diagnostic-complete-way-json'});
const get=cell=>{
  const k=key(cell);
  if(!parts.has(k))parts.set(k,{key:k,dataset,revision,state:'ready',verified:true,coverage:'partial',source:{nodes:new Map(),ways:new Map(),relations:new Map()}});
  return parts.get(k);
};
const point=id=>{const p=projected[id];assert.ok(p,'missing projected original node '+id);return p;};
// Diagnostic simulation only. A03 owns production assignment and independent coverage.
for(const n of source.nodes)for(const cell of tileCover([point(n.id)],{pitch,origin}))get(cell).source.nodes.set(n.id,n);
for(const w of source.ways){
  const cells=tileCover(w.nodes.map(point),{pitch,origin});
  assert.ok(cells.length,'way must intersect physical cell');
  for(const cell of cells){
    const p=get(cell);p.source.ways.set(w.id,w);
    for(const id of w.nodes)p.source.nodes.set(id,nodes.get(id));
  }
}
// Retain the whole archived relation inventory once for all-admitted diagnostic.
// No relation completeness or production placement claim; missing walking-relevant
// members must still be rejected by inherited checks and the stitcher.
const first=parts.values().next().value;
for(const r of source.relations)first.source.relations.set(r.id,r);
const tiles=[...parts.values()].map(p=>({...p,source:Object.fromEntries(Object.entries(p.source).map(([k,v])=>[k,[...v.values()]]))}));
const required=tiles.map(t=>t.key);
const request={dataset,revision,required,tiles,start:ids[0],end:ids[1]};
const complete=buildRoutingGraph(source,'walking');
const baseline=routeCandidate(complete,...ids,'shortest');
test('archived exact source identity and original endpoints are retained',()=>{
  assert.deepEqual(report.counts,{nodes:1166,relations:32,ways:131});
  assert.ok(ids.every(id=>nodes.has(id)));
  assert.equal(baseline.status,'candidate',baseline.reason);
  assert.ok(baseline.distanceMm>100000);
});
test('actual physical grid selection, no arbitrary five-by-five subdivision',()=>{
  assert.ok(tiles.length>0&&tiles.length<=16,'historical full sample exceeds inherited tile budget');
  const bytes=tiles.reduce((s,t)=>s+Buffer.byteLength(JSON.stringify(t.source)),0);
  assert.ok(bytes<=24*1024*1024,'diagnostic JSON exceeds provisional raw budget');
  report.tileCount=tiles.length;report.tileKeys=required;report.diagnosticJsonBytes=bytes;
  report.duplicatedRecordCounts=Object.fromEntries(['nodes','ways','relations'].map(k=>[k,tiles.reduce((s,t)=>s+t.source[k].length,0)-source[k].length]));
  assert.ok(required.every(k=>JSON.parse(k)[5]===2048));
});
test('historical partial sample cannot yield navigable route',()=>{
  assert.equal(routeAdmitted(request,engine).reason,'incomplete-geographic-coverage');
  assert.equal(stitchAdmitted(request).reason,'incomplete-geographic-coverage');
});
test('same original route across reconstructed real physical partitions',()=>{
  const before=process.memoryUsage();
  const start=performance.now();
  const stitched=stitchAdmitted(request,{diagnostic:true});
  assert.equal(stitched.status,'ready',stitched.reason);
  for(const kind of ['nodes','ways','relations'])assert.equal(stitched.source[kind].length,source[kind].length);
  const graph=buildRoutingGraph(stitched.source,'walking');
  const result=inspectSampleRoute(request,engine);
  assert.equal(result.status,'diagnostic-candidate',result.reason);
  assert.equal(result.distanceMm,baseline.distanceMm);
  assert.deepEqual(result.edges,baseline.edges);
  const elapsed=performance.now()-start;
  const after=process.memoryUsage();
  report.route={from:ids[0],to:ids[1],distanceMm:result.distanceMm,edges:result.edges.length,expanded:result.expanded,graphEdges:graph.edges.length,activeNodes:graph.active.size,quarantined:graph.quarantined.size,topologyIssues:graph.issues.length,elapsedMs:elapsed};
  report.nodeProcessMemory={before,after,classification:'Node process observations, not browser or per-graph allocation; no GC normalization'};
  assert.equal(graph.issues.length,0);
  const turn=junctionInstructions(graph,result.edges,maths);
  assert.equal(turn.status,'candidate',turn.reason);
  assert.ok(turn.maneuvers.some(m=>m.instruction==='Turn left'),'original left instruction missing');
  assert.ok(turn.maneuvers.some(m=>m.instruction==='Turn right'),'original right instruction missing');
  report.maneuvers=turn.maneuvers;report.maneuverDistanceMm=turn.totalMm;
});
test('withhold a physical tile or mutate revision; diagnostic fails closed',()=>{
  assert.equal(inspectSampleRoute({...request,tiles:tiles.slice(1)},engine).reason,'incomplete-admission');
  assert.equal(inspectSampleRoute({...request,tiles:[{...tiles[0],revision:'different'},...tiles.slice(1)]},engine).reason,'revision-mismatch');
});
test('compact inherited real-road result uses one display distance and no graph references',()=>{
  const plan={...request,grid:{crs,pitch,origin,representation:'diagnostic-complete-way-json'},requestId:79,navigationRevision:2};
  const services={...engine,tileCover,tileIdentity,junctionInstructions,maths,project:n=>point(n.id)};
  assert.equal(prepareAdmittedRoute(plan,services).reason,'incomplete-geographic-coverage');
  const result=prepareSampleRoute(plan,services);
  assert.equal(result.status,'diagnostic-candidate',result.detail??result.reason);
  assert.equal(result.eligible,false);
  assert.equal(result.solverDistanceMm,report.route.distanceMm);
  assert.equal(result.distanceMm,report.maneuverDistanceMm);
  assert.deepEqual(result.maneuvers,report.maneuvers);
  assert.equal(result.geometry.coordinates.length,report.route.edges+1);
  assert.equal(result.metrics.excludedEdges,0);
  report.compact={solverDistanceMm:result.solverDistanceMm,displayDistanceMm:result.distanceMm,maneuvers:result.maneuvers.length,geometryPoints:result.geometry.coordinates.length,jsonBytes:Buffer.byteLength(JSON.stringify(result)),eligible:result.eligible};
});
test('record exact diagnostic measurements for CI review',()=>{
  writeFileSync('oxford-diagnostic.json',JSON.stringify(report,null,2)+'\n');
  console.log('A05_OXFORD_DIAGNOSTIC '+JSON.stringify(report));
});
