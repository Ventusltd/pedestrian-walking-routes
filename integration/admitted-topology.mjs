// A05 consumer seam: no new graph compiler, solver, fetcher or cache.
// Receipts are supplied by the shared verified-data admission authority.
const types=['nodes','ways','relations'];
const id=x=>typeof x==='string'&&/^[1-9][0-9]*$/.test(x);
const nonempty=x=>typeof x==='string'&&x.length>0;
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':
 x!==null&&typeof x==='object'?'{' + Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
const fail=(reason,detail={})=>({status:'unavailable',reason,...detail});
// Required IDs come from the route-planning coverage policy, not the display window.
// ready/empty is meaningful only after upstream checksum and revision verification.
export function stitchAdmitted({dataset,revision,required,tiles},{diagnostic=false}={}){
 if(!nonempty(dataset)||!nonempty(revision)||!Array.isArray(required)||!required.length||
    required.some(k=>!nonempty(k))||new Set(required).size!==required.length||!Array.isArray(tiles))
   return fail('invalid-coverage-plan');
 const wanted=new Set(required),admitted=new Map();
 for(const tile of tiles){
   if(!tile||!wanted.has(tile.key))continue;
   if(admitted.has(tile.key))return fail('duplicate-tile-receipt',{tile:tile.key});
   admitted.set(tile.key,tile);
 }
 const gaps=[];
 for(const key of required){
   const t=admitted.get(key);
   if(!t){gaps.push({key,state:'missing'});continue;}
   if(t.dataset!==dataset||t.revision!==revision)return fail('revision-mismatch',{tile:key});
   if(!['ready','empty'].includes(t.state)||t.verified!==true)
     gaps.push({key,state:t.state??'unverified'});
 }
 if(gaps.length)return fail('incomplete-admission',{gaps});
 const partial=required.filter(key=>admitted.get(key).coverage!=='complete');
 if(partial.length&&!diagnostic)return fail('incomplete-geographic-coverage',{tiles:partial});
 const maps=Object.fromEntries(types.map(k=>[k,new Map()]));
 for(const key of [...required].sort()){
   const t=admitted.get(key);
   if(!t.source||types.some(k=>!Array.isArray(t.source[k])))return fail('invalid-tile-source',{tile:key});
   if(t.state==='empty'&&types.some(k=>t.source[k].length))return fail('invalid-empty-receipt',{tile:key});
   for(const kind of types)for(const record of t.source[kind]){
     if(!record||!id(record.id))return fail('invalid-source-id',{tile:key,kind});
     const existing=maps[kind].get(record.id);
     if(existing&&canonical(existing)!==canonical(record))return fail('conflicting-source-record',{kind,id:record.id});
     if(!existing)maps[kind].set(record.id,record);
   }
 }
 for(const w of maps.ways.values()){
   if(!Array.isArray(w.nodes)||w.nodes.length<2)return fail('invalid-way',{id:w.id});
   for(const n of w.nodes)if(!maps.nodes.has(n))return fail('incomplete-way',{id:w.id,missingNode:n});
 }
 // Restriction dependencies must survive stitching. Unsupported rules are
 // still handled by the inherited compiler; never invent connections.
 for(const r of maps.relations.values()){
   if(!String(r.tags?.type??'').startsWith('restriction'))continue;
   if(!Array.isArray(r.members))return fail('invalid-restriction',{id:r.id});
   for(const m of r.members){
     const kind={node:'nodes',way:'ways',relation:'relations'}[m.type];
     if(!kind||!maps[kind].has(m.ref))return fail('incomplete-restriction',{id:r.id,member:m});
   }
 }
 const source=Object.fromEntries(types.map(k=>[k,[...maps[k].values()].sort((a,b)=>a.id.localeCompare(b.id,'en'))]));
 return {status:'ready',source,coverage:{dataset,revision,required:[...required],scope:'admitted partitions only',complete:partial.length===0,partial}};
}
function routeInternal(request,{buildRoutingGraph,routeCandidate},diagnostic){
 const stitched=stitchAdmitted(request,{diagnostic});
 if(stitched.status!=='ready')return stitched;
 if(!id(request.start)||!id(request.end))return fail('invalid-endpoint');
 try{
   const graph=buildRoutingGraph(stitched.source,'walking');
   const result=routeCandidate(graph,request.start,request.end,'shortest');
   return {...result,status:diagnostic?(result.status==='candidate'?'diagnostic-candidate':'diagnostic-unavailable'):result.status,coverage:stitched.coverage,scope:diagnostic?'NON-NAVIGABLE historical or partial source diagnostic':'mapped admitted snapshot only; no global optimality or legal access certification'};
 }catch(error){return fail('graph-rejected',{message:String(error.message??error),coverage:stitched.coverage});}
}

// Diagnostic results cannot be passed to the existing navigation provider as candidates.
export function inspectSampleRoute(request,engine){return routeInternal(request,engine,true);}
export function routeAdmitted(request,engine){return routeInternal(request,engine,false);}
