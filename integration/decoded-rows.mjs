// A05 consumes already decoded rows. A06 owns verified buffer registration and DuckDB.
// A04 owns admission and memory. This module never fetches, decodes Parquet or opens a worker.
// Coverage is a separate upstream attestation; it is not inferred from a byte checksum.
const KINDS = Object.freeze(['nodes','ways','relations']);
const SHA = /^[a-f0-9]{64}$/;
const ID = /^[1-9][0-9]*$/;
const own = (value,key) => Object.prototype.hasOwnProperty.call(value,key);
const object = value => value!==null && typeof value==='object' && !Array.isArray(value);
const string = value => typeof value==='string' && value.trim().length>0;
const sourceID = value => typeof value==='string' && ID.test(value);
const integer = value => {
  if(typeof value==='bigint'){
    if(value<BigInt(Number.MIN_SAFE_INTEGER)||value>BigInt(Number.MAX_SAFE_INTEGER))throw Error('integer overflow');
    return Number(value);
  }
  if(!Number.isSafeInteger(value))throw Error('invalid integer');
  return value;
};
const require = (ok,reason) => {if(!ok)throw Error(reason);};
const fail = error => ({status:'unavailable',reason:'decoded-row-rejected',detail:String(error.message??error)});
const arrayEqual = (a,b) => Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]);

// Validate strict subset of A03 publication receipt as inspected at 6d209c0.
// coverage is an explicitly separate consumer input until A03 supplies its final field.
// key is supplied by A04 (canonical immutable tile identity), not derived from an arbitrary URL.
function validateEnvelope({receipt,key,coverage,verified,rows,maxRows}){
  require(object(receipt)&&string(key),'invalid receipt envelope');
  require(verified===true,'bytes not verified by admission authority');
  require(['complete','partial','unknown'].includes(coverage),'missing explicit geographic coverage classification');
  require(Array.isArray(rows),'expected decoded row array');
  require(Number.isSafeInteger(maxRows)&&maxRows>0,'invalid row budget');
  require(rows.length<=maxRows,'decoded row budget');
  for(const field of ['dataset','revision','source_timestamp','attribution','licence'])
    require(string(receipt[field]),'missing receipt '+field);
  require(SHA.test(receipt.source_sha256??''),'invalid source checksum');
  require(receipt.crs==='EPSG:27700'&&receipt.pitch_m===2048&&arrayEqual(receipt.origin,[0,0]),'unsupported physical grid');
  const i=integer(receipt.tile_i),j=integer(receipt.tile_j);
  require(Math.abs(i)<=100000&&Math.abs(j)<=100000,'physical index outside bounded range');
  require(arrayEqual(receipt.bounds_projected,[i*2048,j*2048,(i+1)*2048,(j+1)*2048]),'physical bounds mismatch');
  const counts=receipt.counts;
  require(object(counts)&&Object.keys(counts).length===KINDS.length&&KINDS.every(k=>own(counts,k)),'invalid counts');
  require(KINDS.every(k=>Number.isSafeInteger(counts[k])&&counts[k]>=0),'invalid count');
  const total=KINDS.reduce((sum,k)=>sum+counts[k],0);
  require(Number.isSafeInteger(total)&&total===rows.length,'receipt count mismatch');
  if(receipt.status==='verified-empty'){
    require(total===0&&receipt.parquet==null&&string(receipt.coverage_evidence),'invalid empty receipt');
    require(coverage==='complete','empty requires complete geographic coverage');
    return {i,j,counts,empty:true};
  }
  require(receipt.status==='published-candidate'&&total>0,'not a nonempty candidate');
  const p=receipt.parquet;
  require(object(p)&&p.rows===total&&p.tile_i===i&&p.tile_j===j,'packed receipt mismatch');
  require(Number.isSafeInteger(p.bytes)&&p.bytes>0&&SHA.test(p.sha256??'')&&SHA.test(p.source_sha256??''),'invalid packed receipt');
  require(p.duckdb==='1.3.2'&&p.compression==='ZSTD','unsupported packed representation');
  return {i,j,counts,empty:false};
}
function validateRecord(kind,record){
  require(object(record)&&sourceID(record.id),'invalid original record ID');
  if(own(record,'tags'))require(object(record.tags)&&Object.values(record.tags).every(v=>typeof v==='string'),'invalid source tags');
  if(kind==='nodes'){
    require(typeof record.lat==='number'&&Number.isFinite(record.lat)&&Math.abs(record.lat)<=90,'invalid node latitude');
    require(typeof record.lon==='number'&&Number.isFinite(record.lon)&&Math.abs(record.lon)<=180,'invalid node longitude');
  }else if(kind==='ways'){
    require(Array.isArray(record.nodes)&&record.nodes.length>=2&&record.nodes.every(sourceID),'invalid ordered source references');
  }else{
    require(Array.isArray(record.members),'invalid relation members');
    for(const member of record.members){
      require(object(member)&&['node','way','relation'].includes(member.type)&&sourceID(member.ref)&&typeof member.role==='string','invalid relation member');
    }
  }
  return record;
}
export function decodeVerifiedRows({receipt,key,coverage,verified,rows,maxRows=60000,maxRecordChars=2000000,maxTotalChars=32000000}){
  try{
    require(Number.isSafeInteger(maxRecordChars)&&maxRecordChars>0&&Number.isSafeInteger(maxTotalChars)&&maxTotalChars>0,'invalid decoded character budget');
    const {i,j,counts,empty}=validateEnvelope({receipt,key,coverage,verified,rows,maxRows});
    const source=Object.fromEntries(KINDS.map(k=>[k,[]]));
    const ids=Object.fromEntries(KINDS.map(k=>[k,new Set()]));
    const ordinals=Object.fromEntries(KINDS.map(k=>[k,new Set()]));
    let chars=0;
    for(const row of rows){
      require(object(row)&&KINDS.includes(row.record_type),'unknown record kind');
      const kind=row.record_type;
      require(sourceID(row.osm_id),'row ID must be original string');
      require(integer(row.tile_i)===i&&integer(row.tile_j)===j,'row tile identity mismatch');
      const ordinal=integer(row.source_ordinal);
      require(ordinal>=0&&ordinal<counts[kind]&&!ordinals[kind].has(ordinal),'invalid or duplicate ordinal');
      require(!ids[kind].has(row.osm_id),'duplicate source record');
      require(typeof row.record_json==='string'&&row.record_json.length<=maxRecordChars,'record JSON character budget or type');
      chars+=row.record_json.length;
      require(chars<=maxTotalChars,'aggregate JSON character budget');
      const record=validateRecord(kind,JSON.parse(row.record_json));
      require(record.id===row.osm_id,'row and source ID disagree');
      ids[kind].add(row.osm_id);
      ordinals[kind].add(ordinal);
      source[kind].push(record);
    }
    for(const kind of KINDS)require(source[kind].length===counts[kind],'per-kind count mismatch');
    return {status:'ready',tile:{key,dataset:receipt.dataset,revision:receipt.revision,
      state:empty?'empty':'ready',coverage,verified:true,source},metrics:{rows:rows.length,jsonCharacters:chars,
      classification:'decoded row and character counts; not actual memory bytes'}};
  }catch(error){return fail(error);}
}
