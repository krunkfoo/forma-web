const MAX_SCAN_BYTES = 2 * 1024 * 1024;
const marks = new Set(['measured', 'assumed', 'notSeen', 'suggested']);
const sources = new Set(['roomPlan', 'wallCompletion', 'planBuilder', 'userTapped', 'detectorSuggested']);
const string = (v, n = 120) => typeof v === 'string' ? v.slice(0, n) : '';
const number = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 100000 ? v : 0;
const point = (v) => ({ x: number(v?.x), y: number(v?.y) });
const position = (v) => ({ x: number(v?.x), y: number(v?.y), z: number(v?.z) });
const mark = (v) => marks.has(v) ? v : 'measured';
const source = (v) => sources.has(v) ? v : 'roomPlan';
const ids = (v) => Array.isArray(v) ? v.slice(0, 200).map((x) => string(x, 100)) : [];
const points = (v) => Array.isArray(v) ? v.slice(0, 200).map(point) : [];
const list = (v, fn) => Array.isArray(v) ? v.slice(0, 2000).filter((x) => x && typeof x === 'object' && !Array.isArray(x)).map(fn) : [];
const base = (v) => ({ id: string(v.id, 100), mark: mark(v.mark), source: source(v.source) });
const completion = (v) => ({ ...base(v), path: points(v.path), joinedWallIDs: ids(v.joinedWallIDs), type: string(v.type, 80), completionConfidence: string(v.completionConfidence, 80) });

function sanitizeScan(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_scan');
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_SCAN_BYTES) throw new Error('scan_too_large');
  const scan = {
    floors: list(input.floors, (v) => ({ ...base(v), outline: points(v.outline) })),
    rooms: list(input.rooms, (v) => ({ ...base(v), kind: string(v.kind, 80), wallIDs: ids(v.wallIDs), floorAreaSquareMetres: number(v.floorAreaSquareMetres) })),
    walls: list(input.walls, (v) => ({ ...base(v), centre: point(v.centre), centreHeight: number(v.centreHeight), axis: point(v.axis), length: Math.max(0, number(v.length)), height: Math.max(0, number(v.height)) })),
    faces: list(input.faces, (v) => ({ id: string(v.id, 100), wallID: string(v.wallID, 100), roomID: string(v.roomID, 100), side: v.side === 'second' ? 'second' : 'first' })),
    closedWalls: list(input.closedWalls, completion), completionOpenings: list(input.completionOpenings, completion), fixesToCheck: list(input.fixesToCheck, completion),
    openings: list(input.openings, (v) => ({ ...base(v), kind: ['door', 'window', 'opening'].includes(v.kind) ? v.kind : 'opening', wallID: string(v.wallID, 100), offset: number(v.offset), width: Math.max(0, number(v.width)), height: Math.max(0, number(v.height)), sillHeight: Math.max(0, number(v.sillHeight)), ...(v.roomPlanConfidence == null ? {} : { roomPlanConfidence: number(v.roomPlanConfidence) }) })),
    objects: list(input.objects, (v) => ({ ...base(v), category: string(v.category, 80), ...(v.userCategory == null ? {} : { userCategory: string(v.userCategory, 80) }), ...(v.roomID == null ? {} : { roomID: string(v.roomID, 100) }), ...(v.userDisposition == null ? {} : { userDisposition: v.userDisposition === 'stays' ? 'stays' : 'replaceable' }), size: position(v.size), ...(Array.isArray(v.transform) && v.transform.length === 16 ? { transform: v.transform.map(number) } : {}), ...(v.legacyCentre ? { legacyCentre: position(v.legacyCentre) } : {}), ...(v.legacyYaw == null ? {} : { legacyYaw: number(v.legacyYaw) }), roomPlanConfidence: number(v.roomPlanConfidence) })),
    electrical: list(input.electrical, (v) => ({ id: string(v.id, 100), ...(v.roomID == null ? {} : { roomID: string(v.roomID, 100) }), ...(v.faceID == null ? {} : { faceID: string(v.faceID, 100) }), kind: ['outlet', 'switch', 'light', 'smokeAlarm'].includes(v.kind) ? v.kind : 'outlet', location: v.location?.ceiling ? { ceiling: { position: point(v.location.ceiling.position) } } : { wall: { wallID: string(v.location?.wall?.wallID, 100), offset: number(v.location?.wall?.offset), height: number(v.location?.wall?.height) } }, source: v.source === 'detectorSuggested' ? 'detectorSuggested' : 'userTapped', status: v.status === 'suggested' ? 'suggested' : 'confirmed', mark: mark(v.mark) })),
    ...(typeof input.electricalWasCounted === 'boolean' ? { electricalWasCounted: input.electricalWasCounted } : {}),
  };
  if (Buffer.byteLength(JSON.stringify(scan)) > MAX_SCAN_BYTES) throw new Error('scan_too_large');
  return scan;
}

module.exports = { sanitizeScan, MAX_SCAN_BYTES };
