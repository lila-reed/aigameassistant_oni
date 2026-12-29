using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>仅统计一次读数。墙两侧格温之差不能直接换算成热流量。</summary>
    internal static class RoomHeat
    {
        internal sealed class Cell
        {
            internal bool SameRoom;
            // 仅用于本次查询内判断两面外侧是否同室，永不序列化引擎对象。
            internal object RoomKey;
            internal string Barrier, Element;
            internal float? Kelvin, MassKg;
        }

        internal sealed class Packet
        {
            internal int Index;
            internal string Zone;
            internal string Medium;
            internal string Prefab;
            internal string Element;
            internal float? MassKg, SpecificHeat;
            internal float? PipeK;
            internal float? CellK;
            internal float? Kelvin;
        }

        internal static bool Valid(float? temp)
        {
            return temp.HasValue && temp.Value > 0 && !float.IsInfinity(temp.Value);
        }

        // 两端必须是已揭示、有质量且温度可用的环境格。保留微量气体原值，不按颜色或温差估计热流。
        internal static JObject Pair(int inside, int outside, int width, Cell from, Cell to, IEnumerable<string> barriers)
        {
            return new JObject {
                ["inside"] = new JArray(inside % width, inside / width),
                ["outside"] = new JArray(outside % width, outside / width),
                ["insideK"] = from.Kelvin.Value, ["outsideK"] = to.Kelvin.Value,
                ["insideElement"] = from.Element, ["outsideElement"] = to.Element,
                ["insideMassKg"] = from.MassKg, ["outsideMassKg"] = to.MassKg,
                ["via"] = new JArray(barriers),
                ["outsideMinusInsideK"] = (double)to.Kelvin.Value - from.Kelvin.Value
            };
        }

        /// <summary>从室内格垂直穿过最多三格实体墙或门。遇未显示格、真空、同室回折立即停止。</summary>
        internal static JArray Sides(IEnumerable<int> room, int width, Func<int, Cell> sample, HashSet<int> rim)
        {
            var sides = new JArray();
            int[] sorted = room.Distinct().OrderBy(c => c).ToArray();
            foreach (var dir in new[] { ("up", width), ("down", -width), ("left", -1), ("right", 1) })
            {
                int visible = 0, pairs = 0, insulated = 0;
                JObject largest = null, other = null;
                double max = -1, second = -1;
                foreach (int origin in sorted)
                {
                    var from = sample(origin);
                    if (from == null || !from.SameRoom) continue;
                    var via = new List<string>(3);
                    for (int step = 1; step <= 4; step++)
                    {
                        int dst = origin + step * dir.Item2;
                        if (dst < 0 || (Math.Abs(dir.Item2) == 1 && dst / width != origin / width)) break;
                        var to = sample(dst);
                        if (to == null || to.SameRoom) break;
                        if (step == 1)
                        {
                            visible++;
                            if (to.Barrier != null) rim.Add(dst);
                        }
                        if (to.Barrier != null)
                        {
                            via.Add(to.Barrier);
                            continue;
                        }
                        if (!Valid(from.Kelvin) || !Valid(to.Kelvin)) break;
                        pairs++;
                        bool hasInsulation = via.Contains("InsulationTile");
                        if (hasInsulation) insulated++;
                        double delta = (double)to.Kelvin.Value - from.Kelvin.Value;
                        double magnitude = Math.Abs(delta);
                        if (magnitude > max || (!hasInsulation && magnitude > second))
                        {
                            var path = Pair(origin, dst, width, from, to, via);
                            if (magnitude > max) { max = magnitude; largest = path; }
                            if (!hasInsulation && magnitude > second) { second = magnitude; other = path; }
                        }
                        break;
                    }
                }
                if (visible == 0) continue;
                var side = new JObject {
                    ["direction"] = dir.Item1, ["visibleEdges"] = visible,
                    ["pairedEdges"] = pairs, ["pairedWithInsulationTile"] = insulated
                };
                if (largest != null) side["greatestContrast"] = largest;
                if (other != null && !ReferenceEquals(largest, other)) side["withoutInsulationTile"] = other;
                sides.Add(side);
            }
            return sides;
        }

        // 同一种元素的库存按质量加权。无效温度仍占库存，未测比热的包不允许生成偏小的总热容。
        private static void AddInventory(JObject row, IEnumerable<Packet> group)
        {
            double kg = 0, measured = 0, weighted = 0, capacity = 0;
            bool complete = true;
            foreach (var p in group)
            {
                if (string.IsNullOrEmpty(p.Element) || !Valid(p.MassKg)) continue;
                double mass = p.MassKg.Value;
                kg += mass;
                if (Valid(p.Kelvin))
                {
                    measured += mass;
                    weighted += mass * p.Kelvin.Value;
                }
                if (Valid(p.SpecificHeat)) capacity += mass * p.SpecificHeat.Value;
                else complete = false;
            }
            if (kg <= 0) return;
            var inventory = new JObject { ["kg"] = kg, ["measuredKg"] = measured };
            if (measured > 0) inventory["massWeightedK"] = weighted / measured;
            if (complete) inventory["heatCapacityKDTUPerK"] = capacity;
            row["inventory"] = inventory;
        }

        // 同格比较管包、管体和环境。保留极值的实际三温，严禁用不同格的中位数相减推算热流。
        private static void AddTemperatureOrder(JObject row, IEnumerable<Packet> group, int width)
        {
            int n = 0, fromPacket = 0, fromCell = 0;
            Packet extreme = null;
            float gap = 0f;
            foreach (var p in group)
            {
                if (p.Medium == "solid" || !Valid(p.Kelvin) || !Valid(p.PipeK) || !Valid(p.CellK)) continue;
                float packet = p.Kelvin.Value, pipe = p.PipeK.Value, cell = p.CellK.Value;
                n++;
                if (packet > pipe && pipe > cell) fromPacket++;
                if (cell > pipe && pipe > packet) fromCell++;
                float delta = packet - cell;
                if (extreme == null || Math.Abs(delta) > Math.Abs(gap) ||
                    (Math.Abs(delta) == Math.Abs(gap) && p.Index < extreme.Index))
                {
                    extreme = p;
                    gap = delta;
                }
            }
            if (extreme == null) return;
            row["temperatureOrder"] = new JObject
            {
                ["valid"] = n,
                ["packetAbovePipeAboveCell"] = fromPacket,
                ["cellAbovePipeAbovePacket"] = fromCell,
                ["greatestGap"] = new JObject
                {
                    ["at"] = new JArray(extreme.Index % width, extreme.Index / width),
                    ["packetK"] = extreme.Kelvin.Value,
                    ["pipeK"] = extreme.PipeK.Value,
                    ["cellK"] = extreme.CellK.Value,
                    ["packetMinusCellK"] = gap
                }
            };
        }

        /// <summary>房内与紧邻墙内分开，同种管件按内容物分组。没有进行管网连通性推断。</summary>
        internal static void AddPackets(JObject result, IEnumerable<Packet> pipes, int width, int offset, int limit)
        {
            var groups = pipes.GroupBy(p => new { p.Zone, p.Medium, p.Prefab, p.Element })
                .OrderBy(g => g.Key.Element == null)
                .ThenBy(g => g.Key.Zone, StringComparer.Ordinal)
                .ThenBy(g => g.Key.Medium, StringComparer.Ordinal)
                .ThenBy(g => g.Key.Prefab, StringComparer.Ordinal)
                .ThenBy(g => g.Key.Element, StringComparer.Ordinal).ToList();
            var rows = new JArray();
            foreach (var group in groups.Skip(offset).Take(limit))
            {
                var row = new JObject {
                    ["zone"] = group.Key.Zone, ["medium"] = group.Key.Medium, ["prefab"] = group.Key.Prefab,
                    ["element"] = group.Key.Element == null ? JValue.CreateNull() : new JValue(group.Key.Element),
                    ["count"] = group.Count()
                };
                var known = group.Where(p => Valid(p.Kelvin)).ToDictionary(p => p.Index, p => p.Kelvin.Value);
                row["temperature"] = HabitatMath.Temperature(known.Keys, width, c => known[c]);
                AddInventory(row, group);
                AddTemperatureOrder(row, group, width);
                rows.Add(row);
            }
            result["total"] = groups.Count;
            result["items"] = rows;
            long next = (long)offset + limit;
            result["hasMore"] = next < groups.Count;
            if (next < groups.Count) result["nextOffset"] = (int)next;
        }
    }
}
