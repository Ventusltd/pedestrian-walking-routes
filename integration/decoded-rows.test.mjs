import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeVerifiedRows} from './decoded-rows.mjs';
import {stitchAdmitted,routeAdmitted,inspectSampleRoute} from './admitted-topology.mjs';
import {buildRoutingGraph,routeCandidate} from '../inherited-gridatlas/tools/vedic/snapshot-routing.mjs';
const engine={buildRoutingGraph,routeCandidate};
const sha='a'.repeat(64);
const node=(id,lat=51,lon=-0.1,tags={})=>({id,lat,lon,tags,version:'2'});
const way=(id,nodes,tags={highway:'footway'})=>({id,nodes,tags,version:'1'});
const source={nodes:[node('90071992547409931'),node('90071992547409932',51.001),node('90071992547409933',51.002)],ways:[way('90071992547409999',['90071992547409931','90071992547409932','90071992547409933'])],relations:[]};
const makeRows=(s=source,i=252,j=88)=>Object.entries(s).flatMap(([kind,records])=>records.map((r,index)=>({record_type:kind,osm_id:r.id,source_ordinal:BigInt(index),tile_i:i,tile_j:j,record_json:JSON.stringify(r)})));
const receipt=(s=source,i=252,j=88)=>({dataset:'roads',revision:'r1',source_timestamp:'2026-12-07T22:41:09Z',attribution:'OpenStreetMap contributors',licence:'ODbL 1.0',source_sha256:sha,crs:'EPSG:27700',pitch_m:2048,origin:[0,0],tile_i:i,tile_j:j,bounds_projected:[i*2048,j*2048,(i+1)*2048,(j+1)*2048],status:'published-candidate',counts:Object.fromEntries(Object.entries(s).map(([k,v])=>[k,v.length])),parquet:{rows:makeRows(s).length,tile_i:i,tile_j:j,bytes:100,sha256:sha,source_sha256:sha,duckdb:'1.3.2',compression:'ZSTD'}});
const input=(changes={})=>({receipt:receipt(),key:'physical-252-88',coverage:'complete',verified:true,rows:makeRows(),...changes});
const check=(changes,expected)=>{const r=decodeVerifiedRows(input(changes));assert.equal(r.status,'unavailable');assert.match(r.detail,expected);};
test('strict decoded rows preserve IDs beyond IEEE-754 precision and all source tags',()=>{
  const r=decodeVerifiedRows(input());assert.equal(r.status,'ready');assert.deepEqual(r.tile.source,source);assert.equal(r.metrics.rows,4);assert.ok(r.metrics.jsonCharacters>0);
  const route=routeAdmitted({dataset:'roads',revision:'r1',required:[r.tile.key],tiles:[r.tile],start:source.nodes[0].id,end:source.nodes[2].id},engine);
  assert.equal(route.status,'candidate');assert.equal(route.edges.length,2);
});
test('partial and unknown are not routable even with verified bytes',()=>{
  for(const coverage of ['partial','unknown']){
    const r=decodeVerifiedRows(input({coverage}));assert.equal(r.status,'ready');
    const request={dataset:'roads',revision:'r1',required:[r.tile.key],tiles:[r.tile],start:source.nodes[0].id,end:source.nodes[2].id};
    assert.equal(stitchAdmitted(request).reason,'incomplete-geographic-coverage');
    assert.equal(routeAdmitted(request,engine).reason,'incomplete-geographic-coverage');
    const d=inspectSampleRoute(request,engine);assert.equal(d.status,'diagnostic-candidate');assert.equal(d.coverage.complete,false);assert.match(d.scope,/NON-NAVIGABLE/);
  }
});
test('missing coverage classification never becomes complete',()=>{
  check({coverage:undefined},/coverage classification/);
  const r=decodeVerifiedRows(input());delete r.tile.coverage;
  assert.equal(stitchAdmitted({dataset:'roads',revision:'r1',required:[r.tile.key],tiles:[r.tile]}).reason,'incomplete-geographic-coverage');
});
test('receipt count, hash, attribution, representation and physical grid errors are rejected',()=>{
  const r=receipt();
  for(const [patch,reason] of [
    [{source_sha256:'bad'},/source checksum/],
    [{attribution:''},/attribution/],
    [{crs:'EPSG:4326'},/physical grid/],
    [{pitch_m:2000},/physical grid/],
    [{origin:[1,0]},/physical grid/],
    [{bounds_projected:[0,0,1,1]},/physical bounds/],
    [{counts:{nodes:3,ways:1,relations:1}},/count mismatch/],
    [{counts:{nodes:3,ways:1,relation:0}},/invalid counts/],
    [{parquet:{...r.parquet,rows:5}},/packed receipt/],
    [{parquet:{...r.parquet,compression:'SNAPPY'}},/representation/],
    [{parquet:{...r.parquet,duckdb:'1.4.0'}},/representation/],
    [{parquet:{...r.parquet,sha256:'bad'}},/packed receipt/],
    [{status:'missing'},/nonempty candidate/]
  ])check({receipt:{...r,...patch}},reason);
});
test('source row identity, kind, ordinal and JSON failures are rejected',()=>{
  const rows=makeRows();
  for(const [patch,reason] of [
    [{record_type:'node'},/unknown record kind/],
    [{osm_id:90071992547409931},/row ID/],
    [{osm_id:'001'},/row ID/],
    [{osm_id:'123'},/disagree/],
    [{tile_i:253},/row tile identity/],
    [{source_ordinal:1.5},/integer/],
    [{source_ordinal:999999999999999999999n},/overflow/],
    [{source_ordinal:-1},/ordinal/],
    [{source_ordinal:3},/ordinal/],
    [{record_json:'{'},/JSON|position|Expected/],
    [{record_json:JSON.stringify({...source.nodes[0],lat:91})},/latitude/],
    [{record_json:JSON.stringify({...source.nodes[0],lon:181})},/longitude/],
    [{record_json:JSON.stringify({...source.nodes[0],tags:{foot:true}})},/source tags/],
    [{record_json:JSON.stringify({...source.nodes[0],id:12})},/original record ID/],
  ])check({rows:[{...rows[0],...patch},...rows.slice(1)]},reason);
  check({rows:[rows[0],{...rows[1],source_ordinal:0},...rows.slice(2)]},/ordinal/);
  check({rows:[rows[0],{...rows[0],source_ordinal:1},...rows.slice(2)]},/duplicate source record/);
});
test('per-record and aggregate resource guard, false verification',()=>{
  check({verified:false},/not verified/);check({maxRows:3},/row budget/);
  check({maxRecordChars:10},/character budget/);check({maxTotalChars:10},/aggregate JSON/);
  check({maxRows:0},/invalid row budget/);check({maxTotalChars:0},/invalid decoded character/);
});
test('explicit verified empty requires independently classified complete coverage',()=>{
  const s={nodes:[],ways:[],relations:[]},r={...receipt(s),status:'verified-empty',parquet:null,coverage_evidence:'fixture-only'};
  assert.equal(decodeVerifiedRows(input({receipt:r,rows:[]})).tile.state,'empty');
  check({receipt:r,rows:[],coverage:'partial'},/empty requires complete/);
  check({receipt:{...r,coverage_evidence:''},rows:[]},/invalid empty/);
});
test('valid relation records retain member types, roles and original string IDs',()=>{
  const s={...source,relations:[{id:'123',members:[{type:'way',ref:source.ways[0].id,role:'from'},{type:'node',ref:source.nodes[1].id,role:'via'},{type:'way',ref:source.ways[0].id,role:'to'}],tags:{type:'restriction','restriction:foot':'no_u_turn'}}]};
  const r=decodeVerifiedRows(input({receipt:receipt(s),rows:makeRows(s)}));assert.deepEqual(r.tile.source.relations,s.relations);
  const bad={...s,relations:[{...s.relations[0],members:[{type:'way',ref:1,role:'from'}]}]};
  check({receipt:receipt(bad),rows:makeRows(bad)},/invalid relation member/);
});
test('way node references are never rounded or coerced',()=>{
  const bad={...source,ways:[{...source.ways[0],nodes:[1,2]}]};
  check({receipt:receipt(bad),rows:makeRows(bad)},/ordered source references/);
});
