using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>Counts successful native crop-fruit spawns, once per returned fruit instance.</summary>
    internal static class CropMeter
    {
        private const string HarmonyId = "Lila.OniMcp.CropMeter";
        private const int DefaultPageSize = 100;
        private const int MaximumPageSize = 500;
        private static readonly Dictionary<int, Source> ActiveSources = new Dictionary<int, Source>();
        private static readonly Dictionary<string, Counter> Counters = new Dictionary<string, Counter>(StringComparer.Ordinal);
        private static FieldInfo cropValueField;
        private static FieldInfo productsField;
        private static FieldInfo productIdField;
        private static bool installed;
        private static int nextSourceSerial;
        private static string generation = Guid.NewGuid().ToString("N");
        private static string generationReason = "install";

        /// <summary>Live source plant and its session-unique registration identity.</summary>
        private sealed class Source
        {
            internal int id, world, x, y;
            internal string token, prefab, origin, originAtSpawn;
            internal bool visible;
        }

        /// <summary>Actual output totals for one source plant and one output prefab.</summary>
        private sealed class Counter
        {
            internal Source source;
            internal string productPrefab;
            internal long fruitInstances;
            internal double units, kcal;
            internal bool unitsKnown = true;
            internal bool kcalKnown = true;
            internal int firstFruitId, lastFruitId;
            internal double? firstGameSeconds, lastGameSeconds;
        }

        /// <summary>Installs the narrow native crop lifecycle and successful-output hooks.</summary>
        internal static bool Install(Harmony harmony)
        {
            if (installed) return true;
            if (harmony == null) return false;
            Harmony owner = new Harmony(HarmonyId);
            try
            {
                Type cropType = AccessTools.TypeByName("Crop");
                MethodInfo spawn = cropType == null ? null : AccessTools.Method(cropType, "SpawnAndGetSomeFruit");
                MethodInfo onSpawn = cropType == null ? null : AccessTools.Method(cropType, "OnSpawn");
                MethodInfo onCleanUp = cropType == null ? null : AccessTools.Method(cropType, "OnCleanUp");
                cropValueField = cropType == null ? null : AccessTools.Field(cropType, "cropVal");
                Type cropValueType = cropValueField == null ? null : cropValueField.FieldType;
                productsField = cropValueType == null ? null : AccessTools.Field(cropValueType, "products");
                Type productType = productsField == null || !productsField.FieldType.IsGenericType
                    ? null : productsField.FieldType.GetGenericArguments()[0];
                productIdField = productType == null ? null : AccessTools.Field(productType, "cropId");
                if (spawn == null || onSpawn == null || onCleanUp == null || cropValueField == null || productsField == null || productIdField == null)
                    throw new MissingMethodException("U60 Crop output/lifecycle members are unavailable");

                owner.Patch(onSpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(CropMeter), nameof(CropSpawnPostfix))));
                owner.Patch(onCleanUp, prefix: new HarmonyMethod(AccessTools.Method(typeof(CropMeter), nameof(CropCleanupPrefix))));
                owner.Patch(spawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(CropMeter), nameof(FruitSpawnPostfix))));
                installed = true;
                return true;
            }
            catch (Exception error)
            {
                try { owner.UnpatchAll(HarmonyId); } catch { }
                Debug.LogWarning("[Lila.OniMcp] CropMeter unavailable: " + error.Message);
                return false;
            }
        }

        /// <summary>Clears the save-local totals and seeds zero baselines for currently live crops.</summary>
        internal static void Reset(string reason = "save-session-change")
        {
            ActiveSources.Clear();
            Counters.Clear();
            nextSourceSerial = 0;
            generation = Guid.NewGuid().ToString("N");
            generationReason = reason ?? "unspecified";
            if (String.Equals(reason, "unload", StringComparison.Ordinal)) return;
            try
            {
                foreach (Crop crop in Components.Crops)
                    if (crop != null) RegisterSource(crop);
            }
            catch (Exception error)
            {
                Debug.LogWarning("[Lila.OniMcp] CropMeter reset baseline incomplete: " + error.Message);
            }
        }

        /// <summary>Reads cumulative actual crop outputs for one requested world.</summary>
        internal static JObject Read(JObject query)
        {
            query = query ?? new JObject();
            McpInput.Only(query, "group", "world", "offset", "limit");
            if (McpInput.Text(query, "group") != "crop_meter") throw new ArgumentException("group must be crop_meter");
            ClusterManager cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null) throw new InvalidOperationException("No active game world");
            int activeWorld = cluster.activeWorldId;
            int world = query["world"] == null ? activeWorld : McpInput.Int(query, "world", 0, 254);
            if (world != activeWorld) throw new ArgumentException("crop_meter only supports the active world");
            int offset = McpInput.Int(query, "offset", 0, int.MaxValue, 0);
            int limit = McpInput.Int(query, "limit", 1, MaximumPageSize, DefaultPageSize);

            List<JObject> rows = new List<JObject>();
            foreach (Counter counter in Counters.Values)
            {
                Source source = counter.source;
                if (source.world != world || (!source.visible && !IsVisible(source.world, source.x, source.y))) continue;
                rows.Add(new JObject
                {
                    ["world"] = source.world,
                    ["sourceInstanceId"] = source.id,
                    ["sourceKey"] = source.token,
                    ["sourcePrefab"] = source.prefab,
                    ["sourceX"] = source.x,
                    ["sourceY"] = source.y,
                    ["sourceVisibleAtObservation"] = IsVisible(source.world, source.x, source.y),
                    ["visibleOutputObserved"] = source.visible,
                    ["origin"] = source.origin,
                    ["originAtSpawn"] = source.originAtSpawn,
                    ["originEvidence"] = "origin is refreshed at actual fruit output; originAtSpawn is provisional because Replanted can be initialized after OnSpawn",
                    ["productPrefab"] = counter.productPrefab,
                    ["actualFruitInstancesSinceReset"] = counter.fruitInstances,
                    ["actualUnitsSinceReset"] = counter.unitsKnown ? (JToken)new JValue(counter.units) : JValue.CreateNull(),
                    ["unitsKnown"] = counter.unitsKnown,
                    ["actualKcalSinceReset"] = counter.kcalKnown ? (JToken)new JValue(counter.kcal) : JValue.CreateNull(),
                    ["kcalKnown"] = counter.kcalKnown,
                    ["firstFruitInstanceId"] = counter.firstFruitId == 0 ? (JToken)JValue.CreateNull() : new JValue(counter.firstFruitId),
                    ["lastFruitInstanceId"] = counter.lastFruitId == 0 ? (JToken)JValue.CreateNull() : new JValue(counter.lastFruitId),
                    ["firstGameSeconds"] = counter.firstGameSeconds.HasValue ? (JToken)new JValue(counter.firstGameSeconds.Value) : JValue.CreateNull(),
                    ["lastGameSeconds"] = counter.lastGameSeconds.HasValue ? (JToken)new JValue(counter.lastGameSeconds.Value) : JValue.CreateNull(),
                    ["sourceVisibilityRule"] = "fruit creation is counted only when the native source cell is visible and belongs to the same world"
                });
            }
            rows.Sort((left, right) =>
            {
                int compare = ((int)left["sourceInstanceId"]).CompareTo((int)right["sourceInstanceId"]);
                return compare != 0 ? compare : StringComparer.Ordinal.Compare((string)left["productPrefab"], (string)right["productPrefab"]);
            });
            return new JObject
            {
                ["group"] = "crop_meter",
                ["world"] = world,
                ["generation"] = generation,
                ["generationReason"] = generationReason,
                ["installed"] = installed,
                ["scope"] = "RAM since CropMeter.Reset; counters are seeded from live Crop product configurations",
                ["total"] = rows.Count,
                ["offset"] = offset,
                ["limit"] = limit,
                ["harvests"] = new JArray(rows.GetRange(Math.Min(offset, rows.Count), Math.Min(limit, rows.Count - Math.Min(offset, rows.Count)))),
                ["limitations"] = "Counts actual successful Crop.SpawnAndGetSomeFruit return objects, not configured yield or maturity. Source visibility is checked at output time. Crop counters are keyed by source instance registration and product prefab. Wild/cultivated classification uses native Growing.IsWildPlanted; unknown states remain unknown. Calories are null if any counted output lacks native Edible data. No history before reset."
            };
        }

        /// <summary>Registers the configured product rows for one live crop and captures its source identity.</summary>
        private static void CropSpawnPostfix(Crop __instance)
        {
            try { RegisterSource(__instance); } catch { }
        }

        /// <summary>Removes only the active lookup so a later reused instance ID gets a new source token.</summary>
        private static void CropCleanupPrefix(Crop __instance)
        {
            try
            {
                KPrefabID prefab = __instance == null ? null : __instance.GetComponent<KPrefabID>();
                int id = prefab == null ? (__instance == null ? 0 : __instance.gameObject.GetInstanceID()) : prefab.InstanceID;
                if (id != 0) ActiveSources.Remove(id);
            }
            catch { }
        }

        /// <summary>Counts the actual fruit object returned by the native crop output routine.</summary>
        private static void FruitSpawnPostfix(Crop __instance, GameObject __result)
        {
            try
            {
                if (__instance == null || __result == null) return;
                Source source = GetOrRegisterSource(__instance);
                if (source == null) return;
                source.origin = ReadOrigin(__instance);
                int cell = Grid.PosToCell(__instance.transform.position);
                if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != source.world || !Grid.IsVisible(cell)) return;
                int x, y;
                Grid.CellToXY(cell, out x, out y);
                source.x = x;
                source.y = y;
                source.visible = true;

                KPrefabID outputPrefab = __result.GetComponent<KPrefabID>();
                string product = outputPrefab == null ? __result.name : outputPrefab.PrefabTag.Name;
                if (String.IsNullOrEmpty(product)) return;
                string key = source.token + "|" + product;
                Counter counter;
                if (!Counters.TryGetValue(key, out counter))
                {
                    counter = new Counter { source = source, productPrefab = product };
                    Counters.Add(key, counter);
                }
                else counter.source = source;

                PrimaryElement primary = __result.GetComponent<PrimaryElement>();
                Edible edible = __result.GetComponent<Edible>();
                double units = primary == null ? Double.NaN : primary.Units;
                double kcal = edible == null ? Double.NaN : edible.Calories / 1000d;
                if (!Double.IsNaN(units) && !Double.IsInfinity(units) && units >= 0d) counter.units += units;
                else counter.unitsKnown = false;
                if (!Double.IsNaN(kcal) && !Double.IsInfinity(kcal) && kcal >= 0d) counter.kcal += kcal;
                else counter.kcalKnown = false;
                counter.fruitInstances++;
                int fruitId = outputPrefab == null ? __result.GetInstanceID() : outputPrefab.InstanceID;
                if (counter.firstFruitId == 0) counter.firstFruitId = fruitId;
                counter.lastFruitId = fruitId;
                double? time = GameClock.Instance == null ? (double?)null : GameClock.Instance.GetTimeAsDouble();
                if (counter.fruitInstances == 1) counter.firstGameSeconds = time;
                counter.lastGameSeconds = time;
            }
            catch { }
        }

        /// <summary>Ensures a source is registered even if a fruit output races lifecycle registration.</summary>
        private static Source GetOrRegisterSource(Crop crop)
        {
            KPrefabID prefab = crop.GetComponent<KPrefabID>();
            int id = prefab == null ? crop.gameObject.GetInstanceID() : prefab.InstanceID;
            Source source;
            if (ActiveSources.TryGetValue(id, out source)) return source;
            RegisterSource(crop);
            return ActiveSources.TryGetValue(id, out source) ? source : null;
        }

        /// <summary>Seeds zero counters from native CropVal.products and records native source provenance.</summary>
        private static void RegisterSource(Crop crop)
        {
            if (crop == null || cropValueField == null || productsField == null || productIdField == null) return;
            KPrefabID prefab = crop.GetComponent<KPrefabID>();
            int id = prefab == null ? crop.gameObject.GetInstanceID() : prefab.InstanceID;
            if (id == 0 || ActiveSources.ContainsKey(id)) return;
            int cell = Grid.PosToCell(crop.transform.position);
            if (!Grid.IsWorldValidCell(cell)) return;
            int x, y;
            Grid.CellToXY(cell, out x, out y);
            KPrefabID sourcePrefab = crop.GetComponent<KPrefabID>();
            Source source = new Source
            {
                id = id,
                world = Grid.WorldIdx[cell],
                x = x,
                y = y,
                token = Grid.WorldIdx[cell] + "|" + id + "|" + (++nextSourceSerial),
                prefab = sourcePrefab == null ? crop.gameObject.name : sourcePrefab.PrefabTag.Name,
                origin = "unknown",
                originAtSpawn = ReadOrigin(crop),
                visible = false
            };
            ActiveSources.Add(id, source);
            object cropValue = cropValueField.GetValue(crop);
            System.Collections.IEnumerable products = cropValue == null ? null : productsField.GetValue(cropValue) as System.Collections.IEnumerable;
            if (products == null) return;
            foreach (object product in products)
            {
                if (product == null) continue;
                string productPrefab = productIdField.GetValue(product) as string;
                if (String.IsNullOrEmpty(productPrefab)) continue;
                string key = source.token + "|" + productPrefab;
                if (!Counters.ContainsKey(key)) Counters.Add(key, new Counter { source = source, productPrefab = productPrefab });
            }
        }

        /// <summary>Uses the native ReceptacleMonitor state rather than plant names or growth-rate estimates.</summary>
        private static string ReadOrigin(Crop crop)
        {
            try
            {
                Growing growing = crop.GetComponent<Growing>();
                if (growing == null) return "unknown";
                return growing.IsWildPlanted() ? "wild" : "cultivated";
            }
            catch { return "unknown"; }
        }

        /// <summary>Checks world identity and fog visibility for one source coordinate.</summary>
        private static bool IsVisible(int world, int x, int y)
        {
            if (x < 0 || y < 0 || x >= Grid.WidthInCells || y >= Grid.HeightInCells) return false;
            int cell = Grid.XYToCell(x, y);
            return Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == world && Grid.IsVisible(cell);
        }
    }
}
