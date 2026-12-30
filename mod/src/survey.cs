using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>供决策用的紧凑地形与工地回读。所有操作均走原生工具。</summary>
    internal static class Survey
    {
        /// <summary>当前世界已探索格。</summary>
        private static bool Visible(int cell) => Grid.IsWorldValidCell(cell) &&
            Grid.WorldIdx[cell] == ClusterManager.Instance.activeWorldId && Grid.IsVisible(cell);

        /// <summary>同格建筑可能是施工计划、建筑或地基。</summary>
        private static Building At(int cell)
        {
            var go = Grid.Objects[cell, (int)ObjectLayer.Building] ?? Grid.Objects[cell, (int)ObjectLayer.FoundationTile];
            return go == null ? null : go.GetComponent<Building>();
        }

        /// <summary>选择基地为默认距离原点。没有打印舱的世界使用存活复制人。</summary>
        private static int Origin()
        {
            foreach (var b in Components.BuildingCompletes)
                if (b != null && b.Def.PrefabID == "Headquarters" && Visible(b.GetCell())) return b.GetCell();
            foreach (var d in Components.LiveMinionIdentities)
                if (d != null && Visible(Grid.PosToCell(d))) return Grid.PosToCell(d);
            throw new InvalidOperationException("No active colony origin");
        }

        internal static FluidSummary.Sample FluidAt(int cell)
        {
            var element = Grid.Element[cell];
            if (element == null || element.id == SimHashes.Vacuum || !(element.IsGas || element.IsLiquid)) return null;
            var building = At(cell);
            string id = building is BuildingComplete ? building.Def?.PrefabID : null;
            return new FluidSummary.Sample
            {
                Element = element.id.ToString(), State = element.IsGas ? "gas" : "liquid",
                Kg = Grid.Mass[cell], Kelvin = Grid.Temperature[cell], SpecificHeat = element.specificHeatCapacity,
                Permeable = id == "GasPermeableMembrane" || id == "MeshTile"
            };
        }

        private static JObject Fluids(int left, int bottom, int right, int top)
        {
            int seen = 0;
            var fluids = new FluidSummary();
            for (int y = bottom; y < top; y++)
            for (int x = left; x < right; x++)
            {
                int cell = Grid.XYToCell(x, y);
                if (!Visible(cell)) continue;
                seen++;
                var p = FluidAt(cell);
                if (p != null) fluids.Add(cell, p.Element, p.State, p.Kg, p.Kelvin, p.Permeable);
            }
            return new JObject
            {
                ["world"] = ClusterManager.Instance.activeWorldId,
                ["leftX"] = left, ["rightX"] = right - 1, ["bottomY"] = bottom, ["topY"] = top - 1,
                ["area"] = (top - bottom) * (right - left), ["visibleCells"] = seen,
                ["fluids"] = fluids.Rows(Grid.WidthInCells),
                ["note"] = "仅计可见格内气液，permeableKg 已含在 kg 中。管内和建筑库存另计。矩形不保证连通或密封。"
            };
        }

        /// <summary>在可见区域内寻找最近指定元素，并以每格一个字符提供建造上下文。</summary>
        internal static JObject Read(JObject query)
        {
            Only(query, "group", "x", "y", "width", "height", "element", "fluidsOnly", "connected");
            if (query["fluidsOnly"] != null && query["fluidsOnly"].Type != JTokenType.Boolean)
                throw new ArgumentException("fluidsOnly 必须为布尔值");
            bool fluidsOnly = (bool?)query["fluidsOnly"] == true;
            if (query["connected"] != null && (!fluidsOnly || query["connected"].Type != JTokenType.Boolean))
                throw new ArgumentException("connected 仅供 fluidsOnly=true 使用，必须为布尔值");
            if (fluidsOnly)
            {
                Only(query, "group", "x", "y", "width", "height", "fluidsOnly", "connected");
                if (new[] { "x", "y", "width", "height" }.Any(k => query[k] == null || query[k].Type != JTokenType.Integer))
                    throw new ArgumentException("fluidsOnly 需要整数 x、y、width、height");
            }
            var origin = Grid.CellToXY(fluidsOnly ? 0 : Origin());
            int cx = Int(query,"x",0,Grid.WidthInCells-1,origin.x);
            int cy = Int(query,"y",0,Grid.HeightInCells-1,origin.y);
            int w = Int(query,"width",1,64,35), h = Int(query,"height",1,48,25);
            int left = Math.Max(0, cx-w/2), bottom = Math.Max(0, cy-h/2);
            int right = Math.Min(Grid.WidthInCells, left+w), top = Math.Min(Grid.HeightInCells, bottom+h);
            if (fluidsOnly)
            {
                var inventory = Fluids(left, bottom, right, top);
                if ((bool?)query["connected"] == true)
                {
                    inventory["centerFluid"] = FluidSummary.FromCenter(Grid.WidthInCells, left, bottom, right, top, cx, cy, Visible, FluidAt);
                    inventory["note"] = (string)inventory["note"] + "centerFluid 是中心同元素四邻接子集，勿重复相加。partial 表示触及框边或不可见格。不能据此证明通流或密封。";
                }
                return inventory;
            }
            var rows = new JArray();
            var buriedMarkers = new JArray();
            var buildings = new JObject();
            for (int y = top-1; y >= bottom; y--)
            {
                var line = new System.Text.StringBuilder();
                for (int x = left; x < right; x++)
                {
                    int c = Grid.XYToCell(x,y);
                    if (!Visible(c)) { line.Append('?'); continue; }
                    var b = At(c);
                    if (b != null && b.Def != null && b.Def.PrefabID != "Tile")
                    {
                        var p = Grid.CellToXY(b.GetCell());
                        buildings[p.x + "," + p.y] = b.Def.PrefabID + (b is BuildingUnderConstruction ? "*" : "");
                        line.Append(b.Def.PrefabID == "Ladder" ? 'H' : 'B');
                        continue;
                    }
                    var e = Grid.Element[c];
                    if (BuriedMarkers.HasMarker(c)) buriedMarkers.Add(new JArray(x, y));
                    line.Append(Grid.Foundation[c] ? '=' : Grid.Objects[c,(int)ObjectLayer.DigPlacer] != null ? '+' :
                        e.id == SimHashes.Water ? '~' : e.IsLiquid ? '!' : e.id == SimHashes.Cuprite ? 'C' :
                        e.id == SimHashes.SandStone ? 'R' : e.id == SimHashes.Sand ? 'S' : Grid.Solid[c] ? '#' : '.');
                }
                rows.Add(y + " " + line);
            }
            var result = JObject.FromObject(new { world = ClusterManager.Instance.activeWorldId,
                origin = new { x=origin.x, y=origin.y }, leftX=left, rightX=right-1, buildings, buriedMarkers,
                legend = "rows: y then x increasing. . gas # solid R SandStone S falling Sand C Cuprite ~ Water ! other liquid = foundation B building H ladder + dig ? hidden. * planned", rows });
            if (query["element"] != null)
            {
                string element = Text(query, "element");
                if (!Enum.TryParse(element, out SimHashes id) || id.ToString() != element) throw new ArgumentException("Expected element ID");
                int best = -1, distance = int.MaxValue;
                for (int c=0; c<Grid.CellCount; c++)
                {
                    if (Grid.Element[c].id != id || !Visible(c) || Grid.Mass[c] < 1 || Grid.Foundation[c]) continue;
                    var p = Grid.CellToXY(c);
                    int d = (p.x-origin.x)*(p.x-origin.x)+(p.y-origin.y)*(p.y-origin.y);
                    if (d >= distance) continue;
                    distance = d;
                    best = c;
                }
                if (best != -1)
                {
                    var pos = Grid.CellToXY(best);
                    result["nearest"] = JObject.FromObject(new { element, x=pos.x,y=pos.y,massKg=Grid.Mass[best],
                        distanceFromOrigin=Math.Round(Math.Sqrt(distance),2) });
                }
                else result["nearest"] = JValue.CreateNull();
            }
            return result;
        }

        /// <summary>在起点周围找完工清扫器。两端都问同一台机器的当前原生覆盖表。</summary>
        internal static JObject SweeperReach(JObject args)
        {
            Only(args, "group", "x", "y", "world", "toX", "toY");
            int x = Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = Int(args, "y", 0, Grid.HeightInCells - 1);
            int toX = Int(args, "toX", 0, Grid.WidthInCells - 1);
            int toY = Int(args, "toY", 0, Grid.HeightInCells - 1);
            int world = Int(args, "world", 0, 254);
            int source = Grid.XYToCell(x, y), dest = Grid.XYToCell(toX, toY);
            if (!Visible(source) || !Visible(dest) || Grid.WorldIdx[source] != world || Grid.WorldIdx[dest] != world)
                throw new ArgumentException("Expected two visible positions in active world");
            // 原版清扫器覆盖为中心各向四格。只认本次查见的机器，不承诺远距 MOD 机械臂。
            const int radius = 4;
            var arms = new JArray();
            var seen = new HashSet<int>();
            int both = 0;
            for (int ty = Math.Max(0, y - radius); ty <= Math.Min(y + radius, Grid.HeightInCells - 1); ty++)
            for (int tx = Math.Max(0, x - radius); tx <= Math.Min(x + radius, Grid.WidthInCells - 1); tx++)
            {
                int cell = Grid.XYToCell(tx, ty);
                if (!Visible(cell)) continue;
                var building = At(cell) as BuildingComplete;
                if (building == null || !seen.Add(building.GetInstanceID())) continue;
                var arm = building.GetComponent<SolidTransferArm>();
                if (arm == null) continue;
                int anchor = building.GetCell();
                if (!Visible(anchor) || Grid.WorldIdx[anchor] != world) continue;
                var pos = Grid.CellToXY(anchor);
                if (Math.Abs(pos.x - x) > radius || Math.Abs(pos.y - y) > radius) continue;
                bool from = arm.IsCellReachable(source), to = arm.IsCellReachable(dest);
                if (from && to) both++;
                arms.Add(JObject.FromObject(new {
                    x = pos.x, y = pos.y, id = building.GetComponent<KPrefabID>()?.InstanceID,
                    from, to, operational = building.GetComponent<Operational>()?.IsOperational
                }));
            }
            return new JObject { ["group"] = "sweeper_reach", ["world"] = world, ["x"] = x, ["y"] = y,
                ["toX"] = toX, ["toY"] = toY, ["radius"] = radius, ["arms"] = arms, ["both"] = both,
                ["limits"] = "Visible complete sweepers within 4 cells per axis of source. Cached cell coverage only. Check storage offsets, filters, power and actual transfer." };
        }

        /// <summary>查拟挖支撑上方及其下落通道。一次只查一列，不穿透未知格或切换星体。</summary>
        internal static JObject FallRisk(JObject args)
        {
            Only(args, "group", "x", "y", "world", "toY");
            int x = Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = Int(args, "y", 0, Grid.HeightInCells - 1);
            int top = args["toY"] == null ? y : Int(args, "toY", y, Grid.HeightInCells - 1);
            int world = Int(args, "world", 0, 254);
            var rails = new RailSnapshot();
            return FallColumn.Estimate(world, x, y, top, h =>
            {
                if (h < 0 || h >= Grid.HeightInCells) return null;
                int cell = Grid.XYToCell(x, h);
                if (!Visible(cell) || Grid.WorldIdx[cell] != world) return null;
                var element = Grid.Element[cell];
                return new FallCell { Y = h, Element = element.id.ToString(), Mass = Grid.Mass[cell], Kelvin = Grid.Temperature[cell],
                    Solid = Grid.Solid[cell], Unstable = Grid.Solid[cell] && element.IsUnstable,
                    Foundation = Grid.Foundation[cell], Ladder = Grid.HasLadder[cell], Pole = Grid.HasPole[cell],
                    Liquid = element.IsLiquid, Dig = Grid.Objects[cell, (int)ObjectLayer.DigPlacer] != null,
                    Planned = At(cell) is BuildingUnderConstruction };
            }, h => FallSurface(Grid.XYToCell(x, h), rails));
        }

        private static IEnumerable<FallDebris> FallSurface(int cell, RailSnapshot rails)
        {
            foreach (var item in GroundStacks(cell, rails))
            {
                var primary = item.PrimaryElement;
                if (primary == null || primary.Element == null || !primary.Element.IsSolid ||
                    item.GetComponent<ElementChunk>() == null) continue;
                yield return new FallDebris { Element = primary.ElementID.ToString(),
                    Mass = primary.Mass, Kelvin = primary.Temperature };
            }
        }

        internal static IEnumerable<Pickupable> GroundStacks(int target, RailSnapshot rails)
        {
            if (!Visible(target)) yield break;
            var first = Grid.Objects[target, (int)ObjectLayer.Pickupables];
            if (first == null) yield break;
            for (var node = first.GetComponent<Pickupable>()?.objectLayerListItem; node != null; node = node.nextItem)
            {
                var go = node.gameObject;
                if (go == null) continue;
                var pickup = go.GetComponent<Pickupable>();
                if (pickup != null && pickup.storage == null && Grid.PosToCell(go) == target &&
                    pickup.GetCell() == target && BuriedMarkers.IsExposed(pickup, target) &&
                    !rails.CellOf(pickup).HasValue) yield return pickup;
            }
        }

        /// <summary>按脚下坐标和实例双重核实地面散件，不把储存或搬运前的旧坐标当成交互点。</summary>
        internal static Pickupable FindGroundStack(int target, int pickupId)
        {
            Pickupable found = null;
            foreach (var pickup in GroundStacks(target, new RailSnapshot()))
            {
                if (pickup.GetComponent<KPrefabID>()?.InstanceID != pickupId) continue;
                if (found != null && found != pickup)
                    throw new ArgumentException("Ambiguous pickupId at target");
                found = pickup;
            }
            if (found == null) throw new ArgumentException("Expected exposed ground pickupId at target. Refresh food_access or pickup_stacks.");
            return found;
        }

        /// <summary>从物品目前允许的交互格中找代价最低的可见脚位。未探明的候选不能据此判死路。</summary>
        internal static int? PickupCost(int[] cells, bool partial, Func<int, int> getCost, out int at)
        {
            at = -1;
            if (getCost == null) return null;
            int best = -1;
            foreach (int cell in cells)
            {
                int value = getCost(cell);
                if (value >= 0 && (best < 0 || value < best))
                {
                    at = cell;
                    best = value;
                }
            }
            return at < 0 && partial ? (int?)null : best;
        }

        /// <summary>只认原生拾取交互格。未揭示的位置既不读路径，也不能据此断言取不到。</summary>
        private static int[] PickupPositions(int target, Pickupable stack, out bool partial)
        {
            partial = false;
            var positions = new List<int>();
            foreach (var offset in stack.GetOffsets(target))
            {
                int cell = Grid.OffsetCell(target, offset);
                if (Visible(cell)) positions.Add(cell);
                else partial = true;
            }
            return positions.ToArray();
        }

        /// <summary>仅对准吃的人求并集。有一个可取就能确认。其余路径有未知时不报全员不可取。</summary>
        internal static bool? AnyPermittedPickup(IEnumerable<int> permitted, Func<int, int?> cost)
        {
            if (permitted == null) return null;
            bool complete = true;
            foreach (int id in permitted)
            {
                int? current = cost(id);
                if (!current.HasValue) complete = false;
                else if (current.Value >= 0) return true;
            }
            return complete ? (bool?)false : null;
        }

        /// <summary>只核对当前页的地面食物。原生组缓存还含清扫器，所以要按许可人的导航重新判断。</summary>
        internal static void AddGroundAccess(JArray page)
        {
            var crew = new Dictionary<int, Func<int, int>>();
            foreach (var person in Components.LiveMinionIdentities)
            {
                if (person == null || !Visible(Grid.PosToCell(person))) continue;
                var prefab = person.GetComponent<KPrefabID>();
                var nav = person.GetComponent<Navigator>();
                if (prefab == null || nav == null) continue;
                int id = prefab.InstanceID;
                crew[id] = crew.ContainsKey(id) ? null : (Func<int, int>)nav.GetNavigationCost;
            }
            foreach (var row in page.OfType<JObject>())
            {
                if ((string)row["location"] != "ground") continue;
                row["permittedGroundPickup"] = JValue.CreateNull();
                var permitted = row["permittedDuplicantIds"] as JArray;
                if (permitted == null) continue;
                int target = Grid.XYToCell((int)row["x"], (int)row["y"]);
                Pickupable stack;
                try { stack = FindGroundStack(target, (int)row["id"]); }
                catch (ArgumentException) { continue; } // 移动中或同格编号不唯一。
                int[] cells = PickupPositions(target, stack, out bool partial);
                bool? reachable = AnyPermittedPickup(permitted.Values<int>(), id => {
                    crew.TryGetValue(id, out var lookup);
                    return PickupCost(cells, partial, lookup, out _);
                });
                if (reachable.HasValue) row["permittedGroundPickup"] = reachable.Value;
            }
        }

        /// <summary>必查目标脚位。指定地面散件时另用其原生拾取偏移，不推断就餐许可和任务分配。</summary>
        internal static JObject Navigation(JObject args)
        {
            Only(args, "group", "x", "y", "world", "pickupId");
            int x = Int(args, "x", 0, Grid.WidthInCells - 1), y = Int(args, "y", 0, Grid.HeightInCells - 1);
            int target = Grid.XYToCell(x, y);
            int world = Int(args, "world", 0, 254);
            if (!Visible(target) || Grid.WorldIdx[target] != world)
                throw new ArgumentException("Expected visible target in active world");
            var items = new JArray();
            var result = new JObject { ["world"] = world, ["x"] = x, ["y"] = y, ["items"] = items };
            int[] candidates = null;
            bool partial = false;
            if (args["pickupId"] != null)
            {
                int id = Int(args, "pickupId", 1, int.MaxValue);
                var stack = FindGroundStack(target, id);
                candidates = PickupPositions(target, stack, out partial);
                result["pickupId"] = id;
                result["pickupPrefab"] = stack.GetComponent<KPrefabID>().PrefabTag.Name;
                result["pickupPartial"] = partial;
                result["pickupMeaning"] = "Best visible position at a native pickup offset. Null is unknown. Check diet, reservation, hazards and task before counting food.";
            }
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null) continue;
                int source = Grid.PosToCell(identity);
                if (!Visible(source) || Grid.WorldIdx[source] != world) continue;
                var prefab = identity.GetComponent<KPrefabID>();
                if (prefab == null) continue;
                var navigator = identity.GetComponent<Navigator>();
                int? cost = navigator?.GetNavigationCost(target);
                var point = Grid.CellToXY(source);
                var row = JObject.FromObject(new {
                    id = prefab.InstanceID, name = identity.GetProperName(), fromX = point.x, fromY = point.y,
                    reachable = cost.HasValue ? (bool?)(cost.Value != -1) : null, navigationCost = cost
                });
                if (candidates != null)
                {
                    Func<int, int> getCost = navigator == null ? null : (Func<int, int>)navigator.GetNavigationCost;
                    int? approach = PickupCost(candidates, partial, getCost, out int at);
                    row["pickupReachable"] = approach.HasValue ? (JToken)(at >= 0) : JValue.CreateNull();
                    row["pickupNavigationCost"] = approach.HasValue ? (JToken)approach.Value : JValue.CreateNull();
                    if (at >= 0)
                    {
                        var stance = Grid.CellToXY(at);
                        row["pickupFromX"] = stance.x;
                        row["pickupFromY"] = stance.y;
                    }
                }
                items.Add(row);
            }
            result["total"] = items.Count;
            return result;
        }

        /// <summary>读取指定位置的真实完工状态、可达性与手压泵可取水量。</summary>
        internal static JObject Facility(JObject args)
        {
            Only(args,"group","x","y","world");
            int c = Grid.XYToCell(Int(args,"x",0,Grid.WidthInCells-1),Int(args,"y",0,Grid.HeightInCells-1));
            if (!Visible(c) || Int(args,"world",0,254)!=Grid.WorldIdx[c]) throw new ArgumentException("Expected visible cell in active world");
            var b = At(c);
            var row = JObject.FromObject(new { complete=b is BuildingComplete, prefab=b?.Def?.PrefabID,
                solid=Grid.Solid[c], dig=Grid.Objects[c,(int)ObjectLayer.DigPlacer]!=null });
            if (b == null) return row;
            // 查询可能落在多格设施的任一位置，必须按真实锚点和当前朝向解释端口。
            int anchor = b.GetCell();
            if (Visible(anchor) && Grid.WorldIdx[anchor] == Grid.WorldIdx[c])
            {
                Grid.CellToXY(anchor, out int anchorX, out int anchorY);
                row["anchorX"] = anchorX;
                row["anchorY"] = anchorY;
                row["id"] = b.GetComponent<KPrefabID>()?.InstanceID;
                row["orientation"] = (b.GetComponent<Rotatable>()?.Orientation ?? Orientation.Neutral).ToString();
            }
            var priority = b.GetComponent<Prioritizable>();
            if (priority != null && priority.showIcon && priority.IsPrioritizable())
                row["priority"] = priority.GetMasterPriority().priority_value;
            var op = b.GetComponent<Operational>();
            if (op != null) row["operational"] = op.IsOperational;
            if (b is BuildingComplete && b.Def.PrefabID=="LiquidPumpingStation")
            {
                row["intakeDepth"] = PumpingStationGuide.GetDepthAvailable(b.GetCell(),b.gameObject);
                Storage storage = b.GetComponent<Storage>();
                row["waterKg"] = storage.GetAmountAvailable(new Tag("Water"));
                row["dirtyWaterKg"] = storage.GetAmountAvailable(new Tag("DirtyWater"));
                bool reachable=false;
                foreach (var d in Components.LiveMinionIdentities)
                    if (d != null && d.GetComponent<Navigator>()?.CanReach(Grid.CellAbove(b.GetCell())) == true) { reachable=true; break; }
                row["reachable"] = reachable;
            }
            return row;
        }

        /// <summary>矩形挖掘或直线建造。只处理可见格，遇到错误明确报告部分完成。</summary>
        internal static JObject Orders(string action, JObject args)
        {
            bool dig = action=="dig_area";
            if (dig) Only(args,"world","x","y","width","height");
            else Only(args,"world","x","y","x2","y2","prefab","materials");
            int world=Int(args,"world",0,254), x=Int(args,"x",0,Grid.WidthInCells-1), y=Int(args,"y",0,Grid.HeightInCells-1);
            int endX=dig ? x+Int(args,"width",1,48)-1 : Int(args,"x2",0,Grid.WidthInCells-1);
            int endY=dig ? y+Int(args,"height",1,48)-1 : Int(args,"y2",0,Grid.HeightInCells-1);
            int dx=Math.Sign(endX-x),dy=Math.Sign(endY-y);
            if (endX>=Grid.WidthInCells || endY>=Grid.HeightInCells || (Math.Abs(endX-x)+1)*(Math.Abs(endY-y)+1)>(dig?48:24))
                throw new ArgumentException("Region outside limits");
            string prefab = dig ? null : Text(args,"prefab");
            if (!dig && ((dx!=0 && dy!=0) || (prefab!="Ladder" && prefab!="Tile"))) throw new ArgumentException("Expected straight Ladder or Tile line");
            var cells=new List<int>();
            for (int j=0;j<=Math.Abs(endY-y);j++)
            for (int i=0;i<=Math.Abs(endX-x);i++)
            {
                int c=Grid.XYToCell(x+i*dx,y+j*dy);
                if (!Visible(c) || Grid.WorldIdx[c]!=world) throw new ArgumentException("Hidden or foreign cell");
                if (dig ? !Grid.Solid[c] || Grid.Foundation[c] || Grid.Objects[c,(int)ObjectLayer.DigPlacer]!=null : At(c)?.Def?.PrefabID==prefab) continue;
                cells.Add(c);
            }
            int accepted=0;
            foreach (int c in cells)
            {
                var p=Grid.CellToXY(c);
                var item=JObject.FromObject(new { world,x=p.x,y=p.y });
                try
                {
                    if (dig) OrderActions.Execute("dig",item);
                    else
                    {
                        item["prefab"]=prefab;
                        item["materials"]=args["materials"];
                        Planning.Plan(item,true);
                    }
                    accepted++;
                }
                catch(Exception error) { throw new InvalidOperationException($"Accepted {accepted}, stopped at {p.x},{p.y}: {error.Message}"); }
            }
            return JObject.FromObject(new { accepted });
        }
    }
}
