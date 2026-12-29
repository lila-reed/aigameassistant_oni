using System;
using System.Collections.Generic;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只观察明确选中的轨道格，不扫描其他货物，不改网路、设备或存档。</summary>
    internal static class RailMeter
    {
        private const int MaxPairs = 12;
        private const double LifetimeSeconds = 7200d;
        private static readonly List<Pair> pairs = new List<Pair>();
        private static bool installed;
        private static string fault;
        private static SolidConduitFlow frame;

        private sealed class Pair
        {
            internal int World, From, To;
            internal GameObject RailA, RailB;
            internal string Prefab;
            internal double Start, Access;
            internal double? LastStep;
            internal bool BeforeReady;
            internal RailLoad? BeforeA, BeforeB;
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal readonly RailSampleTotals Totals = new RailSampleTotals();
        }

        internal static void Install()
        {
            if (installed) return;
            try
            {
                var end = AccessTools.Method(typeof(SolidConduitFlow.SOAInfo), "EndFrame", new[] { typeof(SolidConduitFlow) });
                if (end == null) throw new MissingMethodException("SolidConduitFlow.SOAInfo.EndFrame");
                var owner = new Harmony("Lila.OniMcp.RailMeter");
                // Sim200ms 在没有搬运的 0.2 秒步也会返回。只有本次 EndFrame 记过的表才补读。
                var tick = AccessTools.Method(typeof(SolidConduitFlow), "Sim200ms", new[] { typeof(float) });
                if (tick == null) throw new MissingMethodException("SolidConduitFlow.Sim200ms");
                owner.Patch(end, postfix: new HarmonyMethod(AccessTools.Method(typeof(RailMeter), nameof(Sample))));
                owner.Patch(tick, postfix: new HarmonyMethod(AccessTools.Method(typeof(RailMeter), nameof(Finish))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
        }

        private static void Disable(Exception error)
        {
            fault = error.GetType().Name;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] rail_meter disabled: " + fault);
        }

        internal static void Reset()
        {
            frame = null;
            pairs.Clear();
        }

        internal static GameObject FindRail(SolidConduitFlow flow, int world, int cell)
        {
            if (flow == null || !Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell) ||
                Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell) || !flow.HasConduit(cell)) return null;
            var go = Grid.Objects[cell, (int)ObjectLayer.SolidConduit] ?? Grid.Objects[cell, (int)ObjectLayer.SolidConduitTile];
            if (go == null || go.GetComponent<BuildingComplete>() == null || go.GetComponent<BuildingHP>()?.IsBroken == true)
                return null;
            return go;
        }

        private static bool Current(Pair pair, SolidConduitFlow flow, double now) =>
            now >= pair.Start && now - pair.Access <= LifetimeSeconds &&
            pair.RailA != null && pair.RailB != null &&
            ReferenceEquals(pair.RailA, FindRail(flow, pair.World, pair.From)) &&
            ReferenceEquals(pair.RailB, FindRail(flow, pair.World, pair.To));

        // 同 pipes.solid，仅取指定轨道的原生载荷。动画格可能滞后，也可能有另一个埋藏物。
        private static RailLoad? Cargo(SolidConduitFlow flow, int cell, string prefab)
        {
            var handle = flow.GetContents(cell).pickupableHandle;
            if (!handle.IsValid()) return null;
            var p = flow.GetPickupable(handle);
            if (p == null || p.storage != null) return default(RailLoad);
            var id = p.GetComponent<KPrefabID>();
            if (id == null) return default(RailLoad);
            if (id.PrefabTag.Name != prefab) return null;
            var el = p.GetComponent<PrimaryElement>();
            if (el == null || el.Element == null) return default(RailLoad);
            return new RailLoad(id.InstanceID, p.GetInstanceID(), el.ElementID.ToString(), el.Mass,
                el.Temperature, el.Element.specificHeatCapacity);
        }

        // U60 每轮轨道位移后、设备回调前，在主线程读两个断面。连续占同一格只计一次。
        private static void Sample(SolidConduitFlow __0)
        {
            if (!installed || fault != null || pairs.Count == 0) return;
            try
            {
                var game = Game.Instance;
                var clock = GameClock.Instance;
                if (game == null || clock == null) { Reset(); return; }
                if (!ReferenceEquals(__0, game.solidConduitFlow)) return;
                frame = __0;
                double now = clock.GetTimeAsDouble();
                for (int i = pairs.Count - 1; i >= 0; i--)
                {
                    var pair = pairs[i];
                    if (!Current(pair, __0, now)) { pairs.RemoveAt(i); continue; }
                    pair.BeforeA = Cargo(__0, pair.From, pair.Prefab);
                    pair.BeforeB = Cargo(__0, pair.To, pair.Prefab);
                    pair.BeforeReady = true;
                }
            }
            catch (Exception e) { Disable(e); }
        }

        // 流程中不改管网和回调顺序。补读能看见桥的输出。两次取样之间由设备直接
        // 接过又卸走的货仍可能不可见，不能把读数当成交货单。
        private static void Finish(SolidConduitFlow __instance)
        {
            if (!installed || fault != null || !ReferenceEquals(frame, __instance)) return;
            frame = null;
            try
            {
                var game = Game.Instance;
                var clock = GameClock.Instance;
                if (game == null || clock == null || !ReferenceEquals(game.solidConduitFlow, __instance))
                { Reset(); return; }
                double now = clock.GetTimeAsDouble();
                for (int i = pairs.Count - 1; i >= 0; i--)
                {
                    var pair = pairs[i];
                    if (!pair.BeforeReady) continue;
                    pair.BeforeReady = false;
                    if (!Current(pair, __instance, now)) { pairs.RemoveAt(i); continue; }
                    pair.Totals.RecordStep(now, pair.BeforeA, pair.BeforeB,
                        Cargo(__instance, pair.From, pair.Prefab), Cargo(__instance, pair.To, pair.Prefab));
                    pair.LastStep = now;
                }
            }
            catch (Exception e) { Disable(e); }
        }

        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "toX", "toY", "prefab");
            int world = McpInput.Int(query, "world", 0, 254);
            var cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null || cluster.activeWorld != cluster.GetWorld(world))
                throw new ArgumentException("rail_meter 仅查询当前活动世界");
            if (!installed || fault != null) throw new InvalidOperationException("rail_meter unavailable: " + (fault ?? "not installed"));
            int x = McpInput.Int(query, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(query, "y", 0, Grid.HeightInCells - 1);
            int toX = McpInput.Int(query, "toX", 0, Grid.WidthInCells - 1);
            int toY = McpInput.Int(query, "toY", 0, Grid.HeightInCells - 1);
            string prefab = McpInput.Text(query, "prefab");
            int from = Grid.XYToCell(x, y);
            int to = Grid.XYToCell(toX, toY);
            var flow = Game.Instance.solidConduitFlow;
            var railA = FindRail(flow, world, from);
            var railB = FindRail(flow, world, to);
            if (from == to || railA == null || railB == null)
                throw new ArgumentException("rail_meter 需要两个不同的已揭示、完工、已注册且未损坏的轨道格");
            double now = GameClock.Instance.GetTimeAsDouble();
            pairs.RemoveAll(p => !Current(p, flow, now));
            var pair = pairs.Find(p => p.World == world && p.From == from && p.To == to && p.Prefab == prefab);
            bool fresh = pair == null;
            if (fresh)
            {
                if (pairs.Count == MaxPairs) pairs.RemoveAt(0);
                pair = new Pair { World = world, From = from, To = to, Prefab = prefab,
                    RailA = railA, RailB = railB, Start = now };
                pair.Totals.Prime(Cargo(flow, from, prefab), Cargo(flow, to, prefab));
            }
            else pairs.Remove(pair);
            pair.Access = now;
            pairs.Add(pair);
            var row = pair.Totals.Snapshot();
            row["group"] = "rail_meter";
            row["world"] = world;
            row["x"] = x;
            row["y"] = y;
            row["toX"] = toX;
            row["toY"] = toY;
            row["prefab"] = prefab;
            row["meterId"] = pair.Id;
            row["newMeter"] = fresh;
            row["startGameSeconds"] = pair.Start;
            row["gameSeconds"] = now;
            row["lastStepGameSeconds"] = pair.LastStep.HasValue ? new JValue(pair.LastStep.Value) : JValue.CreateNull();
            return row;
        }
    }
}
