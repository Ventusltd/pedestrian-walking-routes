import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {stitchAdmitted,routeAdmitted} from './admitted-topology.mjs';
import {decodeVerifiedRows} from './decoded-rows.mjs';
import {prepareAdmittedRoute,prepareSampleRoute,restrictGraphToCoverage} from './compact-route.mjs';
import {buildRoutingGraph,routeCandidate,weakComponents} from '../inherited-gridatlas/tools/vedic/snapshot-routing.mjs';
import {tileCover,tileIdentity} from '../inherited-gridatlas/tools/vedic/regional-core.mjs';
import * as maths from '../inherited-gridatlas/tools/satnav/vendor/9698781539e549deaa6ecaa4a2b34610c1f9fd29/vendor/grid-distance-maths/src/geodesy.mjs';
import {junctionInstructions} from '../inherited-testcode/sandbox/satnav-composed-public-walk/vendor/tools/satnav/regional/junction-instructions.mjs';
const dir=process.env.LONDON_CANDIDATE;
const read=name=>JSON.parse(readFileSync(join(dir,name),'utf8'));
const manifest=read('manifest.json'),source=read('topology.json'),projected=read('projected.json'),proof=read('proof.json');
const sha=name=>createHash('sha256').update(readFileSync(join(dir,name))).digest('hex');
const grid={crs:manifest.crs,pitch:manifest.pitch_m,origin:manifest.origin,representation:manifest.representation};
const {dataset,revision}=manifest;
const key=tileIdentity({dataset,revision,...grid,i:252,j:88});
const tile={key,dataset,revision,state:'ready',coverage:'partial',verified:true,source};
const request={dataset,revision,grid,required:[key],tiles:[tile]};
const services={buildRoutingGraph,routeCandidate,tileCover,tileIdentity,junctionInstructions,maths,project:n=>projected[n.id]};
const report={source:proof,classification:'NON-NAVIGABLE partial real London candidate diagnostic'};
test('independent archive pins, exact source counts and role partition',()=>{
  for(const [name,digest] of Object.entries(proof.pins))assert.equal(sha(name),digest);
  assert.deepEqual(proof.counts,{nodes:5682,ways:1577,relations:9});
  assert.equal(manifest.coverage,'partial-source-candidate-not-complete');
  const primary=new Set(manifest.primary_way_ids),deps=new Set(manifest.dependency_way_ids);
  assert.equal(primary.size,1572);assert.equal(deps.size,5);
  for(const id of deps)assert.equal(primary.has(id),false);
  assert.equal(new Set([...primary,...deps]).size,source.ways.length);
});
test('exact decoded Parquet rows agree with the original source when readback requested',()=>{
  if(process.env.REQUIRE_PARQUET==='1')assert.equal(proof.parquetReadback,true);
  if(proof.parquetReadback){
    const rows=read('rows.json');
    const decoded=decodeVerifiedRows({receipt:manifest,key,coverage:'partial',verified:true,rows});
    assert.equal(decoded.status,'ready',decoded.detail);
    for(const k of ['nodes','ways','relations'])assert.deepEqual(decoded.tile.source[k],source[k]);
    report.parquetRows=decoded.metrics.rows;
    report.decodedJsonCharacters=decoded.metrics.jsonCharacters;
  }else{
    report.parquetRows=null;
    report.parquetLimitation='local JSON diagnostic only; no DuckDB readback executed';
  }
});
test('actual partial candidate cannot acquire eligible route status',()=>{
  assert.equal(stitchAdmitted(request).reason,'incomplete-geographic-coverage');
  assert.equal(prepareAdmittedRoute({...request,start:source.nodes[0].id,end:source.nodes[1].id},services).reason,'incomplete-geographic-coverage');
});
test('original node/way/relation graph closure survives stitching',()=>{
  const stitched=stitchAdmitted(request,{diagnostic:true});assert.equal(stitched.status,'ready',stitched.reason);
  for(const kind of ['nodes','ways','relations'])assert.equal(stitched.source[kind].length,source[kind].length);
  const graph=buildRoutingGraph(stitched.source,'walking');
  assert.equal(graph.issues.length,0,JSON.stringify(graph.issues));
  report.inheritedGraph={vertices:graph.sourceVertices.size,edges:graph.edges.length,active:graph.active.size,quarantined:graph.quarantined.size,weakComponents:weakComponents(graph),issues:graph.issues.length};
  const deps=new Set(manifest.dependency_way_ids);
  report.dependencyEligibleEdges=graph.edges.filter(e=>deps.has(e.way)).length;
});
test('deterministic within-cell route from largest weak component; no substitute endpoint on failure',()=>{
  const before=process.memoryUsage(),t0=performance.now();
  const graph=buildRoutingGraph(source,'walking');
  const edgeWithin=(a,b)=>tileCover([projected[a.id],projected[b.id]],{pitch:2048,origin:[0,0],radius:0}).every(c=>c.i===252&&c.j===88);
  const {graph:view,excluded}=restrictGraphToCoverage(graph,edgeWithin);
  const neighbors=new Map();
  for(const e of view.edges)for(const [a,b] of [[e.from,e.to],[e.to,e.from]]){
    if(!neighbors.has(a))neighbors.set(a,new Set());neighbors.get(a).add(b);
  }
  const seen=new Set(),components=[];
  for(const id of [...neighbors.keys()].sort()){
    if(seen.has(id))continue;
    const todo=[id],component=[];seen.add(id);
    while(todo.length){const at=todo.pop();component.push(at);for(const next of neighbors.get(at))if(!seen.has(next)){seen.add(next);todo.push(next);}}
    components.push(component.sort());
  }
  components.sort((a,b)=>b.length-a.length||a[0].localeCompare(b[0]));
  const largest=components[0];assert.ok(largest?.length>1);
  const center=[517120,181248],distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  const start=[...largest].sort((a,b)=>distance(projected[a],center)-distance(projected[b],center)||a.localeCompare(b))[0];
  // Deterministic public mapped topology diagnostic: nearest to 500m straight-line
  // from the selected center-nearest node. This is a test selection, not routing.
  const end=largest.filter(id=>id!==start).sort((a,b)=>Math.abs(distance(projected[a],projected[start])-500)-Math.abs(distance(projected[b],projected[start])-500)||a.localeCompare(b))[0];
  const plan={...request,start,end,requestId:252,navigationRevision:88};
  const outcome=prepareSampleRoute(plan,services);
  const after=process.memoryUsage();
  report.selected={start,end,straightLineProjectedM:distance(projected[start],projected[end]),largestWeakComponent:largest.length,withinCellEdges:view.edges.length,excludedEdges:excluded};
  report.route={status:outcome.status,reason:outcome.reason??null,detail:outcome.detail??null,eligible:outcome.eligible,solverDistanceMm:outcome.solverDistanceMm??null,displayDistanceMm:outcome.distanceMm??null,maneuvers:outcome.maneuvers??[],routeEdges:outcome.edgeIds?.length??null,geometryPoints:outcome.geometry?.coordinates.length??null};
  report.nodeProcessMemory={before,after,elapsedMs:performance.now()-t0,classification:'Node process observations only'};
  // Do not fail topology validation merely because a specific partial sample
  // has no eligible route; separately report actual outcome without substitution.
  assert.equal(outcome.eligible,false);
  if(outcome.status==='diagnostic-candidate'){
    assert.ok(outcome.distanceMm>0&&outcome.edgeIds.length>0);
    assert.equal(outcome.geometry.coordinates.length,outcome.edgeIds.length+1);
    for(const m of outcome.maneuvers)assert.equal(m.remainingMm,outcome.distanceMm-m.distanceFromStartMm);
  }else assert.equal(outcome.status,'unavailable');
});
test('actual missing dependency fails closed',()=>{
  const dep=manifest.dependency_way_ids[0];
  const bad={...tile,source:{...source,ways:source.ways.filter(w=>w.id!==dep)}};
  assert.equal(stitchAdmitted({...request,tiles:[bad]},{diagnostic:true}).reason,'incomplete-restriction');
});
test('emit actual source evidence and diagnostic route outcome',()=>{
  writeFileSync('london-diagnostic.json',JSON.stringify(report,null,2)+'\n');
  console.log('A05_LONDON_DIAGNOSTIC '+JSON.stringify(report));
});
