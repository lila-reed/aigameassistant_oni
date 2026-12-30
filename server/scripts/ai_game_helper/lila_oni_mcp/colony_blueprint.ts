import { readFileSync } from 'node:fs';
import { parseBlueprint, type OniBlueprint, type OniBlueprintMarker, type OniBlueprintPort, type OniBlueprintStructure } from './blueprint.js';
import { blueprintFingerprint } from './blueprint_trials.js';
import type { RouteCell } from './shift_routes.js';

const HYDRA_SLIM = new URL('../../../config/agents/game_helper/oni_library/blueprints/hydra_slim.json', import.meta.url);
const SOURCE = parseBlueprint(readFileSync(HYDRA_SLIM, 'utf8'));
const FINGERPRINT = blueprintFingerprint(SOURCE);
const EXPECTED_FINGERPRINT = 'ab4f5f6acb060ca8';
if (FINGERPRINT !== EXPECTED_FINGERPRINT || SOURCE.items.some(item => item.kind === 'matter'))
  throw new Error('The fixed hydra_slim source no longer matches its validated item fingerprint');
const SIDES = [1, 2, 4, 8] as const;
const DELTA: Readonly<Record<number, readonly [number, number]>> = {
  1: [-1, 0], 2: [1, 0], 4: [0, 1], 8: [0, -1],
};
const OPPOSITE: Readonly<Record<number, number>> = { 1: 2, 2: 1, 4: 8, 8: 4 };

export interface ColonyBlueprintBatchInput {
  world: number;
  x: number;
  y: number;
  /** Explicit one-based source item numbers. Each request is limited to 16. */
  numbers: readonly number[];
  /** Maps only source material IDs used by this fixed blueprint to replacement IDs. */
  materialMap?: Readonly<Record<string, string>>;
  /** Fresh native `layers` results from the host, never model-created endpoints. */
  existing?: readonly RouteCell[];
}

export interface ColonyBuildOrder {
  number: number;
  action: 'build';
  args: { world: number; x: number; y: number; prefab: string; orientation: string; materials: string[]; connections?: number };
  footprint: { offsets: [number, number][]; cells: { x: number; y: number }[] };
  ports: OniBlueprintPort[];
  preview: string;
}

export interface ColonyBlueprintBatch {
  blueprintId: 'hydra_slim';
  fingerprint: string;
  size: [number, number];
  origin: [number, number];
  selected: number[];
  directory: string;
  steps: string[];
  markers: OniBlueprintMarker[];
  orders: ColonyBuildOrder[];
  links: {
    expectedEdges: Array<{ from: number; to: number; layer: string }>;
    includedEdges: Array<{ from: number; to: number; layer: string; basis: 'same-batch' | 'visible-existing' }>;
    deferredEdges: Array<{ from: number; to: number; layer: string; reason: 'other-batch' | 'missing-or-mismatched-existing' }>;
    autoContinuation: false;
  };
}

/** Stable compact catalog from the validated built-in sheet, kept below 6000 characters. */
export function hydraSlimDirectory(): { id: 'hydra_slim'; fingerprint: string; size: [number, number]; text: string } {
  const structures = SOURCE.items as OniBlueprintStructure[];
  const rows = structures.map((item, index) =>
    `${index + 1}|${item.kind}|${item.x},${item.y}|${item.prefab}|${item.materials.join('+')}${item.connections === undefined ? '' : `|c${item.connections}`}`);
  const text = [
    `hydra_slim ${FINGERPRINT} ${SOURCE.size[0]}x${SOURCE.size[1]}`,
    'n|kind|local-x,y|prefab|material[|connection-mask L1/R2/U4/D8]',
    ...rows,
    `function|${SOURCE.notes.function}`,
    `construction|${SOURCE.notes.construction}`,
    `startup|${SOURCE.notes.startup}`,
    `remarks|${SOURCE.notes.remarks}`,
    ...SOURCE.markers.map(marker => `step ${marker.number}|${marker.x},${marker.y}|${marker.note}`),
  ].join('\n');
  if (text.length > 6000) throw new Error('hydra_slim compact directory exceeds 6000 characters');
  return { id: 'hydra_slim', fingerprint: FINGERPRINT, size: [...SOURCE.size], text };
}

/** Compile only the explicitly selected built-in source items into ordinary build orders. */
export function compileHydraSlimBatch(input: ColonyBlueprintBatchInput): ColonyBlueprintBatch {
  if (!input || !Number.isSafeInteger(input.world) || input.world < 0) throw new Error('world must be a nonnegative integer');
  if (!Number.isSafeInteger(input.x) || input.x < 0 || !Number.isSafeInteger(input.y) || input.y < 0 ||
      !Number.isSafeInteger(input.x + SOURCE.size[0] - 1) || !Number.isSafeInteger(input.y + SOURCE.size[1] - 1))
    throw new Error('origin must project the whole blueprint inside safe nonnegative coordinates');
  if (!Array.isArray(input.numbers) || input.numbers.length < 1 || input.numbers.length > 16 ||
      input.numbers.some(n => !Number.isInteger(n) || n < 1 || n > SOURCE.items.length) || new Set(input.numbers).size !== input.numbers.length)
    throw new Error(`numbers must be 1–16 unique source item numbers in 1..${SOURCE.items.length}`);

  const source = SOURCE.items as OniBlueprintStructure[];
  const selected = [...input.numbers];
  const selectedSet = new Set(selected);
  const map = input.materialMap ?? {};
  if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('materialMap must be a material-ID map');
  const usedMaterials = new Set(selected.flatMap(number => source[number - 1].materials));
  for (const [from, to] of Object.entries(map)) {
    if (!usedMaterials.has(from) || typeof to !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(to))
      throw new Error(`Material mapping source is unused or invalid: ${from}`);
  }

  const existing = validateExisting(input.existing ?? [], input.world);
  const selectedAt = new Map<string, number>();
  source.forEach((item, index) => selectedAt.set(`${item.layer}|${item.x}|${item.y}`, index + 1));
  for (const number of selected) {
    const item = source[number - 1];
    if (existing.has(`${item.layer}|${input.x + item.x}|${input.y + item.y}`))
      throw new Error(`Selected source item ${number} already occupies its native layer`);
  }

  const orders = selected.map(number => {
    const item = source[number - 1];
    let connections = 0;
    for (const side of SIDES) {
      if (((item.connections ?? 0) & side) === 0) continue;
      const [dx, dy] = DELTA[side];
      const peerNo = selectedAt.get(`${item.layer}|${item.x + dx}|${item.y + dy}`);
      if (peerNo === undefined) continue;
      if (selectedSet.has(peerNo)) {
        if (selected.indexOf(number) > selected.indexOf(peerNo)) connections |= side;
      } else if (hasExactExistingPeer(existing, source[peerNo - 1], input, dx, dy, side)) {
        connections |= side;
      }
    }
    const materials = item.materials.map(material => map[material] ?? material);
    const order: ColonyBuildOrder = {
      number,
      action: 'build',
      args: { world: input.world, x: input.x + item.x, y: input.y + item.y, prefab: item.prefab, orientation: item.orientation, materials },
      footprint: { offsets: item.footprint.map(([x, y]) => [x, y]), cells: item.footprint.map(([x, y]) => ({ x: input.x + item.x + x, y: input.y + item.y + y })) },
      ports: (item.ports ?? []).map(port => ({ ...port })),
      preview: `${item.prefab} @ ${input.x + item.x},${input.y + item.y} · ${materials.join(', ')}`,
    };
    if (item.connections !== undefined) order.args.connections = connections;
    return order;
  });

  const expectedEdges: ColonyBlueprintBatch['links']['expectedEdges'] = [];
  const includedEdges: ColonyBlueprintBatch['links']['includedEdges'] = [];
  const deferredEdges: ColonyBlueprintBatch['links']['deferredEdges'] = [];
  source.forEach((item, index) => {
    if (item.connections === undefined) return;
    for (const side of [2, 4] as const) {
      if ((item.connections & side) === 0) continue;
      const [dx, dy] = DELTA[side];
      const peerNo = selectedAt.get(`${item.layer}|${item.x + dx}|${item.y + dy}`);
      if (peerNo === undefined || (!selectedSet.has(index + 1) && !selectedSet.has(peerNo))) continue;
      const from = index + 1, to = peerNo;
      expectedEdges.push({ from, to, layer: item.layer });
      if (selectedSet.has(from) && selectedSet.has(to)) includedEdges.push({ from, to, layer: item.layer, basis: 'same-batch' });
      else if (hasExactExistingPeer(existing, source[selectedSet.has(from) ? to - 1 : from - 1], input,
        selectedSet.has(from) ? dx : -dx, selectedSet.has(from) ? dy : -dy, selectedSet.has(from) ? side : OPPOSITE[side]))
        includedEdges.push({ from, to, layer: item.layer, basis: 'visible-existing' });
      else deferredEdges.push({ from, to, layer: item.layer, reason: existingPeerExistsAtExpectedCell(existing,
        source[selectedSet.has(from) ? to - 1 : from - 1], input) ? 'missing-or-mismatched-existing' : 'other-batch' });
    }
  });
  const directory = hydraSlimDirectory().text;
  return {
    blueprintId: 'hydra_slim', fingerprint: FINGERPRINT, size: [...SOURCE.size], origin: [input.x, input.y], selected,
    directory,
    steps: [SOURCE.notes.construction, SOURCE.notes.startup, ...SOURCE.markers.map(m => `${m.number}. ${m.note}`)],
    markers: SOURCE.markers.map(marker => ({ ...marker })), orders,
    links: { expectedEdges, includedEdges, deferredEdges, autoContinuation: false },
  };
}

function validateExisting(rows: readonly RouteCell[], world: number): Map<string, RouteCell['layers'][string]> {
  if (!Array.isArray(rows)) throw new Error('existing must be a native layers result array');
  const result = new Map<string, RouteCell['layers'][string]>();
  for (const cell of rows) {
    if (!cell || !Number.isSafeInteger(cell.x) || cell.x < 0 || !Number.isSafeInteger(cell.y) || cell.y < 0 ||
        !Number.isSafeInteger(cell.world) || typeof cell.visible !== 'boolean' || !cell.layers || typeof cell.layers !== 'object')
      throw new Error('Malformed native layers result');
    if (!cell.visible || cell.world !== world) continue;
    for (const [layer, value] of Object.entries(cell.layers)) {
      if (!isNativeLayer(value))
        throw new Error('Malformed native layer entry');
      const key = `${layer}|${cell.x}|${cell.y}`;
      if (result.has(key)) throw new Error(`Duplicate native layers entry ${key}`);
      result.set(key, value);
    }
  }
  return result;
}

function isNativeLayer(value: unknown): value is RouteCell['layers'][string] {
  if (!value || typeof value !== 'object') return false;
  const layer = value as Record<string, unknown>;
  return typeof layer.prefab === 'string' && Number.isInteger(layer.id) &&
    [layer.connections, layer.plannedConnections].every(mask => mask === undefined ||
      (Number.isInteger(mask) && (mask as number) >= 0 && (mask as number) <= 15));
}

function existingPeerExistsAtExpectedCell(existing: Map<string, RouteCell['layers'][string]>, peer: OniBlueprintStructure,
  input: ColonyBlueprintBatchInput): boolean {
  return existing.has(`${peer.layer}|${input.x + peer.x}|${input.y + peer.y}`);
}

function hasExactExistingPeer(existing: Map<string, RouteCell['layers'][string]>, peer: OniBlueprintStructure,
  input: ColonyBlueprintBatchInput, dx: number, dy: number, side: number): boolean {
  const x = input.x + peer.x, y = input.y + peer.y;
  const candidate = existing.get(`${peer.layer}|${x}|${y}`);
  if (!candidate || !isSameUtilityFamily(peer) || (candidate.prefab !== peer.prefab && candidate.prefab !== `${peer.prefab}UnderConstruction`)) return false;
  return Math.abs(dx) + Math.abs(dy) === 1 && (OPPOSITE[side] !== undefined);
}

function isSameUtilityFamily(item: OniBlueprintStructure): boolean {
  return item.kind === 'wire' || item.kind === 'pipe';
}
