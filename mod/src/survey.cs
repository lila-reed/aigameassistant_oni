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

        /// <summary>在可见区域内寻找最近指定元素，并以每格一个字符提供建造上下文。</summary>
        internal static JObject Read(JObject query)
        {
            Only(query, "group", "x", "y", "width", "height", "element");
            var origin = Grid.CellToXY(Origin());
            int cx = Int(query,"x",0,Grid.WidthInCells-1,origin.x);
            int cy = Int(query,"y",0,Grid.HeightInCells-1,origin.y);
            int w = Int(query,"width",1,64,35), h = Int(query,"height",1,48,25);
            int left = Math.Max(0, cx-w/2), bottom = Math.Max(0, cy-h/2);
            int right = Math.Min(Grid.WidthInCells, left+w), top = Math.Min(Grid.HeightInCells, bottom+h);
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

        /// <summary>逐人查询已揭示目标脚位的原生导航代价，不移动角色，不推断建筑交互格。</summary>
        internal static JObject Navigation(JObject args)
        {
            Only(args, "group", "x", "y", "world");
            int x = Int(args, "x", 0, Grid.WidthInCells - 1), y = Int(args, "y", 0, Grid.HeightInCells - 1);
            int target = Grid.XYToCell(x, y);
            int world = Int(args, "world", 0, 254);
            if (!Visible(target) || Grid.WorldIdx[target] != world)
                throw new ArgumentException("Expected visible target in active world");
            var items = new JArray();
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null) continue;
                int source = Grid.PosToCell(identity);
                if (!Visible(source) || Grid.WorldIdx[source] != world) continue;
                var prefab = identity.GetComponent<KPrefabID>();
                if (prefab == null) continue;
                int? cost = identity.GetComponent<Navigator>()?.GetNavigationCost(target);
                var point = Grid.CellToXY(source);
                items.Add(JObject.FromObject(new {
                    id = prefab.InstanceID, name = identity.GetProperName(), fromX = point.x, fromY = point.y,
                    reachable = cost.HasValue ? (bool?)(cost.Value != -1) : null, navigationCost = cost
                }));
            }
            return new JObject { ["world"] = world, ["x"] = x, ["y"] = y, ["items"] = items, ["total"] = items.Count };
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
                row["waterKg"] = b.GetComponent<Storage>().GetAmountAvailable(new Tag("Water"));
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
