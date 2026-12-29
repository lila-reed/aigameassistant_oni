using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        private const int PondCellLimit = 2048;

        // 水域可以横跨多间畜舍。当前格连通性、原生水域缓存和移取设备的上次读数分别给出。
        internal static JObject ReadPond(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "station", "toX", "toY");
            int world = McpInput.Int(query, "world", 0, 254);
            if (ClusterManager.Instance == null || ClusterManager.Instance.activeWorldId != world)
                throw new InvalidOperationException("pond 仅查询当前活动世界");
            int x = McpInput.Int(query, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(query, "y", 0, Grid.HeightInCells - 1);
            if ((query["toX"] == null) != (query["toY"] == null)) throw new ArgumentException("toX 和 toY 必须成对");
            if (query["station"] != null && query["station"].Type != JTokenType.Boolean)
                throw new ArgumentException("station 必须是布尔值");
            int origin = Grid.XYToCell(x, y), start = origin;
            void RequireVisible(int cell)
            {
                if (!Grid.IsValidCell(cell) || !Visible(cell, world)) throw new ArgumentException("请指定活动世界的已揭示格");
            }
            RequireVisible(origin);
            BaggableCritterCapacityTracker tracker = null;
            HashSet<Tag> accepted = null;
            if ((bool?)query["station"] == true)
            {
                var go = Grid.Objects[origin, (int)ObjectLayer.Building];
                tracker = go?.GetComponent<BaggableCritterCapacityTracker>();
                if (tracker == null || !tracker.requireLiquidOffset || go.GetComponent<BuildingPointStraw>() == null)
                    throw new ArgumentException("station=true 需要鱼类移取点或放生点");
                int anchor = Grid.PosToCell(go);
                RequireVisible(anchor);
                start = Grid.OffsetCell(anchor, tracker.cavityOffset);
                RequireVisible(start);
                accepted = go.GetComponent<TreeFilterable>()?.AcceptedTags;
                if (accepted == null) throw new InvalidOperationException("设备的筛选尚未就绪");
            }
            int? end = null;
            if (query["toX"] != null)
            {
                end = Grid.XYToCell(McpInput.Int(query, "toX", 0, Grid.WidthInCells - 1),
                    McpInput.Int(query, "toY", 0, Grid.HeightInCells - 1));
                RequireVisible(end.Value);
            }

            var area = PondFlood.Explore(Grid.WidthInCells, Grid.HeightInCells, start, end,
                cell => FishWater.Navigable(cell, world), PondCellLimit);
            var rooms = Game.Instance?.roomProber;
            var room = rooms?.GetCavityForCell(start);
            var distinct = new HashSet<CavityInfo>();
            int inRoom = 0;
            foreach (int cell in area.Cells)
            {
                var cavity = rooms?.GetCavityForCell(cell);
                if (cavity == null) continue;
                distinct.Add(cavity);
                if (room == cavity) inRoom++;
            }
            var result = new JObject
            {
                ["world"] = world, ["x"] = x, ["y"] = y, ["start"] = PondPoint(start),
                ["startNavigable"] = area.StartNavigable, ["cells"] = area.Cells.Count,
                ["complete"] = area.Complete, ["unknownEdge"] = area.UnknownEdge,
                ["limitReached"] = area.LimitReached, ["limit"] = PondCellLimit,
                ["rooms"] = distinct.Count, ["inStartRoomCells"] = room == null ? (int?)null : inRoom,
                ["liquids"] = FluidSummary.ForCells(Grid.WidthInCells, area.Cells, Survey.FluidAt)
            };
            if (room != null)
                result["inStartRoomLiquids"] = FluidSummary.ForCells(Grid.WidthInCells,
                    area.Cells.Where(c => rooms.GetCavityForCell(c) == room), Survey.FluidAt);
            if (end.HasValue)
            {
                result["to"] = PondPoint(end.Value);
                result["endNavigable"] = area.EndNavigable;
                result["connected"] = area.Connected;
                if (area.Connected == true) result["route"] = PondRoute(area.Path);
            }
            if (tracker != null)
                result["station"] = new JObject {
                    ["prefab"] = tracker.GetComponent<KPrefabID>()?.PrefabTag.Name,
                    ["creatureLimit"] = tracker.creatureLimit, ["storedCreatureCount"] = tracker.storedCreatureCount
                };
            if (area.StartNavigable == true) DescribePondFish(result, area, start, world, room, accepted);
            return result;
        }

        private static JArray PondPoint(int cell) => new JArray(cell % Grid.WidthInCells, cell / Grid.WidthInCells);

        // 只列一条水格路径上的折点和门。鱼的寻路、门禁和栓缚状态还要另查。
        private static JObject PondRoute(List<int> path)
        {
            var points = new JArray();
            var doors = new JArray();
            int turns = 0, doorCells = 0;
            for (int i = 0; i < path.Count; i++)
            {
                int cell = path[i];
                if (i == 0 || i == path.Count - 1 || path[i + 1] - cell != cell - path[i - 1])
                {
                    if (++turns <= 32) points.Add(PondPoint(cell));
                }
                var door = Grid.Objects[cell, (int)ObjectLayer.Building]?.GetComponent<Door>();
                if (door != null && ++doorCells <= 16)
                    doors.Add(new JObject { ["cell"] = PondPoint(cell), ["prefab"] = door.GetComponent<KPrefabID>()?.PrefabTag.Name,
                        ["open"] = door.IsOpen() });
            }
            return new JObject {
                ["steps"] = path.Count - 1, ["waypoints"] = points, ["waypointsTruncated"] = turns > points.Count,
                ["doorCells"] = doorCells, ["doors"] = doors, ["doorsTruncated"] = doorCells > doors.Count
            };
        }

        private static void DescribePondFish(JObject result, PondFlood area, int start, int world,
            CavityInfo room, HashSet<Tag> accepted)
        {
            // 仅看当前位置仍在采样格中的明露活体。两个旧存档个体可能共享 InstanceID。
            var ids = new HashSet<int>();
            var live = new List<KPrefabID>();
            foreach (Brain brain in Components.Brains)
            {
                if (brain == null) continue;
                GameObject go = brain.gameObject;
                if (!ExposedAt(go, -1, area.Cells, world)) continue;
                var crowd = go.GetSMI<OvercrowdingMonitor.Instance>();
                if (crowd == null || !crowd.IsFish || go.HasTag(GameTags.Dead) || go.HasTag(GameTags.Robot)) continue;
                var pickup = go.GetComponent<Pickupable>();
                if (pickup != null && (pickup.IsEntombed || pickup.storage != null ||
                    pickup.cachedCell != Grid.PosToCell(go) || !BuriedMarkers.IsExposed(pickup, pickup.cachedCell))) continue;
                var id = go.GetComponent<KPrefabID>();
                if (id != null && ids.Add(go.GetInstanceID())) live.Add(id);
            }

            var positions = live.Select(fish =>
            {
                int cell = Grid.PosToCell(fish);
                bool bagged = fish.HasTag(GameTags.Creatures.Bagged);
                bool trapped = fish.HasTag(GameTags.Trapped);
                var where = Game.Instance?.roomProber?.GetCavityForCell(cell);
                var crowd = fish.GetSMI<OvercrowdingMonitor.Instance>();
                return new {
                    cell, tag = fish.PrefabTag, bagged, trapped, free = !bagged && !trapped,
                    space = crowd?.def?.spaceRequiredPerCreature,
                    same = room != null && room == where, outside = room != null && where != null && room != where
                };
            }).OrderBy(v => v.cell).ToList();

            var rows = new JArray();
            foreach (var g in positions.GroupBy(v => v.tag).OrderBy(v => v.Key.Name, StringComparer.Ordinal))
            {
                var other = g.FirstOrDefault(v => v.free && v.outside);
                var row = new JObject {
                    ["speciesId"] = g.Key.Name, ["visible"] = g.Count(), ["bagged"] = g.Count(v => v.bagged),
                    ["trapped"] = g.Count(v => v.trapped), ["unbaggedUntrapped"] = g.Count(v => v.free),
                    ["inStartRoom"] = room == null ? (int?)null : g.Count(v => v.same),
                    ["freeInOtherRooms"] = room == null ? (int?)null : g.Count(v => v.free && v.outside)
                };
                // 装袋会影响站点计数。已在池内的可见活体仍逐只列出空间需求。
                if (g.All(v => v.space.HasValue))
                {
                    row["requiredCells"] = g.Sum(v => (long)v.space.Value);
                    int one = g.First().space.Value;
                    if (g.All(v => v.space == one)) row["cellsPerFish"] = one;
                }
                if (other != null) row["otherRoomExample"] = PondPoint(other.cell);
                if (accepted != null) row["accepted"] = accepted.Contains(g.Key);
                rows.Add(row);
            }
            result["species"] = rows;
            result["visibleFish"] = live.Count;
            if (positions.All(v => v.space.HasValue))
                result["visibleRequiredCells"] = positions.Sum(v => (long)v.space.Value);
            if (accepted != null)
                result["station"]["visibleMatches"] = positions.Count(v => v.free && accepted.Contains(v.tag));

            // 不强制重算。只在本次闭合区域与缓存逐格相符且全部活体也核齐时读原生计数。
            var manager = FishOvercrowingManager.Instance;
            if (!area.Complete || manager == null) return;
            var pond = manager.GetPond(start);
            if (pond == null) return;
            bool sameCells = pond.cellCount == area.Cells.Count && area.Cells.All(c => manager.GetPond(c) == pond);
            result["nativeCellsMatch"] = sameCells;
            if (!sameCells || pond.fishes == null) return;
            bool sameFish = pond.fishes.Count == ids.Count && pond.fishes.All(f => f != null) &&
                ids.SetEquals(pond.fishes.Select(f => f.gameObject.GetInstanceID()));
            result["nativeFishMatch"] = sameFish;
            if (sameFish && pond.occupancy != null)
            {
                // 只读上次完成的原生分析。刷新中不报告旧空间值，也不泄露未核对的蛋。
                result["occupancyPending"] = pond.occupancy.dirty;
                if (!pond.occupancy.dirty) result["nativeRequiredCells"] = pond.occupancy.OccupiedCellCount;
            }
            if (sameFish && accepted != null)
                result["station"]["nativeMatches"] = manager.GetFishInPondCount(start, accepted);
        }
    }
}
