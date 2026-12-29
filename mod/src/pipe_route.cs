using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>从管格核对可见接线。只穿过标准桥，不替机器猜内部连通性。</summary>
    internal sealed class PipeRoute
    {
        private const int Capacity = 2048;
        private readonly int world;
        private readonly string layer;
        private readonly bool includeFlow;
        private readonly ObjectLayer pipeLayer;
        private readonly ObjectLayer tileLayer;
        private readonly ObjectLayer connector;
        private readonly int width = Grid.WidthInCells;
        private readonly Dictionary<int, JArray> ports = new Dictionary<int, JArray>();

        private PipeRoute(int world, string layer, bool includeFlow)
        {
            this.world = world;
            this.layer = layer;
            this.includeFlow = includeFlow;
            if (includeFlow && layer == "solid") throw new ArgumentException("flow=true 仅支持 liquid 和 gas");
            switch (layer)
            {
                case "gas":
                    pipeLayer = ObjectLayer.GasConduit;
                    tileLayer = ObjectLayer.GasConduitTile;
                    connector = ObjectLayer.GasConduitConnection;
                    break;
                case "liquid":
                    pipeLayer = ObjectLayer.LiquidConduit;
                    tileLayer = ObjectLayer.LiquidConduitTile;
                    connector = ObjectLayer.LiquidConduitConnection;
                    break;
                case "solid":
                    pipeLayer = ObjectLayer.SolidConduit;
                    tileLayer = ObjectLayer.SolidConduitTile;
                    connector = ObjectLayer.SolidConduitConnection;
                    break;
                default: throw new ArgumentException("layer 仅支持 liquid、gas、solid");
            }
        }

        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "layer", "x", "y", "toX", "toY", "avoidX", "avoidY", "offset", "limit", "flow");
            int w = McpInput.Int(query, "world", 0, 254);
            var cluster = ClusterManager.Instance;
            var active = cluster == null ? null : cluster.activeWorld;
            if (active == null || active != cluster.GetWorld(w))
                throw new ArgumentException("pipe_route 仅查询当前活动世界");
            if (query["flow"] != null && query["flow"].Type != JTokenType.Boolean)
                throw new ArgumentException("flow must be boolean");
            var route = new PipeRoute(w, query["layer"] == null ? "liquid" : McpInput.Text(query, "layer"), (bool?)query["flow"] == true);
            int Point(string x, string y)
            {
                int cell = Grid.XYToCell(McpInput.Int(query, x, 0, Grid.WidthInCells - 1),
                    McpInput.Int(query, y, 0, Grid.HeightInCells - 1));
                if (!route.Visible(cell)) throw new ArgumentException("坐标必须是活动世界的已揭示格");
                return cell;
            }
            int start = Point("x", "y");
            int? to = query["toX"] == null && query["toY"] == null ? (int?)null : Point("toX", "toY");
            int? avoid = query["avoidX"] == null && query["avoidY"] == null ? (int?)null : Point("avoidX", "avoidY");
            return route.Snapshot(start, to, avoid, McpInput.Int(query, "offset", 0, int.MaxValue, 0),
                McpInput.Int(query, "limit", 1, 24, 8));
        }

        private bool Visible(int c) => Grid.IsValidCell(c) && Grid.IsWorldValidCell(c) &&
            Grid.WorldIdx[c] == world && Grid.IsVisible(c);

        private void Device(PipeTopology.Node node, int cell, ObjectLayer at)
        {
            var go = Grid.Objects[cell, (int)at];
            if (go == null || go.GetComponent<BuildingComplete>() == null) return;
            var b = go.GetComponent<Building>();
            if (b == null || b.Def == null || !Visible(b.GetCell())) return;
            int anchor = b.GetCell(), id = go.GetInstanceID();
            if (!node.ClaimDevice(id)) return;
            string prefab = b.Def.PrefabID;
            bool bridge = at == connector && (prefab == "LiquidConduitBridge" || prefab == "ContactConductivePipeBridge" ||
                prefab == "SolidConduitBridge" || prefab == "GasConduitBridge");
            if (!ports.TryGetValue(id, out var list))
            {
                list = BlueprintCapture.Ports(b.Def, go, b.Orientation);
                ports.Add(id, list);
            }
            int? input = null, output = null;
            foreach (var p in list)
            {
                if (!string.Equals((string)p["medium"], layer, StringComparison.OrdinalIgnoreCase)) continue;
                int x = anchor % width + (int)p["x"], y = anchor / width + (int)p["y"];
                if (x < 0 || y < 0 || x >= width || y >= Grid.HeightInCells) continue;
                int port = Grid.XYToCell(x, y);
                string dir = (string)p["direction"];
                if (bridge)
                {
                    if (dir == "input") input = port;
                    if (dir == "output") output = port;
                }
                else if (port == cell)
                    node.Ports.Add(new JObject
                    {
                        ["kind"] = "port", ["prefab"] = prefab, ["direction"] = dir,
                        ["deviceX"] = anchor % width, ["deviceY"] = anchor / width
                    });
            }
            if (input != null && output != null && input != output && Visible(input.Value) && Visible(output.Value))
            {
                if (cell == input) node.BridgeOut = output;
                if (cell == output) node.BridgeIn = input;
            }
        }

        private PipeTopology.Node Cell(int c)
        {
            if (!Visible(c)) return null;
            var go = Grid.Objects[c, (int)pipeLayer] ?? Grid.Objects[c, (int)tileLayer];
            if (go == null || go.GetComponent<BuildingComplete>() == null) return null;
            var wire = go.GetComponent<KAnimGraphTileVisualizer>();
            if (wire == null) return null;
            var node = new PipeTopology.Node
            {
                Connections = (int)wire.Connections,
                Prefab = go.GetComponent<Building>().Def.PrefabID
            };
            var game = Game.Instance;
            var rail = layer == "solid" ? game.solidConduitFlow : null;
            var line = layer == "solid" ? null : layer == "gas" ? game.gasConduitFlow : game.liquidConduitFlow;
            node.Registered = layer == "solid" ? rail?.HasConduit(c) : line?.HasConduit(c);
            var hp = go.GetComponent<BuildingHP>();
            if (hp != null)
            {
                node.Broken = hp.IsBroken;
                node.HitPoints = hp.HitPoints;
                node.MaxHitPoints = hp.MaxHitPoints;
            }
            if (!node.Usable || node.Worn)
            {
                node.BuildingId = go.GetComponent<KPrefabID>()?.InstanceID;
                node.MaterialK = go.GetComponent<PrimaryElement>()?.Temperature;
            }
            if (node.Usable && rail != null)
            {
                var cargo = ReplayGame.SolidCargo(rail, c);
                if (cargo != null && cargo.Mass > 0)
                {
                    node.Element = cargo.ElementID.ToString();
                    node.Temperature = cargo.Temperature;
                    node.MassKg = cargo.Mass;
                }
            }
            else if (node.Usable && line != null)
            {
                if (includeFlow && line.GetConduit(c).idx >= 0)
                    node.PermittedOutputs = GameApi.PipeDirections((int)line.GetPermittedFlow(c));
                var f = line.GetContents(c);
                if (f.mass > 0)
                {
                    node.Element = f.element.ToString();
                    node.Temperature = f.temperature;
                    node.MassKg = f.mass;
                }
            }
            // 先检查连接层以识别标准桥，再查同格其他设备。
            Device(node, c, connector);
            Device(node, c, ObjectLayer.Building);
            Device(node, c, ObjectLayer.FoundationTile);
            Device(node, c, ObjectLayer.AttachableBuilding);
            return node;
        }

        private JObject Snapshot(int start, int? to, int? avoid, int offset, int limit)
        {
            var graph = new PipeTopology(start, width, Capacity, Cell);
            var nodes = graph.Cells;
            var forward = graph.Paths(start);
            var reverse = graph.Paths(start, true);
            var without = avoid.HasValue ? graph.Paths(start, false, avoid) : null;
            var back = avoid.HasValue ? graph.Paths(start, true, avoid) : null;
            var permittedForward = includeFlow ? graph.Paths(start, permittedOnly: true) : null;
            var permittedReverse = includeFlow ? graph.Paths(start, reverse: true, permittedOnly: true) : null;
            var ends = new List<JObject>();
            foreach (int c in nodes.Keys.OrderBy(k => k))
            {
                var node = nodes[c];
                if (graph.IsLooseEnd(c)) node.Ports.Add(new JObject { ["kind"] = "tip" });
                foreach (var entry in node.Ports)
                {
                    entry["x"] = c % width; entry["y"] = c / width;
                    entry["fromStart"] = forward.ContainsKey(c);
                    entry["toStart"] = reverse.ContainsKey(c);
                    if (includeFlow)
                    {
                        entry["permittedFromStart"] = permittedForward.ContainsKey(c);
                        entry["permittedToStart"] = permittedReverse.ContainsKey(c);
                    }
                    if (avoid.HasValue)
                    {
                        entry["fromStartWithout"] = without.ContainsKey(c);
                        entry["toStartWithout"] = back.ContainsKey(c);
                    }
                    ends.Add(entry);
                }
            }
            var result = new JObject
            {
                ["group"] = "pipe_route", ["world"] = world, ["layer"] = layer,
                ["x"] = start % width, ["y"] = start / width, ["found"] = nodes.Count > 0,
                ["truncated"] = graph.Truncated, ["pipeCells"] = nodes.Count,
                ["condition"] = graph.Condition(width),
                ["inventory"] = graph.Inventory(start, directed: forward),
                ["bridgeCount"] = nodes.Count(p => p.Value.BridgeOut is int end && nodes.ContainsKey(end) && nodes[end].BridgeIn == p.Key),
                ["segments"] = JObject.FromObject(nodes.Values.GroupBy(n => n.Prefab).ToDictionary(g => g.Key, g => g.Count())),
                ["packets"] = JObject.FromObject(nodes.Values.Where(n => n.Element != null).GroupBy(n => n.Element)
                    .ToDictionary(g => g.Key, g => g.Count())),
                ["temperature"] = HabitatMath.Temperature(nodes.Keys.Where(c => nodes[c].Temperature.HasValue),
                    width, c => nodes[c].Temperature.Value),
                ["offset"] = offset, ["limit"] = limit, ["total"] = ends.Count,
                ["items"] = new JArray(ends.Skip(offset).Take(limit)),
                ["hasMore"] = (long)offset + limit < ends.Count,
                ["note"] = "只沿可见已建、已登记且未坏的管道。condition 包含相向连接的首个故障管格，materialK 是管材温度，异常分类可重叠。普通管双向，桥按入口到出口，其他设备不跨越。格数、包温和 inventory 存量含逆桥一侧。reachableInputPorts 仅数从起点沿桥向能抵达的普通输入口，空段不等于可接包。tip 仅为可见管端。false 只表示未在采样图找到路径，实际流向、阀门、堵塞和吞吐另查。"
            };
            if (includeFlow)
            {
                var snapshot = new JObject
                {
                    ["unknownCells"] = nodes.Values.Count(node => !node.PermittedOutputs.HasValue),
                    ["reachableCells"] = permittedForward.Count,
                    ["inputPorts"] = ends.Count(p => (string)p["direction"] == "input" && (bool)p["permittedFromStart"]),
                    ["note"] = "按当前普通管出流位和桥向查候选路径，未知位不通行。未代入假设断点。信号、包量、桥优先级、流量与到达时刻需实测。"
                };
                if (to.HasValue) snapshot["route"] = graph.Route(permittedForward, to.Value, width, section: true);
                result["flow"] = snapshot;
            }
            if ((long)offset + limit < ends.Count) result["nextOffset"] = offset + limit;
            if (avoid.HasValue)
            {
                result["avoidX"] = avoid.Value % width;
                result["avoidY"] = avoid.Value / width;
                result["avoidInScope"] = nodes.ContainsKey(avoid.Value);
            }
            if (to.HasValue)
            {
                result["toX"] = to.Value % width;
                result["toY"] = to.Value / width;
                result["route"] = graph.Route(forward, to.Value, width);
                if (avoid.HasValue) result["withoutCell"] = graph.Route(without, to.Value, width);
            }
            return result;
        }
    }
}
