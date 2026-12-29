using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>已揭示管道的结构图。普通管要求连接位相向，桥显式区分入口和出口。</summary>
    internal sealed class PipeTopology
    {
        internal sealed class Node
        {
            internal int Connections;
            internal int? PermittedOutputs;
            internal int? BridgeOut;
            internal int? BridgeIn;
            internal string Prefab;
            internal string Element;
            internal float? Temperature, MassKg;
            internal bool? Registered = true;
            internal bool Broken;
            internal int? HitPoints, MaxHitPoints, BuildingId;
            internal float? MaterialK;
            internal bool Usable => Registered == true && !Broken;
            internal bool Worn => !Broken && HitPoints > 0 && HitPoints < MaxHitPoints;
            internal readonly List<JObject> Ports = new List<JObject>();

            // 同一设备可同时占管口、建筑、地基等层。在一个管格内只展开一次，
            // 不能跨格去重，否则同机另一格的入口或桥输出会消失。
            private HashSet<int> devices;
            internal bool ClaimDevice(int instanceId)
            {
                if (devices == null) devices = new HashSet<int>();
                return devices.Add(instanceId);
            }
        }

        internal readonly Dictionary<int, Node> Cells = new Dictionary<int, Node>();
        private readonly Dictionary<int, Node> blocked = new Dictionary<int, Node>();
        private readonly Dictionary<int, List<int>> next = new Dictionary<int, List<int>>();
        private readonly Dictionary<int, List<int>> prior = new Dictionary<int, List<int>>();
        internal bool Truncated { get; private set; }
        private readonly int width;

        // 左 1、右 2、上 4、下 8。坐标不允许水平绕行到相邻行。
        internal PipeTopology(int start, int width, int capacity, Func<int, Node> sample)
        {
            if (width < 1 || capacity < 1 || start < 0) throw new ArgumentOutOfRangeException();
            this.width = width;
            var known = new Dictionary<int, Node>();
            Node Read(int cell)
            {
                if (cell < 0) return null;
                if (!known.TryGetValue(cell, out var node)) known.Add(cell, node = sample(cell));
                return node;
            }

            Node root = Read(start);
            if (root == null) return;
            var queue = new Queue<int>();
            bool Include(int cell, Node node)
            {
                if (!node.Usable) { blocked[cell] = node; return false; }
                if (Cells.ContainsKey(cell)) return true;
                if (Cells.Count >= capacity) { Truncated = true; return false; }
                Cells.Add(cell, node);
                next.Add(cell, new List<int>());
                prior.Add(cell, new List<int>());
                queue.Enqueue(cell);
                return true;
            }

            void Connect(int from, int to)
            {
                if (next[from].Contains(to)) return;
                next[from].Add(to);
                prior[to].Add(from);
            }

            Include(start, root);
            while (queue.Count != 0)
            {
                int cell = queue.Dequeue();
                Node current = Cells[cell];
                void Neighbor(int to, int mask, int other)
                {
                    if ((current.Connections & mask) == 0) return;
                    var node = Read(to);
                    if (node == null || (node.Connections & other) == 0 || !Include(to, node)) return;
                    Connect(cell, to);
                    Connect(to, cell);
                }
                if (cell % width > 0) Neighbor(cell - 1, 1, 2);
                if (cell % width < width - 1) Neighbor(cell + 1, 2, 1);
                Neighbor(cell + width, 4, 8);
                Neighbor(cell - width, 8, 4);
                if (current.BridgeOut is int end)
                {
                    var node = Read(end);
                    if (node?.BridgeIn == cell && Include(end, node)) Connect(cell, end);
                }
                if (current.BridgeIn is int begin)
                {
                    var node = Read(begin);
                    if (node?.BridgeOut == cell && Include(begin, node)) Connect(begin, cell);
                }
            }
        }

        /// <summary>
        /// 分开报告管身和流网。只计已读分量和相向连接的第一处故障，不穿过坏管探路。
        /// 同一格可同时损坏且脱网。明细截断不改变按异常格去重的总数。
        /// </summary>
        internal JObject Condition(int width, int limit = 8)
        {
            if (width < 1 || limit < 0) throw new ArgumentOutOfRangeException();
            var faults = Cells.Where(p => p.Value.Worn).Concat(blocked)
                .OrderBy(p => p.Value.Broken ? 0 : p.Value.Registered == false ? 1 : p.Value.Worn ? 2 : 3)
                .ThenBy(p => p.Key).ToList();
            var items = new JArray();
            foreach (var p in faults.Take(limit))
            {
                Node n = p.Value;
                items.Add(new JObject
                {
                    ["x"] = p.Key % width, ["y"] = p.Key / width, ["prefab"] = n.Prefab,
                    ["registered"] = n.Registered, ["broken"] = n.Broken,
                    ["hitPoints"] = n.HitPoints, ["maxHitPoints"] = n.MaxHitPoints,
                    ["buildingId"] = n.BuildingId, ["materialK"] = n.MaterialK,
                    ["inNetwork"] = Cells.ContainsKey(p.Key)
                });
            }
            return new JObject
            {
                ["broken"] = faults.Count(p => p.Value.Broken),
                ["worn"] = faults.Count(p => p.Value.Worn),
                ["unregistered"] = faults.Count(p => p.Value.Registered == false),
                ["unknown"] = faults.Count(p => !p.Value.Registered.HasValue),
                ["total"] = faults.Count, ["limited"] = faults.Count > limit, ["items"] = items
            };
        }

        // 质量按可见结构分量清点。桥另一侧的存量不一定能流到起点。
        // 只对普通接收端口再查有向路径，不根据端口数推断消费量。
        internal JObject Inventory(int start, int limit = 8, Dictionary<int, int> directed = null)
        {
            if (limit < 0) throw new ArgumentOutOfRangeException(nameof(limit));
            var reached = directed ?? Paths(start);
            int empty = 0, missing = 0, inputs = 0, reachable = 0;
            double total = 0;
            var amounts = new Dictionary<string, (int packets, double kg)>(StringComparer.Ordinal);
            foreach (var p in Cells)
            {
                var node = p.Value;
                foreach (var entry in node.Ports)
                {
                    if ((string)entry["kind"] != "port" || (string)entry["direction"] != "input") continue;
                    inputs++;
                    if (reached.ContainsKey(p.Key)) reachable++;
                }
                if (node.Element == null) { empty++; continue; }
                double kg = node.MassKg.GetValueOrDefault();
                if (!(kg > 0) || double.IsInfinity(kg)) { missing++; kg = 0; }
                total += kg;
                amounts.TryGetValue(node.Element, out var current);
                amounts[node.Element] = (current.packets + 1, current.kg + kg);
            }
            var groups = amounts.OrderByDescending(pair => pair.Value.kg)
                .ThenBy(pair => pair.Key, StringComparer.Ordinal);
            return new JObject
            {
                ["emptyCells"] = empty, ["unknownMassPackets"] = missing, ["massKg"] = total,
                ["inputPorts"] = inputs, ["reachableInputPorts"] = reachable,
                ["elementCount"] = amounts.Count, ["limited"] = amounts.Count > limit,
                ["items"] = new JArray(groups.Take(limit).Select(group => new JObject
                {
                    ["element"] = group.Key, ["packets"] = group.Value.packets, ["massKg"] = group.Value.kg
                }))
            };
        }

        // 只在内存图中略过所选管格，不调整游戏对象、管网缓存或建筑。
        internal Dictionary<int, int> Paths(int start, bool reverse = false, int? omit = null, bool permittedOnly = false)
        {
            var parent = new Dictionary<int, int>();
            if (!Cells.ContainsKey(start) || start == omit) return parent;
            var queue = new Queue<int>();
            queue.Enqueue(start);
            parent[start] = start;
            var adj = reverse ? prior : next;
            while (queue.Count > 0)
            {
                int cell = queue.Dequeue();
                foreach (int to in adj[cell])
                {
                    if (to == omit || parent.ContainsKey(to)) continue;
                    if (permittedOnly && !(reverse ? Permits(to, cell) : Permits(cell, to))) continue;
                    parent[to] = cell;
                    queue.Enqueue(to);
                }
            }
            return parent;
        }

        // 普通边取实际来源格的出流方向位。桥内部跨格由成对端口决定，不能用桥下管道代替。
        private bool Permits(int from, int to)
        {
            var node = Cells[from];
            if (node.BridgeOut == to && Cells[to].BridgeIn == from) return true;
            if (!node.PermittedOutputs.HasValue) return false;
            int delta = to - from;
            int mask = delta == width ? 4 : delta == -width ? 8 : delta == 1 ? 2 : delta == -1 ? 1 : 0;
            return (node.PermittedOutputs.Value & mask) != 0;
        }

        internal bool IsLooseEnd(int cell)
        {
            return !Truncated && Cells[cell].Ports.Count == 0 &&
                next[cell].Union(prior[cell]).Take(2).Count() < 2;
        }

        // 两只表都量指定格向相邻格的流出。区间库存严格不含起点，含终点。
        // 只报告可见路径上的异常。无异常也不能保证两次查询之间没改管。
        private JObject Section(List<int> path)
        {
            int count = path.Count, start = path[0], end = path[count - 1];
            bool Bridge(int a, int b) => Cells[a].BridgeOut == b && Cells[b].BridgeIn == a;
            int Step(int a, int b)
            {
                int d = b - a;
                return d == width ? 4 : d == -width ? 8 : d == 1 ? 2 : d == -1 ? 1 : 0;
            }
            int Departure(int c)
            {
                int mask = Cells[c].PermittedOutputs ?? 0;
                return mask == 1 || mask == 2 || mask == 4 || mask == 8 ? mask : 0;
            }

            int first = Departure(start), last = Departure(end);
            bool ordinary = count >= 2 && first != 0 && last != 0 && !Bridge(start, path[1]) &&
                first == Step(start, path[1]) && Cells[end].BridgeOut == null &&
                next[end].Any(t => t != path[count - 2] && !Bridge(end, t) && Step(end, t) == last);
            int ports = 0, branches = 0, uncertain = 0, missing = 0, empty = 0;
            double kg = 0, kgK = 0;
            var types = new HashSet<string>(StringComparer.Ordinal);
            for (int i = 1; i < count; i++)
            {
                int c = path[i], previous = path[i - 1];
                var n = Cells[c];
                ports += n.Ports.Count(p => (string)p["kind"] == "port");
                // 逐边核对来源格。桥的输入端没有普通出流位也可通过桥。
                int attached = 0;
                foreach (int t in next[c]) if (!Bridge(c, t)) attached |= Step(c, t);
                if (!n.PermittedOutputs.HasValue || (n.Connections & 15) != attached ||
                    (n.BridgeIn.HasValue && !prior[c].Contains(n.BridgeIn.Value)) ||
                    (n.BridgeOut.HasValue && !next[c].Contains(n.BridgeOut.Value))) uncertain++;
                if (prior[c].Any(t => t != previous && Permits(t, c)) ||
                    (i + 1 < count && next[c].Any(t => t != path[i + 1] && Permits(c, t)))) branches++;

                if (n.Element == null) { empty++; continue; }
                types.Add(n.Element);
                double m = n.MassKg.GetValueOrDefault(), k = n.Temperature.GetValueOrDefault();
                if (!(m > 0 && k > 0) || double.IsInfinity(m) || double.IsInfinity(k)) { missing++; continue; }
                kg += m;
                kgK += m * k;
            }

            return new JObject
            {
                ["cells"] = count - 1, ["startIncluded"] = false, ["endIncluded"] = count > 1,
                ["ordinaryEnds"] = ordinary, ["startDirection"] = first, ["endDirection"] = last,
                ["sideFlowCells"] = branches, ["devicePorts"] = ports, ["uncertainCells"] = uncertain,
                ["emptyCells"] = empty, ["unknownPackets"] = missing, ["elementCount"] = types.Count,
                ["element"] = types.Count == 1 ? types.First() : null,
                ["massKg"] = kg, ["massTimesKelvin"] = kgK
            };
        }

        internal JObject Route(Dictionary<int, int> parent, int target, int width, bool section = false)
        {
            if (!parent.ContainsKey(target))
                return new JObject { ["found"] = false };
            var path = new List<int>();
            for (int cell = target; ; cell = parent[cell])
            {
                path.Add(cell);
                if (parent[cell] == cell) break;
            }
            path.Reverse();
            var points = new JArray();
            int bridges = 0, turns = 0;
            for (int i = 0; i < path.Count; i++)
            {
                int c = path[i];
                bool bridge = i + 1 < path.Count && Cells[c].BridgeOut == path[i + 1];
                if (bridge) bridges++;
                if (i == 0 || i == path.Count - 1 || bridge || Cells[path[i - 1]].BridgeOut == c ||
                    c - path[i - 1] != path[i + 1] - c)
                {
                    turns++;
                    if (points.Count < 24) points.Add(new JArray(c % width, c / width));
                }
            }
            var result = new JObject
            {
                ["found"] = true, ["pipeCells"] = path.Count, ["bridges"] = bridges,
                ["waypoints"] = points, ["waypointsTruncated"] = turns > points.Count
            };
            if (section) result["section"] = Section(path);
            return result;
        }
    }
}
