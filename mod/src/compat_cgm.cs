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
    internal static class CompatCgm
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
                planets.Add(new
                {
                    id,
                    name = StringsForWorld(Text(Get(world.GetType(), world, "name"))),
                    category = Text(Get(item.GetType(), item, "category")),
                    traits = Strings(traits),
                    geysers = Strings(Get(item.GetType(), item, "GeyserOverrideIDs")),
                    size = Text(Get(item.GetType(), item, "CurrentSizePreset")),
                    ratio = Text(Get(item.GetType(), item, "CurrentRatioPreset")),
                    mixed = Get(item.GetType(),item,"IsMixed"),
                    minRing = Get(item.GetType(),item,"minRing"),
                    maxRing = Get(item.GetType(),item,"maxRing"),
                    maxGeysers = SafeCall(item, "GetMaxGeyserOverrideCount")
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

        internal static object Apply(Assembly mod, JObject args)
        {
            McpInput.Only(args,"revision","starterPlanet","warpPlanet","outerPlanets","planets");
            Type manager = RequireType(mod, MANAGER);
            object cluster = Get(manager, null, "CustomCluster");
            if (cluster == null || !IsEditing(mod)) throw new InvalidOperationException("CGM changes require its visible configuration window on the native new-game screen");
            string expected = RequiredString(args, "revision");
            if (!String.Equals(expected, Revision(cluster), StringComparison.Ordinal)) throw new InvalidOperationException("CGM configuration changed since it was read. Read again before applying.");

            IDictionary dict = Get(manager, null, "PlanetoidDict") as IDictionary;
            if (dict == null) throw new InvalidOperationException("CGM planet catalog is unavailable");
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
            var edits = new List<Tuple<object, JArray, JArray, string, string>>();
            var rings = new Dictionary<string,System.Tuple<int,int>>();
            var editedIds = new HashSet<string>(StringComparer.Ordinal);
            if (args["planets"] != null)
            {
                foreach (JObject edit in (JArray)args["planets"])
                {
                    McpInput.Only(edit,"id","size","ratio","traits","geysers","minRing","maxRing");
                    object item = ResolvePlanet(dict, RequiredString(edit, "id"), null);
                    if (!selected.Contains(Id(item)) || Get(item.GetType(),item,"world")==null)
                        throw new ArgumentException("Select this planet before editing it");
                    if(edit["traits"]!=null && !(edit["traits"] is JArray) || edit["geysers"]!=null && !(edit["geysers"] is JArray))
                        throw new ArgumentException("Expected arrays for traits and geysers");
                    if (!editedIds.Add(Id(item))) throw new ArgumentException("Duplicate planet edit ID: " + Id(item));
                    if (String.Equals(Text(Get(item.GetType(), item, "category")), "POI", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException("planet edits require a planet, not a POI");
                    if ((bool)Get(item.GetType(),item,"IsMixed")) throw new ArgumentException("Mixed worlds require manual configuration");
                    if(edit["minRing"]!=null || edit["maxRing"]!=null)
                    {
                        if(!DlcManager.IsExpansion1Active() || Text(Get(item.GetType(),item,"category"))!="Outer")
                            throw new ArgumentException("Ring range is only for outer planetoids in Spaced Out");
                        int limit=(int)Get(cluster.GetType(),cluster,"Rings");
                        int min=McpInput.Int(edit,"minRing",1,limit);
                        rings.Add(Id(item),Tuple.Create(min,McpInput.Int(edit,"maxRing",min,limit)));
                    }
                    JArray traits = edit["traits"] as JArray;
                    JArray geysers = edit["geysers"] as JArray;
                    string size = OptionalString(edit, "size"), ratio = OptionalString(edit, "ratio");
                    if (traits != null) ValidateTraits(mod, item, traits);
                    if (geysers != null)
                    {
                        ValidateIds(geysers, Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "AllGeysers") as IDictionary, "geyser");
                    }
                    ValidateEnum(mod, "ClusterTraitGenerationManager.ClusterData.CGSMClusterManager+WorldSizePresets", size);
                    ValidateEnum(mod, "ClusterTraitGenerationManager.ClusterData.CGSMClusterManager+WorldRatioPresets", ratio);
                    edits.Add(Tuple.Create(item, traits, geysers, size, ratio));
                }
            }


            var before = ActivePlanets(cluster).ToArray();
            var previousStarter = Get(cluster.GetType(),cluster,"StarterPlanet");
            var previousWarp = Get(cluster.GetType(),cluster,"WarpPlanet");
            var current = (IDictionary)Get(cluster.GetType(),cluster,"OuterPlanets");
            var oldOuter = current.Values.Cast<object>().ToArray();
            var oldMap = Get(cluster.GetType(),cluster,"_so_Starmap");
            bool layout = starter != null || warp != null || outers != null || rings.Count > 0;
            if (layout && oldMap != null && (bool)Get(oldMap.GetType(),oldMap,"UsingCustomLayout"))
                throw new InvalidOperationException("Keep the player's manually placed star map. Edit resources only.");
            var additions = selected.Where(id=>id != null && !before.Any(p=>Id(p)==id)).Select(id=>dict[id]).ToArray();
            var undo = new Stack<System.Action>();
            try
            {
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
                    Set(cluster,"SO_Starmap",null);
                }
                foreach (var edit in edits)
                {
                    object item=edit.Item1;
                    Type type=item.GetType();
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
                        if ((bool)Get(type,item,"UsingCustomDimensions")) throw new InvalidOperationException("Keep the player's custom dimensions");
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
                return new { applied=true, revision=Revision(cluster), selected=ClusterState(cluster) };
            }
            catch
            {
                bool failed=false;
                while(undo.Count>0)try { undo.Pop()(); } catch { failed=true; }
                try { RefreshWindow(mod,cluster); } catch { failed=true; }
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
                pois = DictionaryValues(pois).Select(Id).ToArray()
            };
        }

        private static string Revision(object cluster)
        {
            string state = cluster == null ? "none" : Newtonsoft.Json.JsonConvert.SerializeObject(ClusterState(cluster)) + "|" +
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

        private static void ValidateTraits(Assembly mod, object item, JArray values)
        {
            ValidateIds(values, Get(RequireType(mod, "ClusterTraitGenerationManager.ModAssets"), null, "AllTraitsWithRandomDict") as IDictionary, "trait");
            object world = Get(item.GetType(), item, "world");
            if (world == null) throw new ArgumentException("Planet has no world template: " + Id(item));
            Type type = item.GetType();
            MethodInfo allowed = type.GetMethod("AllowedWorldTraitsFor", FLAGS, null, new[] { typeof(List<string>), world.GetType(), typeof(bool) }, null);
            if (allowed == null) throw new MissingMethodException(type.FullName, "AllowedWorldTraitsFor");
            var requested = values.Select(x => x.Value<string>()).ToList();
            foreach (string id in requested)
            {
                // CGM 从候选集排除已选择的特质，因此逐项用其余特质验证。
                var others = requested.Where(v=>v!=id).ToList();
                IList compatible = allowed.Invoke(null, new object[] { others, world, false }) as IList;
                if (compatible == null || !compatible.Cast<object>().Any(x=>Text(Get(x.GetType(),x,"filePath"))==id))
                    throw new ArgumentException("Trait is incompatible with planet " + Id(item) + ": " + id);
            }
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
