using System;
using System.IO;
using System.Collections.Generic;
using HarmonyLib;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>Opt-in support for native building plans when discovered stock is short.</summary>
    internal static class ShortagePlanning
    {
        private static readonly object Gate = new object();
        private static readonly string FilePath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Lila.OniMcp", "shortage_planning.json");
        private static bool loaded;
        private static bool enabled;
        private static readonly Dictionary<string,List<Tag>> Materials = new Dictionary<string,List<Tag>>();

        internal static void Clear() => Materials.Clear();

        /// <summary>Whether normal construction orders may be planned without enough discovered materials.</summary>
        internal static bool Enabled
        {
            get
            {
                lock (Gate)
                {
                    Load();
                    return enabled;
                }
            }
        }

        /// <summary>Persist the Lila setting. This never grants instant-build or material creation.</summary>
        internal static void SetEnabled(bool value)
        {
            lock (Gate)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath));
                string temp = FilePath + ".tmp";
                File.WriteAllText(temp, new JObject { ["enabled"] = value }.ToString());
                if (File.Exists(FilePath)) File.Replace(temp, FilePath, null);
                else File.Move(temp, FilePath);
                enabled = value;
                loaded = true;
            }
            // 原生菜单分帧缓存建造资格，切换时立即更新，防止关掉开关后仍短暂允许缺料下单。
            if (PlanScreen.Instance != null)
            {
                AccessTools.Method(typeof(PlanScreen), "RefreshBuildableStates")?.Invoke(PlanScreen.Instance, new object[] { true });
                PlanScreen.Instance.ForceRefreshAllBuildingToggles();
            }
        }

        private static void Load()
        {
            if (loaded) return;
            loaded = true;
            enabled = false;
            try
            {
                if (File.Exists(FilePath)) enabled = (bool?)JObject.Parse(File.ReadAllText(FilePath))["enabled"] ?? false;
            }
            catch (Exception error)
            {
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] Cannot read shortage-planning setting: " + error.Message);
            }
        }

        /// <summary>Uses the game's ordinary material selector and build tools, changing only their stock gate.</summary>
        [HarmonyPatch(typeof(MaterialSelector), nameof(MaterialSelector.AllowInsufficientMaterialBuild))]
        private static class AllowInsufficientMaterials
        {
            private static bool Prefix(ref bool __result)
            {
                if (!Enabled) return true;
                __result = true;
                return false;
            }
        }

        /// <summary>只改原生建造菜单的缺料结论。所有配方栏都必须有已发现的合法材料。</summary>
        [HarmonyPatch(typeof(PlanScreen), "GetBuildableStateForDef")]
        private static class MaterialsMet
        {
            private static void Postfix(BuildingDef def, ref PlanScreen.RequirementsState __result)
            {
                if (__result != PlanScreen.RequirementsState.Materials || !Enabled ||
                    def?.CraftRecipe?.Ingredients == null || def.CraftRecipe.Ingredients.Count == 0 ||
                    DiscoveredResources.Instance == null || def.MaterialCategory == null || def.MaterialCategory.Length == 0) return;
                foreach (string category in def.MaterialCategory)
                {
                    if (!Materials.TryGetValue(category, out var candidates))
                        Materials[category] = candidates = MaterialSelector.GetValidMaterials(new Tag(category), true);
                    if (!candidates.Exists(DiscoveredResources.Instance.IsDiscovered)) return;
                }
                __result = PlanScreen.RequirementsState.Complete;
            }
        }
    }
}
