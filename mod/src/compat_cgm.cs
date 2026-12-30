using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>谨慎适配 Cluster Generation Manager。所有 CGM 类型均按名字反射访问。</summary>
    internal static partial class CompatCgm
    {
        private const BindingFlags FLAGS = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
        private const string MANAGER = "ClusterTraitGenerationManager.ClusterData.CGSMClusterManager";
        private const string EDIT_SCREEN = "ClusterTraitGenerationManager.UI.Screens.CGM_MainScreen_UnityScreen";

        internal static object Read(Assembly mod, JObject args)
        {
            McpInput.Only(args,"action");
            if(args["action"]!=null && (string)args["action"]!="catalog" && (string)args["action"]!="state") throw new ArgumentException("Unknown CGM read");
            Type manager = RequireType(mod, MANAGER);
            object cluster = Get(manager, null, "CustomCluster");
            object dictValue = Get(manager, null, "PlanetoidDict");
            IDictionary dict = dictValue as IDictionary;
            if (dict == null) throw new InvalidOperationException("CGM planet catalog is not initialized");
            var planets = new List<object>();
            var traitPools = new List<string[]>();
            if (cluster == null || !IsEditing(mod)) throw new InvalidOperationException("Open the CGM editor first");
            var selectedIds = new HashSet<string>(ActivePlanets(cluster).Select(Id));
            foreach (DictionaryEntry entry in dict)
            {
                object item = entry.Value;
                if (item == null) continue;
                string id = Text(Get(item.GetType(), item, "id"));
                object world = Get(item.GetType(), item, "world");
                if (world == null || (string)args["action"] == "state" && !selectedIds.Contains(id)) continue;
                object traits = Call(item, "GetWorldTraits");
                // 多颗小行星会共用同一份可选目录。星球规则先筛一次，具体组合在提案时再核对。
                var pool = AllowedTraits(item, new List<string>()).OrderBy(x=>x, StringComparer.Ordinal).ToArray();
                int traitPool = traitPools.FindIndex(existing=>existing.SequenceEqual(pool));
                if (traitPool < 0) { traitPool = traitPools.Count; traitPools.Add(pool); }
                planets.Add(new
                {
                    id,
                    name = McpRegolith.Label(id, StringsForWorld(Text(Get(world.GetType(), world, "name")))),
                    category = Text(Get(item.GetType(), item, "category")),
                    traits = Strings(traits),
                    traitPool,
                    sky = ReadSky(item),
                    geysers = Strings(Get(item.GetType(), item, "GeyserOverrideIDs")),
                    size = Text(Get(item.GetType(), item, "CurrentSizePreset")),
                    ratio = Text(Get(item.GetType(), item, "CurrentRatioPreset")),
                    mixed = Get(item.GetType(),item,"IsMixed"),
                    minRing = Get(item.GetType(),item,"minRing"),
                    maxRing = Get(item.GetType(),item,"maxRing"),
                    maxGeysers = McpRegolith.Protected(id) ? (object)0 : SafeCall(item, "GetMaxGeyserOverrideCount")
                });
            }
            var geyserIds = Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "AllGeysers") as IDictionary;
            var traitIds = Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "AllTraitsWithRandomDict") as IDictionary;
            string revision = Revision(cluster);
            return new
            {
                available = true,
                revision,
                active = IsEditing(mod),
                planets,
                canValidate = true,
                layout = ReadLayout(cluster),
                canPinResources = DlcManager.IsExpansion1Active(),
                canRollFragments = DlcManager.IsExpansion1Active(),
                ringLimits = DlcManager.IsExpansion1Active() ? new { min=6,max=25 } : null,
                skyOptions = SkyOptions(mod),
                mixing = ReadMixing(),
                resourcePois = ResourceCatalog(mod).Values,
                specialPois = SpecialCatalog(mod).Values,
                poiEditLimit = DlcManager.IsExpansion1Active() ? McpStarLayout.MaxChanges : 0,
                poiGroups = ReadGroups(cluster),
                traitPools,
                sizes = Enum.GetNames(RequireType(mod, MANAGER+"+WorldSizePresets")).Where(n=>n!="Custom").ToArray(),
                ratios = Enum.GetNames(RequireType(mod, MANAGER+"+WorldRatioPresets")),
                availableTraits = traitIds == null ? new string[0] : traitIds.Keys.Cast<object>().Select(Text).OrderBy(x => x, StringComparer.Ordinal).ToArray(),
                availableGeysers = geyserIds == null ? new string[0] : geyserIds.Keys.Cast<object>().Select(Text).OrderBy(x => x, StringComparer.Ordinal).ToArray(),
                selected = ClusterState(cluster)
            };
        }

        /// <summary>在 CGM 原生编辑页上打开星图编辑器，不触发世界生成。</summary>
        internal static object Open(Assembly mod)
        {
            Type manager = RequireType(mod, MANAGER);
            object cluster = Get(manager, null, "CustomCluster");
            object parent = Get(manager, null, "selectScreen");
            if (parent == null) throw new InvalidOperationException("CGM editor opens only after the native new-game destination selection screen has initialized");
            MethodInfo show = manager.GetMethod("InstantiateClusterSelectionView", FLAGS);
            if (show == null || show.GetParameters().Length != 2) throw new MissingMethodException(MANAGER, "InstantiateClusterSelectionView(ColonyDestinationSelectScreen, Action)");
            show.Invoke(null, new object[] { parent, null });
            cluster = Get(manager, null, "CustomCluster");
            if (!IsEditing(mod)) throw new InvalidOperationException("CGM editor did not become visible");
            return new { opened = true, revision = Revision(cluster) };
        }

        internal static object CheckOrApply(Assembly mod, JObject args, bool apply)
        {
            McpInput.Only(args,"revision","starterPlanet","warpPlanet","outerPlanets","planets","rings","mixing","addPois","removePois","rerollFragments");
            Type manager = RequireType(mod, MANAGER);
            object cluster = Get(manager, null, "CustomCluster");
            if (cluster == null || !IsEditing(mod)) throw new InvalidOperationException("CGM changes require its visible configuration window on the native new-game screen");
            string expected = RequiredString(args, "revision");
            if (!String.Equals(expected, Revision(cluster), StringComparison.Ordinal)) throw new InvalidOperationException("CGM configuration changed since it was read. Read again before applying.");

            IDictionary dict = Get(manager, null, "PlanetoidDict") as IDictionary;
            if (dict == null) throw new InvalidOperationException("CGM planet catalog is unavailable");
            int limit = args["rings"] == null ? (int)Get(cluster.GetType(),cluster,"Rings") : McpInput.Int(args,"rings",6,25);
            bool requiresPin = CheckSpace(mod,args,limit);
            var removals=args["removePois"] as JArray;
            var additionsPoi = args["addPois"] as JArray;
            var mixing = MixingChanges((JObject)(args["mixing"] ?? new JObject()));
            var capacities = new List<object>();
            var fields = new Dictionary<string,JObject>();
            object starter = null, warp = null;
            if (args["starterPlanet"] != null) starter = ResolvePlanet(dict, RequiredString(args, "starterPlanet"), "Starter");
            if (args["warpPlanet"] != null) warp = ResolvePlanet(dict, RequiredString(args, "warpPlanet"), "Warp");
            List<object> outers = null;
            if (args["outerPlanets"] != null)
            {
                outers = new List<object>();
                foreach (JToken token in (JArray)args["outerPlanets"])
                {
                    object item = ResolvePlanet(dict, token.Value<string>(), "Outer");
                    if (outers.Any(x => String.Equals(Id(x), Id(item), StringComparison.Ordinal))) throw new ArgumentException("outerPlanets contains duplicate IDs");
                    outers.Add(item);
                }
            }
            var selected = new HashSet<string>((outers ?? DictionaryValues(Get(cluster.GetType(),cluster,"OuterPlanets")).ToList()).Select(Id));
            selected.Add(Id(starter ?? Get(cluster.GetType(),cluster,"StarterPlanet")));
            selected.Add(Id(warp ?? Get(cluster.GetType(),cluster,"WarpPlanet")));
            selected.Remove(null);
            var edits = new List<Tuple<object, JArray, JArray, string, string>>();
            var rings = new Dictionary<string,System.Tuple<int,int>>();
            var issues = new List<object>();
            var editedIds = new HashSet<string>(StringComparer.Ordinal);
            if (args["planets"] != null)
            {
                foreach (JObject edit in (JArray)args["planets"])
                {
                    McpInput.Only(edit,"id","size","ratio","traits","geysers","minRing","maxRing","sunlight","radiation");
                    object item = ResolvePlanet(dict, RequiredString(edit, "id"), null);
                    if (!selected.Contains(Id(item)) || Get(item.GetType(),item,"world")==null)
                        throw new ArgumentException("Select this planet before editing it");
                    if(edit["traits"]!=null && !(edit["traits"] is JArray) || edit["geysers"]!=null && !(edit["geysers"] is JArray))
                        throw new ArgumentException("Expected arrays for traits and geysers");
                    if (!editedIds.Add(Id(item))) throw new ArgumentException("Duplicate planet edit ID: " + Id(item));
                    if (String.Equals(Text(Get(item.GetType(), item, "category")), "POI", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("planet edits require a planet, not a POI");
                    if ((bool)Get(item.GetType(),item,"IsMixed")) throw new ArgumentException("Mixed worlds require manual configuration");
                    CheckSky(mod,item,edit);
                    fields.Add(Id(item),edit);
                    if(edit["minRing"]!=null || edit["maxRing"]!=null)
                    {
                        if(!DlcManager.IsExpansion1Active() || Text(Get(item.GetType(),item,"category"))!="Outer")
                            throw new ArgumentException("Ring range is only for outer planetoids in Spaced Out");
                        int min=McpInput.Int(edit,"minRing",1,limit);
                        rings.Add(Id(item),Tuple.Create(min,McpInput.Int(edit,"maxRing",min,limit)));
                    }
                    JArray traits = edit["traits"] as JArray;
                    JArray geysers = edit["geysers"] as JArray;
                    string size = OptionalString(edit, "size"), ratio = OptionalString(edit, "ratio");
                    if ((size != null || ratio != null) && (bool)Get(item.GetType(),item,"UsingCustomDimensions"))
                        throw new InvalidOperationException("Keep the player's custom dimensions");
                    var incompatibleTraits = traits == null ? new string[0] : IncompatibleTraits(mod, item, traits);
                    if (geysers != null)
                    {
                        ValidateIds(geysers, Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "AllGeysers") as IDictionary, "geyser");
                    }
                    ValidateEnum(mod, "ClusterTraitGenerationManager.ClusterData.CGSMClusterManager+WorldSizePresets", size);
                    ValidateEnum(mod, "ClusterTraitGenerationManager.ClusterData.CGSMClusterManager+WorldRatioPresets", ratio);
                    int geyserCount = geysers?.Count ?? Strings(Get(item.GetType(),item,"GeyserOverrideIDs")).Count();
                    int maxGeysers = PreviewGeysers(item, traits, size);
                    if (incompatibleTraits.Length == 0)
                        capacities.Add(new { id=Id(item),geyserCount,maxGeysers });
                    if (incompatibleTraits.Length > 0 || geyserCount > maxGeysers)
                        issues.Add(new { id = Id(item), incompatibleTraits, geyserCount, maxGeysers });
                    edits.Add(Tuple.Create(item, traits, geysers, size, ratio));
                }
            }


            // 同时检查旧预设和未编辑的已选星球，不能通过省略 planets 绕过。只接受显式清空。
            foreach (string id in selected.Where(McpRegolith.Protected))
            {
                object planet = dict[id];
                fields.TryGetValue(id, out JObject edit);
                int traitCount = (edit?["traits"] as JArray)?.Count ?? Strings(Call(planet,"GetWorldTraits")).Count();
                int geyserCount = (edit?["geysers"] as JArray)?.Count ?? Strings(Get(planet.GetType(),planet,"GeyserOverrideIDs")).Count();
                if (McpRegolith.Conflict(id,traitCount,geyserCount))
                    throw new ArgumentException("CGM regolith conflict: " + id);
            }

            var before = ActivePlanets(cluster).ToArray();
            bool roll = args["rerollFragments"] != null;
            if(roll && (args["rerollFragments"].Type!=JTokenType.Boolean || !(bool)args["rerollFragments"]
                || !DlcManager.IsExpansion1Active() || args.Count!=2 || before.Any(p=>(bool)Get(p.GetType(),p,"IsMixed"))))
                throw new ArgumentException("Separate fragment roll requires an unmixed cluster");
            var previousStarter = Get(cluster.GetType(),cluster,"StarterPlanet");
            var previousWarp = Get(cluster.GetType(),cluster,"WarpPlanet");
            var current = (IDictionary)Get(cluster.GetType(),cluster,"OuterPlanets");
            var oldOuter = current.Values.Cast<object>().ToArray();
            var oldMap = Get(cluster.GetType(),cluster,"_so_Starmap");
            bool layout = starter != null || warp != null || outers != null || rings.Count > 0 || args["rings"] != null || additionsPoi != null || removals!=null || roll;
            bool manual=oldMap!=null && (bool)Get(oldMap.GetType(),oldMap,"UsingCustomLayout");
            bool sameChart=limit==(int)Get(cluster.GetType(),cluster,"Rings") && !roll &&
                (starter==null || Id(starter)==Id(previousStarter)) && (warp==null || Id(warp)==Id(previousWarp)) &&
                (outers==null || outers.Select(Id).SequenceEqual(oldOuter.Select(Id)));
            bool pin=sameChart && (additionsPoi!=null || removals!=null || manual && rings.Count>0);
            if(!pin && requiresPin)
                throw new InvalidOperationException("CGM finish roster first");
            if (layout && manual && !pin)
                throw new InvalidOperationException("Keep the player's manually placed star map. Edit resources only.");
            // 预检不预置位置、不刷新编辑器、不触碰真实配置。确认后走相同校验，防止过期。
            JArray pins=null;
            if(pin && issues.Count==0)
            {
                if(oldMap==null) throw new InvalidOperationException("CGM incomplete layout");
                pins=McpStarLayout.Plan(Positions(oldMap).ToDictionary(x=>(x.Key.r,x.Key.q),x=>x.Value),
                    selected,rings,additionsPoi,Id(previousWarp),limit,removals);
            }
            if (!apply || issues.Count > 0)
                return new { validated = issues.Count == 0, revision = expected, issues, capacities, pins, applied = false };
            var additions = selected.Where(id=>!before.Any(p=>Id(p)==id)).Select(id=>dict[id]).ToArray();
            var undo = new Stack<System.Action>();
            try
            {
                ApplyMixing(mod,mixing,undo);
                if (layout)
                {
                    undo.Push(() => {
                        Set(cluster,"StarterPlanet",previousStarter);
                        Set(cluster,"WarpPlanet",previousWarp);
                        current.Clear();
                        foreach(var o in oldOuter) current[Id(o)]=o;
                        Set(cluster,"SO_Starmap",oldMap);
                    });
                    foreach (var planet in additions)
                    {
                        // CGM 按模板预置新星球的环带。已有星球保留玩家编辑的位置。
                        var prior = Get(planet.GetType(),planet,"placement");
                        undo.Push(()=>Set(planet,"placement",prior));
                        manager.GetMethod("GivePrefilledItem",FLAGS).Invoke(null,new[] {planet});
                    }
                    if (starter != null) Set(cluster,"StarterPlanet",starter);
                    if (warp != null) Set(cluster,"WarpPlanet",warp);
                    if (outers != null)
                    {
                        current.Clear();
                        foreach (object planet in outers) current[Id(planet)] = planet;
                    }
                    if(roll) RollFragments(mod,cluster,undo);
                    Resize(cluster,limit,undo);
                    if(pin) Set(cluster,"SO_Starmap",PinLayout(oldMap,pins,removals));
                    else
                    {
                        AddResources(cluster,additionsPoi,undo);
                        Set(cluster,"SO_Starmap",null);
                    }
                }
                foreach (var edit in edits)
                {
                    object item=edit.Item1;
                    Type type=item.GetType();
                    ApplySky(mod,item,fields[Id(item)],undo);
                    if (rings.TryGetValue(Id(item),out var bounds))
                    {
                        var inner=(int)Get(type,item,"minRing");
                        var outer=(int)Get(type,item,"maxRing");
                        undo.Push(()=>SetRings(item,inner,outer));
                        SetRings(item,bounds.Item1,bounds.Item2);
                    }
                    if (edit.Item2!=null)
                    {
                        var traits=Strings(Call(item,"GetWorldTraits")).ToList();
                        undo.Push(()=>Call(item,"SetWorldTraits",traits));
                        Call(item,"SetWorldTraits",edit.Item2.Values<string>().ToList());
                    }
                    if (edit.Item4!=null || edit.Item5!=null)
                    {
                        var size=Get(type,item,"CurrentSizePreset");
                        var ratio=Get(type,item,"CurrentRatioPreset");
                        undo.Push(()=>{Call(item,"SetPlanetSizeToPreset",size);Call(item,"SetPlanetRatioToPreset",ratio);});
                        if(edit.Item4!=null) CallEnum(item,"SetPlanetSizeToPreset",MANAGER+"+WorldSizePresets",edit.Item4);
                        if(edit.Item5!=null) CallEnum(item,"SetPlanetRatioToPreset",MANAGER+"+WorldRatioPresets",edit.Item5);
                    }
                    var previous=Strings(Get(type,item,"GeyserOverrideIDs")).ToList();
                    var requested=edit.Item3?.Values<string>().ToList() ?? previous;
                    if(requested.Count > (int)Call(item,"GetMaxGeyserOverrideCount"))
                        throw new ArgumentException("Too many geysers for the new size and traits");
                    if(edit.Item3!=null)
                    {
                        undo.Push(()=>Call(item,"SetGeyserOverrides",previous));
                        Call(item,"SetGeyserOverrides",requested);
                        if(!Strings(Get(type,item,"GeyserOverrideIDs")).SequenceEqual(requested))
                            throw new InvalidOperationException("Geyser readback differs");
                    }
                }
                RefreshWindow(mod,cluster);
                if (layout) RefreshSpace(mod,cluster,true,limit,additionsPoi,pin);
                if(pin)
                {
                    var actual = Positions(Get(cluster.GetType(),cluster,"SO_Starmap"));
                    var planned = Positions(PinLayout(oldMap,pins,removals));
                    if(planned.Count!=actual.Count || planned.Any(p=>!actual.TryGetValue(p.Key,out string id) || id!=p.Value))
                        throw new InvalidOperationException("CGM location readback differs");
                }
                foreach (var change in mixing)
                    if (CustomGameSettings.Instance.GetCurrentMixingSettingLevel(change.Key).id != change.Value)
                        throw new InvalidOperationException("CGM mixing readback differs");
                if (!selected.SetEquals(ActivePlanets(cluster).Select(Id)))
                    throw new InvalidOperationException("CGM selection readback differs");
                foreach (var edit in edits)
                {
                    object item = edit.Item1;
                    Type type = item.GetType();
                    VerifySky(item,fields[Id(item)]);
                    if (edit.Item2 != null && !Strings(Call(item,"GetWorldTraits")).SequenceEqual(edit.Item2.Values<string>())
                        || edit.Item3 != null && !Strings(Get(type,item,"GeyserOverrideIDs")).SequenceEqual(edit.Item3.Values<string>())
                        || edit.Item4 != null && Text(Get(type,item,"CurrentSizePreset")) != edit.Item4
                        || edit.Item5 != null && Text(Get(type,item,"CurrentRatioPreset")) != edit.Item5
                        || rings.TryGetValue(Id(item),out var expectedRings) && ((int)Get(type,item,"minRing") != expectedRings.Item1 || (int)Get(type,item,"maxRing") != expectedRings.Item2))
                        throw new InvalidOperationException("CGM planet readback differs: " + Id(item));
                }
                return new { applied=true, revision=Revision(cluster), selected=ClusterState(cluster) };
            }
            catch
            {
                bool failed=false;
                while(undo.Count>0)try { undo.Pop()(); } catch { failed=true; }
                try { RefreshWindow(mod,cluster); if(layout) RefreshSpace(mod,cluster,false,limit,null); } catch { failed=true; }
                if(failed)throw new InvalidOperationException("CGM restore failed. Inspect settings before generation");
                throw;
            }
        }

        private static void SetRings(object item,int min,int max)
        {
            Call(item,"SetInnerRing",min,false);
            Call(item,"SetOuterRing",max,false);
            if ((int)Get(item.GetType(),item,"minRing")!=min || (int)Get(item.GetType(),item,"maxRing")!=max)
                throw new InvalidOperationException("CGM ring readback differs");
        }

        private static object ClusterState(object cluster)
        {
            if (cluster == null) return null;
            object outer = Get(cluster.GetType(), cluster, "OuterPlanets");
            object pois = Get(cluster.GetType(), cluster, "POIs");
            return new
            {
                rings = Get(cluster.GetType(),cluster,"Rings"),
                starterPlanet = Id(Get(cluster.GetType(), cluster, "StarterPlanet")),
                warpPlanet = Id(Get(cluster.GetType(), cluster, "WarpPlanet")),
                outerPlanets = DictionaryValues(outer).Select(Id).ToArray(),
                fragments = ActivePlanets(cluster).Where(p=>(bool)Get(p.GetType(),p,"IsMixed"))
                    .Select(p=>new { id=Id(p), source=Id(Get(p.GetType(),p,"MixingAsteroidSource")) }).ToArray(),
                pois = DictionaryValues(pois).Select(Id).ToArray()
            };
        }

        private static string Revision(object cluster)
        {
            string state = cluster == null ? "none" : Newtonsoft.Json.JsonConvert.SerializeObject(new {
                    selection=ClusterState(cluster), groups=ReadGroups(cluster), mixing=ReadMixing(), layout=ReadLayout(cluster),
                    sky=ActivePlanets(cluster).Select(p=>new { id=Id(p),sky=ReadSky(p) }),
                    seed=Get(cluster.GetType().Assembly.GetType(MANAGER),null,"CurrentSeed")
                }) + "|" +
                String.Join(";", ActivePlanets(cluster).Select(x => Id(x) + ":" + Get(x.GetType(),x,"minRing") + ":" + Get(x.GetType(),x,"maxRing") + ":" + String.Join(",", Strings(Call(x, "GetWorldTraits"))) + ":" + String.Join(",", Strings(Get(x.GetType(), x, "GeyserOverrideIDs"))) + ":" + Text(Get(x.GetType(), x, "CurrentSizePreset")) + ":" + Text(Get(x.GetType(), x, "CurrentRatioPreset"))).OrderBy(x => x, StringComparer.Ordinal));
            using (SHA256 sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(state))).Replace("-", "").ToLowerInvariant();
        }

        private static bool IsEditing(Assembly mod)
        {
            Type type = mod.GetType(EDIT_SCREEN, false);
            if (type == null) return false;
            Type manager = RequireType(mod, MANAGER);
            if (Get(manager, null, "selectScreen") == null) return false;
            object screen = Get(manager, null, "CGM_Screen");
            if (screen == null) return false;
            object gameObject = Get(screen.GetType(), screen, "gameObject");
            if (gameObject == null || !Convert.ToBoolean(Get(gameObject.GetType(), gameObject, "activeInHierarchy"))) return false;
            object active = SafeCall(screen, "IsScreenActive");
            return active == null || Convert.ToBoolean(active);
        }

        private static void RefreshWindow(Assembly mod, object cluster)
        {
            Type type = RequireType(mod, EDIT_SCREEN);
            object screen = Get(RequireType(mod, MANAGER), null, "CGM_Screen");
            if (screen == null) throw new InvalidOperationException("CGM window disappeared before refresh");
            MethodInfo refresh = type.GetMethod("RefreshView", FLAGS, null, Type.EmptyTypes, null);
            if (refresh == null) throw new MissingMethodException(EDIT_SCREEN, "RefreshView()");
            Call(screen,"LoadMixingSettings");
            refresh.Invoke(screen, null);
        }

        private static IEnumerable<object> ActivePlanets(object cluster)
        {
            var items = new List<object>();
            object starter = Get(cluster.GetType(), cluster, "StarterPlanet");
            object warp = Get(cluster.GetType(), cluster, "WarpPlanet");
            if (starter != null) items.Add(starter);
            if (warp != null) items.Add(warp);
            items.AddRange(DictionaryValues(Get(cluster.GetType(), cluster, "OuterPlanets")));
            return items;
        }

        private static object ResolvePlanet(IDictionary dict, string id, string expectedCategory)
        {
            if (String.IsNullOrWhiteSpace(id) || !dict.Contains(id)) throw new ArgumentException("Unknown CGM planet ID: " + id);
            object item = dict[id];
            if (Get(item.GetType(),item,"world")==null)throw new ArgumentException("Expected a concrete planet");
            string category = Text(Get(item.GetType(), item, "category"));
            if (expectedCategory != null && !String.Equals(category, expectedCategory, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException(id + " is not a " + expectedCategory + " planet");
            return item;
        }

        private static void ValidateIds(JArray values, IDictionary allowed, string kind)
        {
            if (allowed == null) throw new InvalidOperationException("CGM " + kind + " catalog is unavailable");
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (JToken token in values)
            {
                string id = token.Value<string>();
                if (String.IsNullOrWhiteSpace(id) || !allowed.Contains(id)) throw new ArgumentException("Unknown CGM " + kind + " ID: " + id);
                if (kind != "geyser" && !seen.Add(id)) throw new ArgumentException("Duplicate CGM " + kind + " ID: " + id);
            }
        }

        // CGM 的容量同时受模板、尺寸和特质影响。只在非混合星的独立副本替换输入字段，
        // 不调用真星球的 setter，也不修改共享的模板、列表或位置。
        private static int PreviewGeysers(object item, JArray traits, string size)
        {
            if (McpRegolith.Protected(Id(item))) return 0;
            var copy = typeof(object).GetMethod("MemberwiseClone", FLAGS).Invoke(item, null);
            if (traits != null) Set(copy, "currentPlanetTraits", traits.Values<string>().ToList());
            if (size != null) Set(copy, "SizePreset", Enum.Parse(Get(item.GetType(),item,"CurrentSizePreset").GetType(), size));
            return (int)Call(copy, "GetMaxGeyserOverrideCount");
        }

        private static IEnumerable<string> AllowedTraits(object item, List<string> others)
        {
            object world = Get(item.GetType(), item, "world");
            if (world == null) throw new ArgumentException("Planet has no world template: " + Id(item));
            Type type = item.GetType();
            if (Id(item) == McpRegolith.Mini) return Array.Empty<string>();
            MethodInfo allowed = type.GetMethod("AllowedWorldTraitsFor", FLAGS, null, new[] { typeof(List<string>), world.GetType(), typeof(bool) }, null);
            if (allowed == null) throw new MissingMethodException(type.FullName, "AllowedWorldTraitsFor");
            var compatible = (IList)allowed.Invoke(null, new object[] { others, world, false });
            return compatible.Cast<object>().Select(x=>Text(Get(x.GetType(),x,"filePath")));
        }

        private static string[] IncompatibleTraits(Assembly mod, object item, JArray values)
        {
            ValidateIds(values, Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "AllTraitsWithRandomDict") as IDictionary, "trait");
            var requested = values.Values<string>().ToList();
            // CGM 会排除已选项，逐项用其余特质验证，同时报告所有冲突。
            return requested.Where(id=>!AllowedTraits(item, requested.Where(v=>v!=id).ToList()).Contains(id)).ToArray();
        }

        private static void ValidateEnum(Assembly mod, string typeName, string value)
        {
            if (value == null) return;
            Type type = mod.GetType(typeName, false);
            if (value == "Custom" || type == null || !type.IsEnum || !Enum.GetNames(type).Contains(value, StringComparer.Ordinal)) throw new ArgumentException("Unknown CGM preset value: " + value);
        }

        private static void CallEnum(object target, string method, string typeName, string value)
        {
            Type type = target.GetType().Assembly.GetType(typeName, false);
            MethodInfo info = target.GetType().GetMethod(method, FLAGS, null, new[] { type }, null);
            if (info == null) throw new MissingMethodException(target.GetType().FullName, method);
            info.Invoke(target, new[] { Enum.Parse(type, value) });
        }

        private static Type RequireType(Assembly assembly, string name)
        {
            if (assembly == null) throw new ArgumentNullException("mod");
            Type type = assembly.GetType(name, false);
            if (type == null) throw new InvalidOperationException("CGM type is unavailable: " + name);
            return type;
        }

        private static object Get(Type type, object target, string name)
        {
            PropertyInfo property = type.GetProperty(name, FLAGS);
            if (property != null) return property.GetValue(target, null);
            FieldInfo field = type.GetField(name, FLAGS);
            if (field != null) return field.GetValue(target);
            throw new MissingMemberException(type.FullName, name);
        }

        private static void Set(object target, string name, object value)
        {
            PropertyInfo property = target.GetType().GetProperty(name, FLAGS);
            if (property != null && property.CanWrite) { property.SetValue(target, value, null); return; }
            FieldInfo field = target.GetType().GetField(name, FLAGS);
            if (field != null) { field.SetValue(target, value); return; }
            throw new MissingMemberException(target.GetType().FullName, name);
        }

        private static object Call(object target, string name, params object[] args)
        {
            MethodInfo method = target.GetType().GetMethods(FLAGS).FirstOrDefault(x => x.Name == name && x.GetParameters().Length == args.Length);
            if (method == null) throw new MissingMethodException(target.GetType().FullName, name);
            return method.Invoke(target, args);
        }

        private static object SafeCall(object target, string name) { try { return Call(target, name); } catch { return null; } }
        private static IEnumerable<object> DictionaryValues(object value) { IDictionary map = value as IDictionary; return map == null ? Enumerable.Empty<object>() : map.Values.Cast<object>(); }
        private static IEnumerable<string> Strings(object value) { IEnumerable values = value as IEnumerable; return values == null ? Enumerable.Empty<string>() : values.Cast<object>().Where(x => x != null).Select(Text).ToArray(); }
        private static string Id(object value) { return value == null ? null : Text(Get(value.GetType(), value, "id")); }
        private static string StringsForWorld(string key)
        {
            if (String.IsNullOrEmpty(key) || !key.StartsWith("STRINGS.",StringComparison.Ordinal)) return key;
            return global::Strings.Get(key).ToString();
        }
        private static string Text(object value) { return value == null ? null : Convert.ToString(value); }
        private static string RequiredString(JObject obj, string name) { string value = OptionalString(obj, name); if (String.IsNullOrWhiteSpace(value)) throw new ArgumentException("Missing " + name); return value; }
        private static string OptionalString(JObject obj, string name) { return obj[name] == null || obj[name].Type == JTokenType.Null ? null : obj[name].Value<string>(); }
    }
}
