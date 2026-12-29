using System;
using System.Collections.Generic;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只观察明确查询过的气液管格。保留同一刷新中的各笔相邻转移，不改变设备更新次序。</summary>
    internal static class PipeMeter
    {
        private static readonly List<Site> sites = new List<Site>();
        private static string fault;
        private static bool installed;
        private static long accessOrder;

        private sealed class Site
        {
            internal int World, Cell;
            internal GameObject Pipe;
            internal bool Gas;
            internal double Start, Access;
            internal long AccessOrder;
            internal double? LastStep;
            internal readonly string Id = Guid.NewGuid().ToString("N");
            internal readonly PipeSampleTotals Totals = new PipeSampleTotals();
            internal readonly List<PipeTransfer> Transfers = new List<PipeTransfer>(2);
        }

        // U60 的 StepTheSim 依次执行气、液 ConduitFlow.Sim200ms。各自的 BeginFrame 与 EndFrame
        // 在主线程夹住一次同步等待完成的管网任务。工作线程只读已发布的索引，向受锁保护的测点列表写记录。
        private sealed class Frame
        {
            internal readonly ConduitFlow.SOAInfo Owner;
            internal readonly Dictionary<int, Site> ByIndex = new Dictionary<int, Site>();
            internal volatile bool Incomplete;
            internal Frame(ConduitFlow.SOAInfo owner) { Owner = owner; }
        }
        private static volatile Frame frame;

        internal static void Install()
        {
            if (installed) return;
            try
            {
                var type = typeof(ConduitFlow.SOAInfo);
                var begin = AccessTools.Method(type, "BeginFrame", new[] { typeof(ConduitFlow) });
                var record = AccessTools.Method(type, "SetLastFlowInfo", new[] {
                    typeof(int), typeof(ConduitFlow.FlowDirections), typeof(ConduitFlow.ConduitContents).MakeByRefType()
                });
                var end = AccessTools.Method(type, "EndFrame", new[] { typeof(ConduitFlow) });
                if (begin == null || record == null || end == null)
                    throw new MissingMethodException("ConduitFlow.SOAInfo flow sampling");
                var owner = new Harmony("Lila.OniMcp.PipeMeter");
                owner.Patch(begin, postfix: new HarmonyMethod(AccessTools.Method(typeof(PipeMeter), nameof(Begin))));
                owner.Patch(record, postfix: new HarmonyMethod(AccessTools.Method(typeof(PipeMeter), nameof(Observe))));
                owner.Patch(end, postfix: new HarmonyMethod(AccessTools.Method(typeof(PipeMeter), nameof(Sample))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
        }

        private static void Disable(Exception error)
        {
            fault = error.GetType().Name;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] pipe_meter disabled: " + fault);
        }

        internal static void Reset() { frame = null; sites.Clear(); accessOrder = 0; }

        private static GameObject FindPipe(bool gas, int cell, int world, ConduitFlow flow)
        {
            if (flow == null || !Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell) ||
                Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell) || !flow.HasConduit(cell)) return null;
            var go = Grid.Objects[cell, (int)(gas ? ObjectLayer.GasConduit : ObjectLayer.LiquidConduit)]
                ?? Grid.Objects[cell, (int)(gas ? ObjectLayer.GasConduitTile : ObjectLayer.LiquidConduitTile)];
            if (go == null || go.GetComponent<BuildingComplete>() == null || go.GetComponent<BuildingHP>()?.IsBroken == true)
                return null;
            return go;
        }

        private static void Begin(ConduitFlow.SOAInfo __instance, ConduitFlow __0)
        {
            frame = null;
            if (!installed || fault != null || sites.Count == 0) return;
            try
            {
                var game = Game.Instance;
                var clock = GameClock.Instance;
                if (game == null || clock == null) { Reset(); return; }
                bool gas = ReferenceEquals(__0, game.gasConduitFlow);
                if (!gas && !ReferenceEquals(__0, game.liquidConduitFlow)) return;
                double now = clock.GetTimeAsDouble();
                Frame next = null;
                for (int i = sites.Count - 1; i >= 0; i--)
                {
                    Site site = sites[i];
                    if (site.Gas != gas) continue;
                    if (now < site.Start || now - site.Access > PipeSiteCapacity.LifetimeSeconds ||
                        site.Pipe == null || !ReferenceEquals(site.Pipe, FindPipe(gas, site.Cell, site.World, __0)))
                    {
                        sites.RemoveAt(i);
                        continue;
                    }
                    var conduit = __0.GetConduit(site.Cell);
                    if (conduit.idx < 0) { sites.RemoveAt(i); continue; }
                    if (next == null) next = new Frame(__instance);
                    site.Transfers.Clear();
                    next.ByIndex.Add(conduit.idx, site);
                }
                frame = next;
            }
            catch (Exception e) { Disable(e); }
        }

        // U60 同一格能向同一方向多次转移，原生方向记录会丢弃第二笔。
        // 该回调也可能在工作线程上运行。仅读入参，不访问 Unity 对象、游戏状态或日志。
        private static void Observe(ConduitFlow.SOAInfo __instance, int __0,
            ConduitFlow.FlowDirections __1, ref ConduitFlow.ConduitContents __2)
        {
            Frame current = frame;
            if (current == null || !ReferenceEquals(current.Owner, __instance)) return;
            try
            {
                if (!current.ByIndex.TryGetValue(__0, out Site site)) return;
                var transfer = new PipeTransfer(GameApi.PipeDirections((int)__1),
                    __2.element.ToString(), __2.mass, __2.temperature);
                lock (site.Transfers) site.Transfers.Add(transfer);
            }
            catch (Exception) { current.Incomplete = true; }
        }

        // 此时管网任务已结束，还未调用设备端口。用原生第一笔交叉检查本轮观察。
        private static void Sample(ConduitFlow.SOAInfo __instance, ConduitFlow __0)
        {
            Frame current = frame;
            frame = null;
            if (current == null) return;
            try
            {
                if (current.Incomplete || !ReferenceEquals(current.Owner, __instance))
                    throw new InvalidOperationException("Incomplete pipe sample");
                double now = GameClock.Instance.GetTimeAsDouble();
                foreach (var entry in current.ByIndex)
                {
                    Site site = entry.Value;
                    var conduit = __0.GetConduit(site.Cell);
                    if (conduit.idx != entry.Key) { sites.Remove(site); continue; }
                    var first = conduit.GetLastFlowInfo(__0);
                    int permitted = GameApi.PipeDirections((int)__0.GetPermittedFlow(site.Cell));
                    site.Totals.Observe(now, permitted, GameApi.PipeDirections((int)first.direction),
                        first.contents.mass, site.Transfers);
                    site.LastStep = now;
                }
            }
            catch (Exception e) { Disable(e); }
        }

        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "layer", "meterId", "afterStep", "thresholdK");
            var window = PipeWindowRequest.Read(query);
            int world = McpInput.Int(query, "world", 0, 254);
            var cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null || cluster.activeWorld != cluster.GetWorld(world))
                throw new ArgumentException("pipe_meter 仅查询当前活动世界");
            string layer = query["layer"] == null ? "liquid" : McpInput.Text(query, "layer");
            if (layer != "liquid" && layer != "gas") throw new ArgumentException("layer 仅支持 liquid、gas");
            if (!installed || fault != null) throw new InvalidOperationException("pipe_meter unavailable: " + (fault ?? "not installed"));
            int x = McpInput.Int(query, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(query, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            bool gas = layer == "gas";
            var flow = gas ? Game.Instance.gasConduitFlow : Game.Instance.liquidConduitFlow;
            var pipe = FindPipe(gas, cell, world, flow);
            if (pipe == null || flow.GetConduit(cell).idx < 0)
                throw new ArgumentException("pipe_meter 需要已揭示、完工、已注册且未损坏的管格");
            double now = GameClock.Instance.GetTimeAsDouble();
            sites.RemoveAll(s => now < s.Start || now - s.Access > PipeSiteCapacity.LifetimeSeconds || s.Pipe == null ||
                (s.Cell == cell && s.Gas == gas && !ReferenceEquals(s.Pipe, pipe)));
            var site = sites.Find(s => s.Cell == cell && s.World == world && s.Gas == gas);
            bool fresh = site == null;
            bool evicted = false;
            if (fresh)
            {
                if (sites.Count >= PipeSiteCapacity.Maximum)
                {
                    sites.RemoveAt(PipeSiteCapacity.OldestIndex(sites, s => s.AccessOrder));
                    evicted = true;
                }
                site = new Site { Cell = cell, World = world, Gas = gas, Pipe = pipe, Start = now };
                sites.Add(site);
            }
            site.Access = now;
            site.AccessOrder = PipeSiteCapacity.Touch(ref accessOrder);
            var row = site.Totals.Snapshot();
            row["group"] = "pipe_meter";
            row["world"] = world;
            row["x"] = x;
            row["y"] = y;
            row["layer"] = layer;
            row["meterId"] = site.Id;
            if (window != null) row["window"] = site.Totals.Window(window, site.Id);
            row["newMeter"] = fresh;
            row["startGameSeconds"] = site.Start;
            row["gameSeconds"] = now;
            row["lastStepGameSeconds"] = site.LastStep.HasValue ? new JValue(site.LastStep.Value) : JValue.CreateNull();
            row["permittedOutputs"] = GameApi.PipeDirections((int)flow.GetPermittedFlow(cell));
            return PipeSiteCapacity.AddStatus(row, sites.Count, evicted);
        }
    }
}
