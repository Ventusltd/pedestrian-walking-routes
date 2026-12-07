// Candidate only: invoke inside A05's existing bounded graph scope.
// Inherits the Oxford selector's 10m distance / >3m ambiguity policy.
// Never adds an edge, off-network connector, permission or arrival assertion.
const validPoint = p => Array.isArray(p) && p.length === 2 &&
  p.every(Number.isFinite) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const fail = reason => ({status:'unavailable', reason});
export function selectAdmittedEndpoint(graph, point, {maths, pointCovered, role} = {}) {
  if (!validPoint(point) || !['origin','target'].includes(role) ||
      typeof maths?.distanceKm !== 'function' || typeof pointCovered !== 'function')
    return fail('invalid-endpoint-contract');
  try {
    if (pointCovered(point) !== true) return fail('endpoint-outside-admitted-coverage');
    let first=null, second=null;
    for (const id of graph.active) {
      const n=graph.sourceVertices.get(id);
      const p=[n?.lon,n?.lat];
      if (typeof id!=='string' || !validPoint(p)) return fail('invalid-active-node');
      if (pointCovered(p)!==true) continue;
      const d=maths.distanceKm(...point,...p)*1000;
      if (!Number.isFinite(d)||d<0) return fail('invalid-endpoint-distance');
      if(d>10) continue;
      const hit={id,d,point:p};
      if(!first||d<first.d){second=first;first=hit;}
      else if(!second||d<second.d)second=hit;
    }
    if(!first)return fail('no-nearby-admitted-node');
    if(second&&second.d-first.d<=3)return fail('ambiguous-admitted-node');
    // Check direction only after ambiguity: do not silently choose a farther node.
    if(!graph.edges.some(e=>role==='origin'?e.from===first.id:e.to===first.id))
      return fail('endpoint-direction-unavailable');
    return {status:'candidate',nodeId:first.id,snappedPoint:first.point,
      displacementM:first.d,accessVerified:false,connector:null};
  } catch { return fail('endpoint-admission-error'); }
}
