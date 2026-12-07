import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stitchAdmitted,routeAdmitted} from './admitted-topology.mjs';
import {buildRoutingGraph,routeCandidate} from '../inherited-gridatlas/tools/vedic/snapshot-routing.mjs';
const engine={buildRoutingGraph,routeCandidate};
const n=(id,lat,lon,tags={})=>({id,lat,lon,tags});
const w=(id,nodes,tags={highway:'footway'})=>({id,nodes,tags});
const a=n('1',51,-0.1),b=n('2',51,-0.099),c=n('3',51.001,-0.099);
const x=w('10',['1','2']),y=w('11',['2','3']);
const src=(nodes=[],ways=[],relations=[])=>({nodes,ways,relations});
const tile=(key,source,extra={})=>({key,dataset:'roads',revision:'fixture-v1',state:'ready',verified:true,coverage:'complete',source,...extra});
const A=tile('a',src([a,b],[x])),B=tile('b',src([b,c],[y]));
const req=(tiles=[A,B],extra={})=>({dataset:'roads',revision:'fixture-v1',required:['a','b'],tiles,start:'1',end:'3',...extra});
test('seam route equals inherited unpartitioned graph cost and edges',()=>{
 const r=routeAdmitted(req(),engine), u=routeCandidate(buildRoutingGraph(src([a,b,c],[x,y]),'walking'),'1','3','shortest');
 assert.equal(r.status,'candidate');assert.equal(r.distanceMm,u.distanceMm);assert.deepEqual(r.edges,u.edges);assert.ok(r.distanceMm>0);
});
test('deduplicates full ways and nodes; preserves ordered references',()=>{
 const s=stitchAdmitted(req([A,tile('b',src([c,b,a],[y,{nodes:['1','2'],tags:{highway:'footway'},id:'10'}]))]));
 assert.equal(s.status,'ready');assert.equal(s.source.nodes.length,3);assert.equal(s.source.ways.length,2);assert.deepEqual(s.source.ways[0].nodes,['1','2']);
});
test('missing or deferred partition is not disconnected route',()=>{
 assert.equal(routeAdmitted(req([A]),engine).reason,'incomplete-admission');
 assert.equal(routeAdmitted(req([A,{...B,state:'deferred'}]),engine).reason,'incomplete-admission');
 assert.equal(routeAdmitted(req([A,{...B,verified:false}]),engine).reason,'incomplete-admission');
});
test('rejects mixed revisions and duplicate receipts',()=>{
 assert.equal(stitchAdmitted(req([A,{...B,revision:'other'}])).reason,'revision-mismatch');
 assert.equal(stitchAdmitted(req([A,A,B])).reason,'duplicate-tile-receipt');
});
test('rejects conflicting original node and way identities',()=>{
 assert.equal(stitchAdmitted(req([A,tile('b',src([{...b,lat:52},c],[y]))])).reason,'conflicting-source-record');
 assert.equal(stitchAdmitted(req([A,tile('b',src([a,b,c],[{...x,nodes:['2','1']},y]))])).reason,'conflicting-source-record');
});
test('verified empty distinct from missing',()=>{
 assert.equal(stitchAdmitted(req([A,tile('b',src(),{state:'empty'})])).status,'ready');
 assert.equal(stitchAdmitted(req([A,{...B,state:'empty'}])).reason,'invalid-empty-receipt');
});
test('reject incomplete way before graph',()=>{
 assert.equal(stitchAdmitted(req([A,tile('b',src([b],[y]))])).reason,'incomplete-way');
});
test('coincident coordinates do not connect grade-separated ways',()=>{
 const d=n('4',b.lat,b.lon), e=n('5',51.001,-0.099);
 const r=routeAdmitted(req([A,tile('b',src([d,e],[w('12',['4','5'],{highway:'footway',bridge:'yes'})]))],{end:'5'}),engine);
 assert.equal(r.status,'unavailable');assert.equal(r.reason,'no-connection-in-snapshot');
});
test('node barrier and private road remain unavailable',()=>{
 const barrier={...b,tags:{barrier:'gate',foot:'no'}};
 const r=routeAdmitted(req([tile('a',src([a,barrier],[x])),tile('b',src([barrier,c],[y]))]),engine);
 assert.equal(r.status,'unavailable');
 const p=routeAdmitted(req([A,tile('b',src([b,c],[w('11',['2','3'],{highway:'service',access:'private'})]))]),engine);
 assert.equal(p.status,'unavailable');
});
test('direction and pedestrian restriction across seam preserved',()=>{
 const r={id:'99',tags:{type:'restriction','restriction:foot':'no_left_turn'},members:[{type:'way',ref:'10',role:'from'},{type:'node',ref:'2',role:'via'},{type:'way',ref:'11',role:'to'}]};
 const blocked=routeAdmitted(req([tile('a',src([a,b],[x],[r])),B]),engine);
 assert.equal(blocked.status,'unavailable');assert.equal(blocked.reason,'no-connection-in-snapshot');
 assert.equal(stitchAdmitted(req([tile('a',src([a,b],[x],[r])),tile('b',src())])).reason,'incomplete-restriction');
 const one=tile('b',src([b,c],[w('11',['2','3'],{highway:'steps','oneway:foot':'yes'})]));
 assert.equal(routeAdmitted(req([A,one]),engine).status,'candidate');
 assert.equal(routeAdmitted(req([A,one],{start:'3',end:'1'}),engine).status,'unavailable');
});
test('route beyond ten kilometres is not rejected by adapter radius',()=>{
 const long=n('3',51.2,-0.099),r=routeAdmitted(req([A,tile('b',src([b,long],[y]))]),engine);
 assert.equal(r.status,'candidate');assert.ok(r.distanceMm>10000000);
});
