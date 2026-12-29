using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>将模拟时间和原生事件接入复盘，离开存档即断开。异常不阻止游戏更新及 MCP 暂停。</summary>
    internal static class ReplayGame
    {
        private static bool failed;
        private static int tubeCacheFrame = -1;
        private static readonly Dictionary<int, int[]> tubeOccupants = new Dictionary<int, int[]>();
        private static McpReplay Replay => Mod.Bridge.replay;

        internal static void Init(string folder)
        {
            Replay.Load(folder);
            Replay.Read = Read;
            Replay.Element = value => ((SimHashes)value).ToString();
            Replay.Changed = Connect;
            Application.quitting += Close;
        }

        internal static void Close()
        {
            try { Replay.Close(); }
            catch (Exception error) { Report(error); }
        }

        private static void Report(Exception error)
        {
            if (!failed) Debug.LogWarning("[Lila.OniMcp] Replay failed: " + error);
            failed = true;
        }

        /// <summary>读档初始化和开关变化时才建立委托。禁用时不构造 JSON。</summary>
        private static void Connect()
        {
            bool online = Replay.log.Session != null;
            bool baseline = ReplayMachines.Device == null && online && Replay.Device;
            ReplayHooks.Crew = online && Replay.Crew ? (Action<JObject>)Crew : null;
            ReplayHooks.Device = ReplayMachines.Device = online && Replay.Device ? (Action<JObject>)Device : null;
            if (ReplayHooks.Device == null) ReplayHooks.Reset();
            if (baseline) ReplayMachines.Sample();
        }

        private static void Crew(JObject data) => Replay.log.Append(GameClock.Instance.GetTimeAsDouble(), "crew", data);
        private static void Device(JObject data) => Replay.log.Append(GameClock.Instance.GetTimeAsDouble(), "device", data);

        /// <summary>采样间隔以游戏秒计。即使调高速度，每帧最多检查一次，跳过不可重建的中间状态。</summary>
        internal static void Tick()
        {
            try
            {
                var identity = Mod.Bridge.identity;
                var log = Replay.log;
                var now = GameClock.Instance.GetTimeAsDouble();
                Replay.World = ClusterManager.Instance.activeWorldId;
                if (log.Session != identity.Session || identity.SaveId != null && log.Save != identity.SaveId)
                {
                    if (log.Session == identity.Session && log.Save == log.Session) log.Bind(identity.SaveId);
                    else
                    {
                        if (log.Session != null) Replay.Close();
                        Replay.Open(identity.SaveId, identity.Session, now);
                    }
                }
                Replay.Tick(now);
            }
            catch (Exception error) { Report(error); }
        }

        /// <summary>和普通地图读取共用可见性语义。质量到克，温度到 0.1 K。</summary>
        private static McpReplay.Content? Read(int world, int x, int y, string layer)
        {
            if (x < 0 || y < 0 || x >= Grid.WidthInCells || y >= Grid.HeightInCells) return null;
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell)) return null;
            var data = new McpReplay.Content { present = true };
            if (layer == null)
            {
                data.material = true;
                data.element = (int)Grid.Element[cell].id;
                data.massKg = Grid.Mass[cell]; data.temperatureK = Grid.Temperature[cell];
                data.diseaseIdx = Grid.DiseaseIdx[cell]; data.diseaseCount = Grid.DiseaseCount[cell];
            }
            else
            {
                if (layer == "gas" || layer == "liquid")
                {
                    var flow = layer == "gas" ? Game.Instance.gasConduitFlow : Game.Instance.liquidConduitFlow;
                    if (flow == null || !flow.HasConduit(cell)) return new McpReplay.Content();
                    var c = flow.GetContents(cell);
                    data.material = true;
                    data.element = (int)c.element; data.massKg = c.mass; data.temperatureK = c.temperature;
                    data.diseaseIdx = c.diseaseIdx; data.diseaseCount = c.diseaseCount;
                }
                else if (layer == "solid")
                {
                    var flow = Game.Instance.solidConduitFlow;
                    if (flow == null || !flow.HasConduit(cell)) return new McpReplay.Content();
                    data.connections = (int)flow.networkMgr.GetConnections(cell, false);
                    var primary = SolidCargo(flow, cell);
                    if (primary == null || primary.Mass <= 0f) return data;
                    data.material = true;
                    data.element = (int)primary.ElementID; data.massKg = primary.Mass;
                    data.temperatureK = primary.Temperature;
                    data.diseaseIdx = primary.DiseaseIdx; data.diseaseCount = primary.DiseaseCount;
                }
                else if (layer == "logic")
                {
                    var logic = ReadLogic(cell);
                    if (!logic.HasValue) return new McpReplay.Content();
                    data.signal = logic.Value.signal;
                    data.connections = logic.Value.connections;
                }
                else if (layer == "tube")
                {
                    if (!Grid.HasTube[cell]) return new McpReplay.Content();
                    data.connections = (int)Game.Instance.travelTubeSystem.GetConnections(cell, false);
                    data.travelers = TubeOccupants(cell);
                }
                else return null;
            }
            data.massKg = Math.Round(data.massKg, 3);
            data.temperatureK = Math.Round(data.temperatureK, 1);
            if (data.diseaseCount == 0) data.diseaseIdx = 0;
            return data;
        }

        /// <summary>读取已核实存在的运输轨道当前载荷。空轨不代入假温度。</summary>
        internal static PrimaryElement SolidCargo(SolidConduitFlow flow, int cell)
        {
            var item = flow.GetPickupable(flow.GetContents(cell).pickupableHandle);
            return item == null ? null : item.GetComponent<PrimaryElement>();
        }

        /// <summary>读取可见且已建成的逻辑线，复用于管网快照和复盘。</summary>
        internal static LogicPipeSnapshot? ReadLogic(int cell)
        {
            if (cell < 0 || cell >= Grid.WidthInCells * Grid.HeightInCells ||
                !Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)) return null;
            GameObject wire = Grid.Objects[cell, (int)ObjectLayer.LogicWire] ??
                Grid.Objects[cell, (int)ObjectLayer.LogicWireTile] ?? Grid.Objects[cell, (int)ObjectLayer.ReplacementLogicWire];
            if (wire == null || wire.GetComponent<BuildingUnderConstruction>() != null) return null;
            var prefab = wire.GetComponent<KPrefabID>();
            var network = Game.Instance.logicCircuitManager?.GetNetworkForCell(cell);
            var visual = wire.GetComponent<KAnimGraphTileVisualizer>();
            int signal = network == null ? LogicCircuitNetwork.UNINITIALIZED_LOGIC_STATE : network.OutputValue;
            return LogicPipeSnapshot.Create(
                prefab == null ? wire.name : prefab.PrefabTag.Name,
                signal,
                LogicCircuitNetwork.UNINITIALIZED_LOGIC_STATE,
                visual == null ? 0 : (int)visual.Connections);
        }

        /// <summary>在同一 Unity 帧内缓存一次在管道内移动的复制人，避免每格重复扫描。</summary>
        private static int[] TubeOccupants(int cell)
        {
            if (tubeCacheFrame != Time.frameCount)
            {
                tubeCacheFrame = Time.frameCount;
                tubeOccupants.Clear();
                foreach (var dupe in Components.LiveMinionIdentities.Items)
                {
                    if (dupe == null) continue;
                    var navigator = dupe.GetComponent<Navigator>();
                    if (navigator == null || navigator.CurrentNavType != NavType.Tube) continue;
                    int at = Grid.PosToCell(navigator);
                    if (at < 0 || at >= Grid.CellCount || !Grid.IsWorldValidCell(at)) continue;
                    int id = dupe.GetComponent<KPrefabID>()?.InstanceID ?? 0;
                    if (id == 0) continue;
                    if (!tubeOccupants.TryGetValue(at, out var ids)) tubeOccupants[at] = ids = Array.Empty<int>();
                    tubeOccupants[at] = ids.Append(id).OrderBy(value => value).ToArray();
                }
            }
            return tubeOccupants.TryGetValue(cell, out var result) ? result : Array.Empty<int>();
        }
    }
}
