using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>仅由本地玩家确认。先整批检查解锁和位置，再走原生建筑接口。</summary>
    internal static class BlueprintBuild
    {
        /// <summary>来自游戏定义和本次放置的实际数据。</summary>
        private sealed class Part
        {
            internal BuildingDef Def;
            internal int Cell;
            internal Orientation Facing;
            internal List<Tag> Materials;
            internal int Mask;
            internal GameObject Placed;
            internal string Label => Def.PrefabID+" ("+Grid.CellToXY(Cell).x+", "+Grid.CellToXY(Cell).y+")";
        }

        /// <summary>拒绝未研究项，即使在沙盒里也不绕过研究。</summary>
        private static Dictionary<string,BuildingDef> Definitions(JObject[] rows)
        {
            if(rows.Length==0) throw new ArgumentException("蓝图中没有可施工的建筑或线路");
            var definitions=new Dictionary<string,BuildingDef>();
            var locked=new List<string>();
            foreach(string id in rows.Select(r=>(string)r["prefab"]).Distinct())
            {
                var def=Assets.BuildingDefs.FirstOrDefault(d=>d.PrefabID==id);
                if(def==null || def.Deprecated || !def.ShowInBuildMenu || !Game.IsCorrectDlcActiveForCurrentSave(def)
                    || def.BuildingPreview==null || def.BuildingUnderConstruction==null || def.BuildingComplete==null)
                    throw new ArgumentException("当前版本或 DLC 无法建造 "+id);
                if(!Db.Get().TechItems.IsTechItemComplete(id)) locked.Add(STRINGS.UI.StripLinkFormatting(def.Name)+" ("+id+")");
                definitions.Add(id,def);
            }
            if(locked.Count!=0) throw new ArgumentException("未解锁 "+locked.Count+" 种，整批未提交\n"+string.Join("、",locked.Take(3)));
            return definitions;
        }

        /// <summary>用原生占地重新校验导入数据，拒绝重叠、伪造图层和不合法建材。</summary>
        private static Part Resolve(JObject row,BuildingDef def,HashSet<long> occupied,bool instant)
        {
            string id=def.PrefabID;
            if((string)row["layer"]!=def.ObjectLayer.ToString() || (string)row["kind"]!=BlueprintCapture.KindFor(def.ObjectLayer))
                throw new ArgumentException(id+" 的图层与游戏不符");
            var facing=BuildOrientation.Parse(def,row["orientation"]);
            int x=(int)row["x"], y=(int)row["y"];
            var offsets=BuildOrientation.Rotate(def.PlacementOffsets,facing);
            var cells=new HashSet<Vector2Int>(offsets.Select(o=>new Vector2Int(o.x,o.y)));
            var footprint=(JArray)row["footprint"];
            if(cells.Count!=footprint.Count || !cells.SetEquals(footprint.Select(o=>new Vector2Int((int)o[0],(int)o[1]))))
                throw new ArgumentException(id+" 的占地与游戏不符");
            foreach(var offset in cells)
            {
                int px=x+offset.x,py=y+offset.y;
                if(px<0 || py<0 || px>=Grid.WidthInCells || py>=Grid.HeightInCells) throw new ArgumentException("占地越界");
                int cell=Grid.XYToCell(px,py);
                int layer=(int)def.ObjectLayer;
                if(!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell]!=ClusterManager.Instance.activeWorldId)
                    throw new ArgumentException(id+" 跨出已揭示区域");
                if(!occupied.Add(((long)layer<<32)| (uint)cell) || Grid.Objects[cell,layer]!=null)
                    throw new ArgumentException(id+" 与同层建筑重叠 ("+px+", "+py+")");
            }
            if(!instant && (PlanScreen.Instance==null || !PlanScreen.Instance.IsDefBuildable(def)))
                throw new ArgumentException(id+" 当前无法下单，请检查建造菜单与可用材料");
            var tags=new List<Tag>();
            var materials=(JArray)row["materials"];
            if(materials.Count==0 || materials.Count!=def.MaterialCategory.Length)
                throw new ArgumentException(id+" 建材种类不匹配");
            for(int i=0;i<materials.Count;i++)
            {
                var choices=MaterialSelector.GetValidMaterials(new Tag(def.MaterialCategory[i]),!instant);
                string name=(string)materials[i];
                if(!choices.Any(t=>t.Name==name) || (!instant && !DiscoveredResources.Instance.IsDiscovered(new Tag(name))))
                    throw new ArgumentException(id+" 建材不可用或尚未发现 "+name);
                tags.Add(choices.First(t=>t.Name==name));
            }
            if(ElementLoader.GetElement(tags[0])==null) throw new ArgumentException(id+" 主材无效");
            return new Part{Def=def,Cell=Grid.XYToCell(x,y),Facing=facing,Materials=tags,Mask=(int?)row["connections"]??0};
        }

        /// <summary>始终使用独立预览，预检和提交使用相同的原生摆放规则。</summary>
        private static void Place(Part part,bool submit,bool instant)
        {
            var def=part.Def;
            // BuildingDef.TryPlace uses the game's building anchor at cell bottom-center.
            // CCC raises the preview by half a tile and makes the blueprint ghost disagree
            // with both its integer footprint and the native build cursor.
            var pos=Grid.CellToPosCBC(part.Cell,def.SceneLayer);
            var preview=GameUtil.KInstantiate(def.BuildingPreview,pos,Grid.SceneLayer.Ore);
            try
            {
                BuildOrientation.SetPreview(preview,def,part.Facing);
                preview.SetActive(true);
                if(!def.IsValidPlaceLocation(preview,part.Cell,part.Facing,out string reason) ||
                   (instant && submit && !def.IsValidBuildLocation(preview,part.Cell,part.Facing,false,out reason)) ||
                   !BuildingWorldCompatibility.IsCompatible(def,part.Cell,out reason))
                    throw new ArgumentException(part.Label+" 无法放置 "+reason);
                if(!submit) return;
                if(instant)
                {
                    float temp=Mathf.Min(def.Temperature,ElementLoader.GetMinMeltingPointAmongElements(part.Materials)-10f);
                    part.Placed=def.Build(part.Cell,part.Facing,null,part.Materials,temp,playsound:false,timeBuilt:GameClock.Instance.GetTime());
                }
                else part.Placed=def.TryPlace(preview,Grid.CellToPosCBC(part.Cell,Grid.SceneLayer.Building),part.Facing,part.Materials);
                if(part.Placed==null) throw new InvalidOperationException(part.Label+" 游戏拒绝建造");
            }
            finally { if(preview!=null) Util.KDestroyGameObject(preview); }
        }

        /// <summary>图外只认同层、同网络种类且已经指回的工地或成品，绝不改写邻段。</summary>
        private static bool PointsBack(Part part, KAnimGraphTileVisualizer visual, int other, UtilityConnections reverse)
        {
            if (!Grid.IsValidCell(other) || !Grid.IsWorldValidCell(other) ||
                Grid.WorldIdx[part.Cell] != Grid.WorldIdx[other] || !Grid.IsVisible(other)) return false;
            var adjacent = Grid.Objects[other, (int)part.Def.ObjectLayer]?.GetComponent<KAnimGraphTileVisualizer>();
            return SandboxBuild.Segment(adjacent) && adjacent != visual &&
                adjacent.ConnectionManager == visual.ConnectionManager &&
                (SandboxBuild.PlannedMask(adjacent, other) & reverse) != 0;
        }

        /// <summary>UpdateConnections 会替换整张掩码。图内按蓝图双方的连接位，图外只保留已经互指的方向。</summary>
        private static void Connect(IEnumerable<Part> placed)
        {
            var wires=placed.Where(p=>p.Placed.GetComponent<KAnimGraphTileVisualizer>()!=null)
                .ToDictionary(p=>(p.Cell,p.Def.ObjectLayer));
            foreach(var pair in wires)
            {
                var p=pair.Value;
                var visual=p.Placed.GetComponent<KAnimGraphTileVisualizer>();
                UtilityConnections desired=0;
                foreach(var side in new[]{UtilityConnections.Left,UtilityConnections.Right,UtilityConnections.Up,UtilityConnections.Down})
                {
                    if((p.Mask&(int)side)==0) continue;
                    int other=side==UtilityConnections.Left?Grid.CellLeft(p.Cell):side==UtilityConnections.Right?Grid.CellRight(p.Cell):
                        side==UtilityConnections.Up?Grid.CellAbove(p.Cell):Grid.CellBelow(p.Cell);
                    var reverse=side==UtilityConnections.Left?UtilityConnections.Right:side==UtilityConnections.Right?UtilityConnections.Left:
                        side==UtilityConnections.Up?UtilityConnections.Down:UtilityConnections.Up;
                    if(wires.TryGetValue((other,p.Def.ObjectLayer),out var adjacent)
                        ? (adjacent.Mask&(int)reverse)!=0
                        : PointsBack(p, visual, other, reverse))
                        desired|=side;
                }
                visual.UpdateConnections(desired);
                visual.Refresh();
            }
        }

        /// <summary>同一批尚未落图的设备和逻辑门可能在不同层共用端口，逐件原生预检看不见这种冲突。</summary>
        private static void CheckLogicPorts(IEnumerable<Part> parts)
        {
            var owners=new Dictionary<int,Part>();
            foreach(var part in parts)
            {
                if(part.Def.ObjectLayer==ObjectLayer.LogicWire) continue;
                var offsets=BuildOrientation.LogicPortOffsets(part.Def,out bool reliable);
                if(!reliable) continue;
                foreach(var offset in BuildOrientation.Rotate(offsets.SelectMany(group=>group),part.Facing))
                {
                    var cell=Grid.OffsetCell(part.Cell,offset);
                    if(owners.TryGetValue(cell,out var other) && other!=part)
                    {
                        var xy=Grid.CellToXY(cell);
                        throw new ArgumentException("自动化端口重叠 ("+xy.x+", "+xy.y+") "+other.Label+" 与 "+part.Label);
                    }
                    owners[cell]=part;
                }
            }
        }

        /// <summary>每次提交重新核验整批，原生接单后不可事务回滚，精确报告已受理数。</summary>
        internal static string Run(BlueprintSheet sheet,bool instant,bool submit)
        {
            if(instant && !SandboxCommands.Enabled) throw new ArgumentException("此存档未启用沙盒");
            var rows=sheet.Items.Values.Where(r=>(string)r["kind"]!="matter").ToArray();
            var definitions=Definitions(rows);
            var occupied=new HashSet<long>();
            var parts=rows.Select(r=>Resolve(r,definitions[(string)r["prefab"]],occupied,instant))
                .OrderBy(p=>p.Def.BuildLocationRule==BuildLocationRule.Tile?0:1).ThenBy(p=>p.Cell).ToList();
            CheckLogicPorts(parts);
            foreach(var part in parts) Place(part,false,instant);
            if(!submit) return "预检通过 · "+parts.Count+(instant?" 件将沙盒瞬建":" 件将下达施工单")+"\n仅建筑与线路，设备设置需另调。";
            int done=0;
            try
            {
                foreach(var part in parts) { Place(part,true,instant); done++; }
                Connect(parts);
            }
            catch(Exception e)
            {
                return "已受理 "+done+"/"+parts.Count+"，请核对施工与接线\n"+e.Message;
            }
            return (instant?"已瞬建 ":"已提交 ")+done+" 件，需核对外接线路和设备设置";
        }
    }
}
