using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    internal static partial class CompatCgm
    {
        // 只列可开采的资源点，避免把裂隙、剧情目标或随机占位符作为矿点添加。
        private static Dictionary<string,object> ResourceCatalog(Assembly mod)
        {
            var entries = new Dictionary<string,object>(StringComparer.Ordinal);
            if (!DlcManager.IsExpansion1Active()) return entries;
            var catalog = (IDictionary)Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "SO_POIs");
            foreach (DictionaryEntry entry in catalog)
            {
                object info = entry.Value;
                var resources = Get(info.GetType(), info, "Mineables") as IDictionary;
                if (resources == null || resources.Count == 0) continue;
                string id = Text(entry.Key);
                entries[id] = new { id, name = Text(Get(info.GetType(), info, "Name")) ?? id,
                    resources = resources.Keys.Cast<object>().ToDictionary(Text, key=>resources[key]) };
            }
            return entries;
        }

        private static Dictionary<string,object> SpecialCatalog(Assembly mod)
        {
            var result = new Dictionary<string,object>(StringComparer.Ordinal);
            if (!DlcManager.IsExpansion1Active()) return result;
            var catalog = (IDictionary)Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "SO_POIs");
            foreach (DictionaryEntry entry in catalog)
            {
                string id=Text(entry.Key);
                if (!McpStarLayout.Unique(id) && !id.StartsWith("ArtifactSpacePOI_",StringComparison.Ordinal)) continue;
                result[id]=new { id, name=Text(Get(entry.Value.GetType(),entry.Value,"Name")) ?? id,
                    kind=id==McpStarLayout.Tear?"tear":id==McpStarLayout.Teapot?"teapot":"artifact",
                    unique=McpStarLayout.Unique(id) };
            }
            return result;
        }

        private static IEnumerable<object> PoiGroups(object cluster)
        {
            return DictionaryValues(Get(cluster.GetType(),cluster,"POIs"));
        }

        private static object[] ReadGroups(object cluster)
        {
            return PoiGroups(cluster).Select(item=>{
                var placement = Get(item.GetType(),item,"placementPOI");
                return (object)new {
                    id = Id(item), minRing = Get(item.GetType(),item,"minRing"),
                    maxRing = Get(item.GetType(),item,"maxRing"), count = Get(item.GetType(),item,"InstancesToSpawn"),
                    members = Strings(Get(placement.GetType(),placement,"pois")).ToArray(),
                    guarantee = Get(placement.GetType(),placement,"guarantee"),
                    duplicates = Get(placement.GetType(),placement,"canSpawnDuplicates"),
                    avoidClumping = Get(placement.GetType(),placement,"avoidClumping")
                };
            }).ToArray();
        }

        private static bool CheckSpace(Assembly mod, JObject args, int limit)
        {
            if (args["rings"] == null && args["addPois"] == null && args["removePois"]==null) return false;
            if (!DlcManager.IsExpansion1Active()) throw new ArgumentException("Requires Spaced Out");
            var options = ResourceCatalog(mod);
            var specials = SpecialCatalog(mod);
            bool manual=false;
            int count=0;
            foreach(string field in new[]{"removePois","addPois"})
            {
              if(args[field]==null) continue;
              var list=args[field] as JArray;
              if(list==null || list.Count==0 || (count+=list.Count)>McpStarLayout.MaxChanges)
                  throw new ArgumentException("CGM POI limit");
              foreach (JObject entry in list)
              {
                string id=RequiredString(entry,"id");
                if(!options.ContainsKey(id) && !specials.ContainsKey(id)) throw new ArgumentException("Unknown CGM POI");
                if(field=="removePois" || entry["r"]!=null || entry["q"]!=null)
                {
                    McpInput.Int(entry,"r",-limit,limit);
                    McpInput.Int(entry,"q",-limit,limit);
                    manual=true;
                }
                if(field=="removePois") { McpInput.Only(entry,"id","r","q"); continue; }
                McpInput.Only(entry,"id","minRing","maxRing","near","r","q");
                if(specials.ContainsKey(id) || entry["near"]!=null || list.Count>16 ||
                   list.Count(x=>(string)x["id"]==id)>1) manual=true;
                if(entry["near"]!=null && (string)entry["near"]!="starter" && (string)entry["near"]!="warp")
                    throw new ArgumentException("Unknown CGM anchor");
                int min = McpInput.Int(entry,"minRing",1,limit);
                McpInput.Int(entry,"maxRing",min,limit);
              }
            }
            return manual;
        }

        // CGM 缩圈会连带裁剪所有星球和 POI 的环带，扩大时不会自动还原。
        private static void Resize(object cluster,int limit,Stack<System.Action> undo)
        {
            int prior = (int)Get(cluster.GetType(),cluster,"Rings");
            if (prior == limit) return;
            var ranges = ActivePlanets(cluster).Concat(PoiGroups(cluster)).Select(item=>new {
                item, min=(int)Get(item.GetType(),item,"minRing"), max=(int)Get(item.GetType(),item,"maxRing")
            }).ToArray();
            undo.Push(()=>{
                Call(cluster,"SetRings",prior,false);
                foreach(var old in ranges) SetRings(old.item,old.min,old.max);
            });
            Call(cluster,"SetRings",limit,false);
        }

        private static void AddResources(object cluster,JArray additions,Stack<System.Action> undo)
        {
            if (additions == null) return;
            var groups = (IDictionary)Get(cluster.GetType(),cluster,"POIs");
            foreach (JObject entry in additions)
            {
                string id = RequiredString(entry,"id");
                var placement = new ProcGen.SpaceMapPOIPlacement { numToSpawn=1, guarantee=true };
                Set(placement,"pois",new List<string>{id});
                string key=Guid.NewGuid().ToString("N").ToUpperInvariant();
                undo.Push(()=>groups.Remove(key));
                var item=Call(cluster,"AddPoiGroup",key,placement,1f);
                SetRings(item,(int)entry["minRing"],(int)entry["maxRing"]);
            }
        }

        // 只读取 CGM 已生成的预览，避免查询触发新一轮排布。
        private static Dictionary<AxialI,string> Positions(object map)
        {
            return (Dictionary<AxialI,string>)Get(map.GetType(),map,"OverridePlacements");
        }

        private static object PinLayout(object original,JArray pins,JArray removals)
        {
            // 不修改原图，失败时可原样切回。先腾出所有移动前的位置，再按预检坐标放置。
            var copy=typeof(object).GetMethod("MemberwiseClone",FLAGS).Invoke(original,null);
            var cells=new Dictionary<AxialI,string>(Positions(original));
            Set(copy,"OverridePlacements",cells);
            if(removals!=null)
                foreach(var row in removals) Call(copy,"RemovePOI",new AxialI((int)row["r"],(int)row["q"]));
            foreach(var pin in pins.Where(x=>(bool)x["planet"]))
                cells.Remove(cells.Single(pair=>pair.Value==(string)pin["id"]).Key);
            foreach(var pin in pins)
            {
                var cell = new AxialI((int)pin["r"],(int)pin["q"]);
                if ((bool)pin["planet"]) cells.Add(cell,(string)pin["id"]);
                else Call(copy,"AddPOI",(string)pin["id"],cell);
            }
            return copy;
        }

        private static object ReadLayout(object cluster)
        {
            var map=Get(cluster.GetType(),cluster,"_so_Starmap");
            if (map==null || !DlcManager.IsExpansion1Active()) return null;
            var positions=Positions(map);
            int limit=(int)Get(cluster.GetType(),cluster,"Rings");
            var placed=new List<object>();
            for(int ring=0;ring<=limit;ring++)
                foreach(var cell in AxialUtil.GetRings(AxialI.ZERO,ring,ring))
                    if(positions.TryGetValue(cell,out string id))placed.Add(new {id,ring,cell.r,cell.q});
            return new { manual=Get(map.GetType(),map,"UsingCustomLayout"),placed };
        }

        private static void RefreshSpace(Assembly mod,object cluster,bool verify,int limit,JArray additions,bool pinned=false)
        {
            if (!DlcManager.IsExpansion1Active()) return;
            var screen = Get(RequireType(mod, MANAGER),null,"CGM_Screen");
            Call(screen,"ResetSOStarmap",false);
            if (!verify) return;
            if ((int)Get(cluster.GetType(),cluster,"Rings") != limit) throw new InvalidOperationException("CGM size readback differs");
            if (!(bool)Get(screen.GetType(),screen,"GenerationPossible"))
            {
                var chart=Get(cluster.GetType(),cluster,"SO_Starmap");
                // 删除裂口后 CGM 禁止生成世界，但允许继续在编辑器补回。
                if (!pinned || Positions(chart).ContainsValue(McpStarLayout.Tear) ||
                    !(bool)Get(chart.GetType(),chart,"GenerationPossible") || (bool)Call(chart,"BorderingPlanet") ||
                    (bool)chart.GetType().GetMethod("EncasedPlanet",FLAGS).Invoke(chart,new object[]{null}))
                    throw new InvalidOperationException("CGM layout blocked");
            }
            if (additions == null) return;
            object map = Get(cluster.GetType(),cluster,"SO_Starmap");
            var placements = (IDictionary)Get(map.GetType(),map,"OverridePlacements");
            foreach (JObject entry in additions)
            {
                string id = RequiredString(entry,"id");
                var cells = AxialUtil.GetRings(AxialI.ZERO,(int)entry["minRing"],(int)entry["maxRing"]);
                if (!cells.Any(cell=>Text(placements[cell])==id))
                    throw new InvalidOperationException("CGM resource placement failed: "+id);
            }
        }
    }
}
