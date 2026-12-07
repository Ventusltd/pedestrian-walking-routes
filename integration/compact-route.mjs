// CC001 A05: bounded geometry and manoeuvre adapter for the existing SatNav.
// The caller provides the inherited graph, solver, VEDIC geometry and A15 junction
// code. No alternative route algorithm, worker, cache, GPS watch or map is created.
import {stitchAdmitted} from './admitted-topology.mjs';

const fail=(reason,detail={})=>({status:'unavailable',eligible:false,reason,...detail});
const id=x=>typeof x==='string'&&/^[1-9][0-9]*$/.test(x);
const safe=x=>Number.isSafeInteger(x)&&x>=0;
const abort=signal=>signal?.aborted===true;
const coords=n=>[n.lon,n.lat];

function validateServices(services){
  for(const name of ['buildRoutingGraph','routeCandidate','tileCover','tileIdentity','project','junctionInstructions'])
    if(typeof services?.[name]!=='function')throw Error('missing inherited service '+name);
  if(typeof services.maths?.distanceKm!=='function'||typeof services.maths?.initialBearingDeg!=='function')
    throw Error('missing inherited geodesy');
}

function physicalGuard(request,services){
  const grid=request.grid;
  if(!grid||grid.crs!=='EPSG:27700'||grid.pitch!==2048||!Array.isArray(grid.origin)||
      grid.origin.length!==2||grid.origin.some(v=>v!==0)||typeof grid.representation!=='string'||!grid.representation)
    throw Error('unsupported physical route grid');
  const makeKey=(i,j)=>services.tileIdentity({dataset:request.dataset,revision:request.revision,
    crs:grid.crs,pitch:grid.pitch,origin:grid.origin,representation:grid.representation,i,j});
  const required=new Set(request.required);
  // Do not accept an arbitrary alias for a canonical immutable physical cell.
  for(const key of required){
    const fields=JSON.parse(key);
    if(!Array.isArray(fields)||fields.length!==10||!Number.isSafeInteger(fields[8])||
      !Number.isSafeInteger(fields[9])||makeKey(fields[8],fields[9])!==key)
      throw Error('noncanonical route tile identity');
  }
  const projected=new Map();
  const cache=new Map();
  function project(n){
    if(projected.has(n.id))return projected.get(n.id);
    const p=services.project(n);
    if(!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite))throw Error('invalid projected node');
    const rounded=p.map(v=>Math.round(v*1000)/1000);
    projected.set(n.id,rounded);
    return rounded;
  }
  function edgeCovered(a,b){
    // Geometry is undirected for coverage, but travel rules are not.
    // Node IDs are source strings; direction and parallel way identity stay in the solver.
    const k=JSON.stringify(a.id<b.id?[a.id,b.id]:[b.id,a.id]);
    if(cache.has(k))return cache.get(k);
    const cover=services.tileCover([project(a),project(b)],{pitch:grid.pitch,origin:grid.origin,radius:0,metric:'euclidean'});
    const ok=cover.length>0&&cover.every(c=>required.has(makeKey(c.i,c.j)));
    cache.set(k,ok);
    return ok;
  }
  return edgeCovered;
}

// This is a graph VIEW, not another solver. Keep only eligible edges whose
// entire mapped segment touches admitted cells. This excludes shortcuts
// through out-of-window complete-way dependencies before shortest-path search.
export function restrictGraphToCoverage(graph,covered){
  const edges=[],adj=new Map(),active=new Set(),ids=new Set();
  let excluded=0;
  for(const edge of graph.edges){
    const a=graph.sourceVertices.get(edge.from),b=graph.sourceVertices.get(edge.to);
    if(!a||!b)throw Error('graph edge without original endpoint');
    if(!covered(a,b)){excluded++;continue;}
    if(ids.has(edge.id))throw Error('duplicate inherited edge ID');
    ids.add(edge.id);edges.push(edge);active.add(edge.from);active.add(edge.to);
    if(!adj.has(edge.from))adj.set(edge.from,[]);
    adj.get(edge.from).push(edge);
  }
  return {graph:{...graph,edges,adj,active,turnAllowed:(a,b)=>ids.has(a)&&ids.has(b)&&graph.turnAllowed(a,b)},excluded};
}

function compact(request,services,diagnostic){
  const {signal}=request;
  if(abort(signal))return fail('cancelled');
  if(!id(request.start)||!id(request.end)||request.start===request.end)return fail('invalid-or-identical-endpoints');
  const maxRouteEdges=request.maxRouteEdges??2000,maxStates=request.maxStates??20000;
  if(!Number.isSafeInteger(maxRouteEdges)||maxRouteEdges<1||maxRouteEdges>2000||
     !Number.isSafeInteger(maxStates)||maxStates<1||maxStates>100000)
    return fail('invalid-route-budget');
  const stitched=stitchAdmitted(request,{diagnostic});
  if(stitched.status!=='ready')return {...stitched,eligible:false};
  try{
    validateServices(services);
    const covered=physicalGuard(request,services);
    const original=services.buildRoutingGraph(stitched.source,'walking');
    if(original.issues.length)return fail('unresolved-topology',{issues:original.issues.slice(0,20)});
    if(abort(signal))return fail('cancelled');
    const bounded=restrictGraphToCoverage(original,covered),graph=bounded.graph;
    const result=services.routeCandidate(graph,request.start,request.end,'shortest',{maxStates});
    if(result.status!=='candidate')return fail(result.reason??'route-unavailable',{coverageExcludedEdges:bounded.excluded});
    if(!Array.isArray(result.edges)||!result.edges.length||result.edges.length>maxRouteEdges)
      return fail('empty-or-over-budget-route');
    const lookup=new Map(graph.edges.map(e=>[e.id,e]));
    const first=graph.sourceVertices.get(request.start);
    if(!first)return fail('missing-route-origin');
    let at=request.start,last=null,solverMm=0;
    const coordinates=[coords(first)],routeNodes=[at];
    for(const edgeId of result.edges){
      const edge=lookup.get(edgeId);
      if(!edge||edge.from!==at||(last!==null&&!graph.turnAllowed(last,edgeId)))
        return fail('invalid-inherited-edge-chain');
      const a=graph.sourceVertices.get(edge.from),b=graph.sourceVertices.get(edge.to);
      if(!a||!b||!covered(a,b))return fail('route-exits-admitted-geography');
      if(!safe(edge.mm)||edge.mm===0||!Number.isSafeInteger(solverMm+edge.mm))
        return fail('invalid-inherited-cost');
      solverMm+=edge.mm;at=edge.to;last=edgeId;
      coordinates.push(coords(b));routeNodes.push(at);
    }
    if(at!==request.end||solverMm!==result.distanceMm)return fail('route-endpoint-or-cost-mismatch');
    if(abort(signal))return fail('cancelled');
    // Keep inherited geodesy as the single DISPLAY distance basis. The
    // inherited solver's cost is retained separately for engineering audit.
    const instruction=services.junctionInstructions(graph,result.edges,services.maths);
    if(instruction.status!=='candidate'||!safe(instruction.totalMm)||instruction.totalMm===0||
      !Array.isArray(instruction.maneuvers))return fail('inherited-maneuver-unavailable',{detail:instruction.reason});
    let prevIndex=0,prevDistance=0;
    const maneuvers=[];
    for(const m of instruction.maneuvers){
      if(!Number.isSafeInteger(m.index)||m.index<=prevIndex||m.index>=result.edges.length||
        m.node!==routeNodes[m.index]||!['Turn left','Turn right'].includes(m.instruction)||
        !safe(m.distanceFromStartMm)||m.distanceFromStartMm<=prevDistance||
        m.distanceFromStartMm>=instruction.totalMm||
        m.remainingMm!==instruction.totalMm-m.distanceFromStartMm)
        return fail('inconsistent-inherited-maneuver');
      prevIndex=m.index;prevDistance=m.distanceFromStartMm;
      maneuvers.push({index:m.index,node:m.node,instruction:m.instruction,
        distanceFromStartMm:m.distanceFromStartMm,remainingMm:m.remainingMm});
    }
    if(abort(signal))return fail('cancelled');
    // Detached, bounded route payload only. No Map, graph, source nodes, lease,
    // decoded Parquet or callbacks remain reachable through the result.
    return {status:diagnostic?'diagnostic-candidate':'candidate',eligible:!diagnostic,
      graphRevision:request.revision,requestId:request.requestId??null,revision:request.navigationRevision??null,
      mode:'walking',objective:'shortest',geometry:{type:'LineString',coordinates},
      distanceMm:instruction.totalMm,solverDistanceMm:solverMm,
      distanceBasis:'inherited-junction-geodesy',maneuvers,
      edgeIds:[...result.edges],accessVerified:false,objectiveVerified:false,liveTraffic:false,
      scope:diagnostic?'NON-NAVIGABLE partial-source engineering diagnostic':'mapped admitted geography only',
      metrics:{excludedEdges:bounded.excluded,retainedEdges:graph.edges.length,expanded:result.expanded}};
  }catch(error){return fail('route-adapter-rejected',{detail:String(error.message??error)});}
}

// Production integration must call this function, not the low-level
// routeAdmitted edge-chain diagnostic. A06 owns session/arrival and leases.
export function prepareAdmittedRoute(request,services){return compact(request,services,false);}
export function prepareSampleRoute(request,services){return compact(request,services,true);}
